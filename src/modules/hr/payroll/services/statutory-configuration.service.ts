import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Not, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  ApproveStatutoryVersionDto,
  CreateStatutorySchemeDto,
  type PayePayCyclePreviewDto,
  SaveStatutoryVersionDto,
  StatutoryPreviewDto,
  UpdateStatutorySchemeDto,
} from '../dto/payroll-setup.dto';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import {
  StatutoryScheme,
  StatutorySchemeVersion,
  StatutoryTaxBand,
  type PayeEarningTreatment,
} from '../entities/statutory.entities';
import {
  PAYROLL_JURISDICTIONS,
  SalaryComponentCategoryEnum,
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
  StatutoryVersionStatusEnum,
} from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import { PayrollMoney } from './payroll-money.util';
import {
  schemeMatchesPayrollJurisdiction,
  usesBranchPayrollJurisdiction,
} from './payroll-paye-jurisdiction';
import { lockPayrollLifecycle } from './payroll-change-window';
import {
  assertPayrollSetupReviewPermission,
  payrollSetupSelfApprovalAllowed,
} from './payroll-self-approval';
import { countPayrollEmployerHeadcount } from './payroll-employer-headcount';
import { createZanzibarContributionDrafts } from './zanzibar-contribution-drafts';
import {
  assertExpectedVersion,
  cleanText,
  dayBefore,
  isoDay,
  money,
  normalizeCode,
  percent,
} from './payroll-setup.helpers';
import {
  calculateStatutoryObligations,
  payeCoverageOverlaps,
  statutorySkipReason,
  type StatutoryEmployeeContext,
  type StatutoryPayCycleContext,
  StatutorySchemeInput,
  type TaxBandValidationOptions,
  taxBandProblems,
} from './statutory-calculator';

const EDITABLE_VERSION_STATUSES = [
  StatutoryVersionStatusEnum.DRAFT,
  StatutoryVersionStatusEnum.REJECTED,
];

@Injectable()
export class StatutoryConfigurationService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(StatutoryScheme)
    private readonly schemeRepository: Repository<StatutoryScheme>,
    @InjectRepository(StatutorySchemeVersion)
    private readonly versionRepository: Repository<StatutorySchemeVersion>,
  ) {}

  async addZanzibarDrafts(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const member = this.hrAccessService.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const settings = await manager
        .getRepository(PayrollSettings)
        .findOneBy({ companyId });
      if (settings?.jurisdictionCode !== 'TZ_ZANZIBAR')
        throw new BadRequestException(
          'Set the payroll jurisdiction to Zanzibar before adding these drafts.',
        );
      const created = await createZanzibarContributionDrafts(
        manager,
        companyId,
        member,
      );
      if (created.length)
        await this.auditService.log(
          {
            actor,
            companyId,
            action: 'payroll.statutory.zanzibar_drafts_created',
            entityType: 'PAYROLL_SETTINGS',
            entityId: settings.id,
            summary: { schemes: created },
          },
          manager,
        );
      return { created };
    });
  }

  async listSchemes(actor: AuthenticatedUser, asOf?: string) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const onDate = asOf ?? isoDay(new Date());
    const schemes = await this.schemeRepository.find({
      where: { companyId },
      relations: { versions: { taxBands: true } },
      order: { code: 'ASC' },
    });
    return schemes.map((scheme) => {
      const versions = [...(scheme.versions ?? [])]
        .sort((a, b) => b.versionNumber - a.versionNumber)
        .map((version) => {
          const taxBands = [...(version.taxBands ?? [])].sort(
            (a, b) => a.sequence - b.sequence,
          );
          const checkPayeBands =
            version.status === StatutoryVersionStatusEnum.PENDING_APPROVAL &&
            scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
            version.calculationMethod ===
              StatutoryCalculationMethodEnum.PROGRESSIVE;
          return {
            ...version,
            taxBands,
            ...(checkPayeBands && {
              paye_band_approval_errors: versionProblems(version, taxBands, {
                requireMatchingFixedAmounts: true,
              }),
            }),
          };
        });
      const current =
        versions.find((version) => isEffective(version, onDate)) ?? null;
      return {
        ...scheme,
        versions,
        current_version_id: current?.id ?? null,
        pending_version_id:
          versions.find(
            (version) =>
              version.status === StatutoryVersionStatusEnum.PENDING_APPROVAL,
          )?.id ?? null,
      };
    });
  }

  async createScheme(actor: AuthenticatedUser, dto: CreateStatutorySchemeDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const isPaye = dto.scheme_type === StatutorySchemeTypeEnum.INCOME_TAX;
      let jurisdictionCode = dto.jurisdiction_code?.trim();
      if (!jurisdictionCode && isPaye) {
        const settings = await manager.getRepository(PayrollSettings).findOne({
          where: { companyId },
          select: { jurisdictionCode: true },
        });
        jurisdictionCode = settings?.jurisdictionCode;
      }
      jurisdictionCode ||= 'TZ_MAINLAND';
      if (isPaye && !PAYROLL_JURISDICTIONS.includes(jurisdictionCode)) {
        throw new BadRequestException(
          'Choose Tanzania Mainland or Zanzibar for this PAYE rule.',
        );
      }
      const repository = manager.getRepository(StatutoryScheme);
      if (await repository.existsBy({ companyId, code: dto.code }))
        throw new ConflictException(
          `A statutory scheme with code ${dto.code} already exists.`,
        );
      const employeeComponentCode = normalizeCode(dto.employee_component_code);
      const employerComponentCode = normalizeCode(dto.employer_component_code);
      await this.assertComponentLinks(manager, companyId, {
        employeeComponentCode,
        employerComponentCode,
      });
      const scheme = await repository.save(
        repository.create({
          companyId,
          code: dto.code,
          name: dto.name.trim(),
          schemeType: dto.scheme_type,
          jurisdictionCode,
          employeeComponentCode,
          employerComponentCode,
          description: cleanText(dto.description),
          isActive: false,
          createdByCompanyUserId: actor.companyMembershipId ?? null,
        }),
      );
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.statutory_scheme.created',
          entityType: 'STATUTORY_SCHEME',
          entityId: scheme.id,
          afterValues: { ...scheme },
        },
        manager,
      );
      return scheme;
    });
  }

  async updateScheme(
    actor: AuthenticatedUser,
    id: number,
    dto: UpdateStatutorySchemeDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      if (dto.is_active !== undefined)
        await lockPayrollLifecycle(manager, companyId);
      const repository = manager.getRepository(StatutoryScheme);
      const scheme = await repository.findOne({
        where: { id, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!scheme) throw new NotFoundException('Statutory scheme not found.');
      assertExpectedVersion(scheme, dto.expected_version, 'The scheme');
      const before = { ...scheme };
      if (dto.name !== undefined) scheme.name = dto.name.trim();
      if (dto.description !== undefined)
        scheme.description = cleanText(dto.description);
      if (dto.employee_component_code !== undefined)
        scheme.employeeComponentCode = normalizeCode(
          dto.employee_component_code,
        );
      if (dto.employer_component_code !== undefined)
        scheme.employerComponentCode = normalizeCode(
          dto.employer_component_code,
        );
      await this.assertComponentLinks(manager, companyId, scheme);
      if (dto.is_active === true && !scheme.isActive) {
        const approved = await manager
          .getRepository(StatutorySchemeVersion)
          .findBy({
            schemeId: scheme.id,
            status: StatutoryVersionStatusEnum.APPROVED,
          });
        if (!approved.length)
          throw new BadRequestException(
            'A scheme can be activated only once a version is approved.',
          );
        if (scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX) {
          await this.assertAvailablePayeCoverage(
            manager,
            scheme,
            approved.filter((version) => !version.requiresVerification),
          );
        }
      }
      if (dto.is_active !== undefined) scheme.isActive = dto.is_active;
      const saved = await repository.save(scheme);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.statutory_scheme.updated',
          entityType: 'STATUTORY_SCHEME',
          entityId: saved.id,
          beforeValues: before,
          afterValues: { ...saved },
        },
        manager,
      );
      return saved;
    });
  }

  async deleteScheme(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(StatutoryScheme);
      const scheme = await repository.findOne({
        where: { id, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!scheme) throw new NotFoundException('Statutory scheme not found.');
      await this.assertStatutoryUnused(manager, companyId, scheme.code, true);
      const versions = await manager
        .getRepository(StatutorySchemeVersion)
        .findBy({ schemeId: id, companyId });
      await repository.delete({ id, companyId });
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.statutory_scheme.deleted',
          entityType: 'STATUTORY_SCHEME',
          entityId: id,
          beforeValues: { ...scheme, versions },
        },
        manager,
      );
      return { deleted: true };
    });
  }

  private async assertStatutoryUnused(
    manager: EntityManager,
    companyId: number,
    code: string,
    checkComponents: boolean,
  ) {
    // Enrollment inputs are encrypted and may reference any scheme. Preserve
    // approved configuration whenever enrollment or payslip history exists.
    const [usage] = await manager.query<
      { used: boolean; component_used: boolean }[]
    >(
      `SELECT
        EXISTS (SELECT 1 FROM employee_payroll_enrollments WHERE company_id = $1)
        OR EXISTS (SELECT 1 FROM published_payslips WHERE company_id = $1)
        OR EXISTS (SELECT 1 FROM employee_statutory_memberships WHERE company_id = $1 AND scheme_code = $2)
        AS used,
        EXISTS (SELECT 1 FROM salary_components WHERE company_id = $1 AND statutory_scheme_code = $2) AS component_used`,
      [companyId, code],
    );
    if (usage?.used)
      throw new BadRequestException(
        'This statutory setup cannot be deleted while payroll enrollments or payslip history exist, or an employee profile or membership references it.',
      );
    if (checkComponents && usage?.component_used)
      throw new BadRequestException(
        'This statutory scheme is linked to salary components; unlink them before deleting it.',
      );
  }

  async createVersion(
    actor: AuthenticatedUser,
    schemeId: number,
    dto: SaveStatutoryVersionDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const values = this.versionValues(dto);
    return this.dataSource.transaction(async (manager) => {
      const scheme = await manager.getRepository(StatutoryScheme).findOne({
        where: { id: schemeId, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!scheme) throw new NotFoundException('Statutory scheme not found.');
      await this.validatePayeEarningTreatments(
        manager,
        companyId,
        scheme,
        values.version,
      );
      const repository = manager.getRepository(StatutorySchemeVersion);
      const open = await repository.findOne({
        where: {
          schemeId,
          status: In([
            ...EDITABLE_VERSION_STATUSES,
            StatutoryVersionStatusEnum.PENDING_APPROVAL,
          ]),
        },
      });
      if (open)
        throw new ConflictException(
          `Version ${open.versionNumber} is still ${open.status.toLowerCase().replace('_', ' ')}; finish or delete it first.`,
        );
      const last = await repository.findOne({
        where: { schemeId },
        order: { versionNumber: 'DESC' },
      });
      const version = await repository.save(
        repository.create({
          ...values.version,
          companyId,
          schemeId,
          versionNumber: (last?.versionNumber ?? 0) + 1,
          status: StatutoryVersionStatusEnum.DRAFT,
          requiresVerification: false,
          createdByCompanyUserId: actor.companyMembershipId ?? null,
        }),
      );
      await this.saveBands(manager, version, values.bands);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.statutory_version.created',
          entityType: 'STATUTORY_SCHEME_VERSION',
          entityId: version.id,
          summary: { scheme_code: scheme.code },
          afterValues: { ...version, tax_bands: values.bands },
        },
        manager,
      );
      return { ...version, taxBands: values.bands };
    });
  }

  async updateVersion(
    actor: AuthenticatedUser,
    versionId: number,
    dto: SaveStatutoryVersionDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const version = await this.lockVersion(manager, companyId, versionId);
      assertExpectedVersion(version, dto.expected_version, 'The version');
      if (!EDITABLE_VERSION_STATUSES.includes(version.status))
        throw new BadRequestException(
          'Only draft or rejected versions can be edited.',
        );
      const before = { ...version };
      const values = this.versionValues(dto, version);
      if (values.version.payeEarningTreatments.length) {
        const scheme = await manager
          .getRepository(StatutoryScheme)
          .findOneByOrFail({ companyId, id: version.schemeId });
        await this.validatePayeEarningTreatments(
          manager,
          companyId,
          scheme,
          values.version,
        );
      }
      Object.assign(version, values.version, {
        status: StatutoryVersionStatusEnum.DRAFT,
        rejectionReason: null,
      });
      const saved = await manager
        .getRepository(StatutorySchemeVersion)
        .save(version);
      await manager
        .getRepository(StatutoryTaxBand)
        .delete({ schemeVersionId: saved.id });
      await this.saveBands(manager, saved, values.bands);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.statutory_version.updated',
          entityType: 'STATUTORY_SCHEME_VERSION',
          entityId: saved.id,
          beforeValues: before,
          afterValues: { ...saved, tax_bands: values.bands },
        },
        manager,
      );
      return saved;
    });
  }

  async deleteVersion(actor: AuthenticatedUser, versionId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const version = await this.lockVersion(manager, companyId, versionId);
      if (
        [
          StatutoryVersionStatusEnum.APPROVED,
          StatutoryVersionStatusEnum.SUPERSEDED,
        ].includes(version.status)
      ) {
        const scheme = await manager
          .getRepository(StatutoryScheme)
          .findOneBy({ id: version.schemeId, companyId });
        if (!scheme) throw new NotFoundException('Statutory scheme not found.');
        await this.assertStatutoryUnused(
          manager,
          companyId,
          scheme.code,
          false,
        );
      }
      await manager
        .getRepository(StatutorySchemeVersion)
        .delete({ id: version.id });
      if (
        version.status === StatutoryVersionStatusEnum.APPROVED &&
        !(await manager.getRepository(StatutorySchemeVersion).existsBy({
          schemeId: version.schemeId,
          status: StatutoryVersionStatusEnum.APPROVED,
        }))
      ) {
        await manager
          .getRepository(StatutoryScheme)
          .update({ id: version.schemeId, companyId }, { isActive: false });
      }
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.statutory_version.deleted',
          entityType: 'STATUTORY_SCHEME_VERSION',
          entityId: version.id,
          beforeValues: { ...version },
        },
        manager,
      );
      return { deleted: true };
    });
  }

  async submitVersion(actor: AuthenticatedUser, versionId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const version = await this.lockVersion(manager, companyId, versionId);
      if (version.status !== StatutoryVersionStatusEnum.DRAFT)
        throw new BadRequestException('Only a draft version can be submitted.');
      const bands = await this.loadBands(manager, version.id);
      const problems = versionProblems(version, bands);
      if (problems.length) throw new BadRequestException(problems.join(' '));
      await this.assertAfterApproved(manager, version);
      version.status = StatutoryVersionStatusEnum.PENDING_APPROVAL;
      version.submittedByCompanyUserId = actor.companyMembershipId ?? null;
      version.submittedAt = new Date();
      const saved = await manager
        .getRepository(StatutorySchemeVersion)
        .save(version);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.statutory_version.submitted',
          entityType: 'STATUTORY_SCHEME_VERSION',
          entityId: saved.id,
        },
        manager,
      );
      return saved;
    });
  }

  /** Returns a pending version to draft so the maker can keep editing. */
  async withdrawVersion(
    actor: AuthenticatedUser,
    versionId: number,
    expectedVersion?: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const version = await this.lockVersion(manager, companyId, versionId);
      assertExpectedVersion(version, expectedVersion, 'The version');
      if (version.status !== StatutoryVersionStatusEnum.PENDING_APPROVAL)
        throw new BadRequestException(
          'Only a version pending approval can be withdrawn.',
        );
      const before = { ...version };
      version.status = StatutoryVersionStatusEnum.DRAFT;
      version.submittedByCompanyUserId = null;
      version.submittedAt = null;
      const saved = await manager
        .getRepository(StatutorySchemeVersion)
        .save(version);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.statutory_version.withdrawn',
          entityType: 'STATUTORY_SCHEME_VERSION',
          entityId: saved.id,
          beforeValues: before,
          afterValues: { ...saved },
        },
        manager,
      );
      return saved;
    });
  }

  async approveVersion(
    actor: AuthenticatedUser,
    versionId: number,
    dto: ApproveStatutoryVersionDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    assertPayrollSetupReviewPermission(actor, 'payroll:statutory-approve');
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const version = await this.lockVersion(manager, companyId, versionId);
      if (version.status !== StatutoryVersionStatusEnum.PENDING_APPROVAL)
        throw new BadRequestException(
          'Only a version pending approval can be approved.',
        );
      assertCompanyApprover(actor);
      const approverId = actor.companyMembershipId;
      if (
        !approverId ||
        ((approverId === version.createdByCompanyUserId ||
          approverId === version.submittedByCompanyUserId) &&
          !(await payrollSetupSelfApprovalAllowed(manager, companyId, actor)))
      )
        throw new ForbiddenException(
          'A separate reviewer must approve the statutory rules.',
        );
      if (!dto.rates_verified)
        throw new BadRequestException(
          'Confirm that the rates, bases, applicability and any earning treatments were verified with the relevant authority.',
        );
      const scheme = await manager
        .getRepository(StatutoryScheme)
        .findOneBy({ id: version.schemeId, companyId });
      if (!scheme) throw new NotFoundException('Statutory scheme not found.');
      const isPaye = scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX;
      if (
        version.eligibilityRules?.employer_exemption_reference &&
        (isPaye ||
          scheme.schemeType === StatutorySchemeTypeEnum.PENSION ||
          scheme.schemeType === StatutorySchemeTypeEnum.STUDENT_LOAN)
      )
        throw new BadRequestException(
          'An employer exemption is available for health, levy and workers compensation schemes.',
        );
      await this.validatePayeEarningTreatments(
        manager,
        companyId,
        scheme,
        version,
      );
      if (
        isPaye &&
        version.calculationMethod === StatutoryCalculationMethodEnum.PROGRESSIVE
      ) {
        const bands = await this.loadBands(manager, version.id);
        const problems = versionProblems(version, bands, {
          requireMatchingFixedAmounts: true,
        });
        if (problems.length) throw new BadRequestException(problems.join(' '));
      }
      await this.assertAfterApproved(manager, version);
      const repository = manager.getRepository(StatutorySchemeVersion);
      if (isPaye) {
        const priorEnd = dayBefore(version.effectiveFrom);
        // Approving a version also activates the scheme, including its historical approved versions.
        const reactivated = scheme.isActive
          ? []
          : await repository.findBy({
              schemeId: scheme.id,
              status: StatutoryVersionStatusEnum.APPROVED,
              requiresVerification: false,
            });
        await this.assertAvailablePayeCoverage(manager, scheme, [
          version,
          ...reactivated.map((prior) => ({
            ...prior,
            effectiveTo:
              prior.effectiveTo && prior.effectiveTo < priorEnd
                ? prior.effectiveTo
                : priorEnd,
          })),
        ]);
      }
      // The previous approved version now ends the day before this one starts.
      const previous = await repository
        .createQueryBuilder('version')
        .setLock('pessimistic_write')
        .where('version.schemeId = :schemeId', { schemeId: version.schemeId })
        .andWhere('version.status = :status', {
          status: StatutoryVersionStatusEnum.APPROVED,
        })
        .andWhere(
          '(version.effectiveTo IS NULL OR version.effectiveTo >= :from)',
          { from: version.effectiveFrom },
        )
        .getMany();
      for (const item of previous) {
        item.effectiveTo = dayBefore(version.effectiveFrom);
        await repository.save(item);
      }
      version.status = StatutoryVersionStatusEnum.APPROVED;
      version.approvedByCompanyUserId = actor.companyMembershipId ?? null;
      version.approvedAt = new Date();
      version.requiresVerification = false;
      const saved = await repository.save(version);
      await manager
        .getRepository(StatutoryScheme)
        .update({ id: version.schemeId, companyId }, { isActive: true });
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.statutory_version.approved',
          entityType: 'STATUTORY_SCHEME_VERSION',
          entityId: saved.id,
          summary: {
            note: cleanText(dto.note),
            ended_version_ids: previous.map((item) => item.id),
          },
        },
        manager,
      );
      return saved;
    });
  }

  async rejectVersion(
    actor: AuthenticatedUser,
    versionId: number,
    reason: string,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    assertPayrollSetupReviewPermission(actor, 'payroll:statutory-approve');
    return this.dataSource.transaction(async (manager) => {
      const version = await this.lockVersion(manager, companyId, versionId);
      if (version.status !== StatutoryVersionStatusEnum.PENDING_APPROVAL)
        throw new BadRequestException(
          'Only a version pending approval can be rejected.',
        );
      assertCompanyApprover(actor);
      version.status = StatutoryVersionStatusEnum.REJECTED;
      version.rejectionReason = reason.trim();
      const saved = await manager
        .getRepository(StatutorySchemeVersion)
        .save(version);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.statutory_version.rejected',
          entityType: 'STATUTORY_SCHEME_VERSION',
          entityId: saved.id,
          summary: { reason: saved.rejectionReason },
        },
        manager,
      );
      return saved;
    });
  }

  /**
   * Approved versions of active schemes effective on a date, in the shape the
   * statutory calculator takes.
   */
  async effectiveSchemeInputs(
    companyId: number,
    onDate: string,
    manager?: EntityManager,
    jurisdictions?: {
      companyJurisdiction?: string;
      branchJurisdiction?: string;
    },
  ): Promise<StatutorySchemeInput[]> {
    return loadEffectiveStatutorySchemes(
      manager ?? this.dataSource.manager,
      companyId,
      onDate,
      jurisdictions?.companyJurisdiction,
      jurisdictions?.branchJurisdiction,
    );
  }

  async preview(actor: AuthenticatedUser, dto: StatutoryPreviewDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const cycle = dto.paye_pay_cycle;
    const dates = cycle && payePreviewDates(cycle);
    const onDate = dates?.ruleDate ?? dto.as_of ?? isoDay(new Date());
    const settings = await this.dataSource
      .getRepository(PayrollSettings)
      .findOne({
        where: { companyId },
        select: { employerSector: true, jurisdictionCode: true },
      });
    const draft = dto.draft_version_id
      ? await this.versionRepository.findOne({
          where: { id: dto.draft_version_id, companyId },
          relations: { scheme: true, taxBands: true },
        })
      : null;
    if (dto.draft_version_id && !draft)
      throw new NotFoundException('Version not found.');
    const jurisdiction =
      draft?.scheme.jurisdictionCode ??
      dto.jurisdiction_code ??
      settings?.jurisdictionCode ??
      'TZ_MAINLAND';
    if (cycle && draft && !coversStatutoryDate(draft, onDate))
      throw new BadRequestException(
        'The selected version does not cover the calculation date. Change the payment dates or use the approved rules.',
      );
    const activeSchemes = await loadActiveStatutorySchemes(
      this.dataSource.manager,
      companyId,
      jurisdiction,
    );
    const schemesOn = (date: string) => {
      const approved = effectiveStatutoryInputs(activeSchemes, date);
      return draft && (!cycle || coversStatutoryDate(draft, date))
        ? [
            ...approved.filter((item) => item.schemeCode !== draft.scheme.code),
            toSchemeInput(draft.scheme, draft),
          ]
        : approved;
    };
    const effective = schemesOn(onDate);
    const schemes = cycle
      ? effective.filter(
          ({ schemeType }) => schemeType === StatutorySchemeTypeEnum.INCOME_TAX,
        )
      : effective;
    const employerSector =
      dto.employer_sector ?? settings?.employerSector ?? null;
    const employerHeadcount =
      dto.employer_headcount ??
      (await countPayrollEmployerHeadcount(
        this.dataSource.manager,
        companyId,
        onDate,
      ));
    const gross = money(dto.gross, 'Gross') ?? '0.00';
    const payeEarnings = money(dto.paye_earnings, 'Taxable earnings');
    if (cycle && payeEarnings === null)
      throw new BadRequestException('Enter taxable earnings for this payment.');
    const context: StatutoryEmployeeContext = {
      memberships: (dto.memberships ?? []).map((item) =>
        item.trim().toUpperCase(),
      ),
      loanBeneficiary: dto.loan_beneficiary ?? false,
      taxResidencyCode: dto.tax_residency_code ?? 'RESIDENT',
      employmentTaxCategory:
        dto.employment_tax_category ?? 'PRIMARY_EMPLOYMENT',
      requirePayeCoverage:
        Boolean(cycle) ||
        dto.jurisdiction_code !== undefined ||
        draft?.scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX,
      employerHeadcount,
      employerSector,
    };
    const history =
      cycle && dates
        ? previewPayeHistory(cycle, dates, context, schemesOn)
        : undefined;
    const result = calculateStatutoryObligations(
      schemes,
      {
        gross,
        basic: money(dto.basic, 'Basic') ?? gross,
        payeEarnings: payeEarnings ?? gross,
        pensionable: money(dto.pensionable, 'Pensionable earnings') ?? gross,
        sdlBase: gross,
        wcfBase: gross,
        consolidatedSalary:
          money(dto.consolidated_salary, 'Consolidated salary') ??
          money(dto.basic, 'Basic') ??
          gross,
      },
      {
        ...context,
        ...(cycle && {
          authorizedPreTaxDeductions:
            money(cycle.pre_tax_deductions, 'Pre-tax deductions') ?? undefined,
          payCycle: history?.payCycle,
        }),
      },
    );
    const paye = result.lines.find(
      ({ scheme_type }) => scheme_type === StatutorySchemeTypeEnum.INCOME_TAX,
    );
    return {
      as_of: onDate,
      jurisdiction_code: jurisdiction,
      employer_sector: employerSector,
      employer_headcount: employerHeadcount,
      ...result,
      ...(cycle &&
        dates &&
        history && {
          paye_pay_cycle: {
            frequency: cycle.frequency,
            scheduled_payment_date: cycle.scheduled_payment_date,
            payment_date: dates.paymentDate,
            withholding_month: dates.contributionMonth,
            requires_payment_month_review: dates.movedMonth,
            other_month_payments: history.otherMonthPayments,
            prior_taxable_income: PayrollMoney.add(
              ...history.payCycle.prior.map(
                ({ pay_cycle }) => pay_cycle!.eligible_base,
              ),
            ),
            prior_paye_withheld: PayrollMoney.add(
              ...history.payCycle.prior.map(
                ({ employee_amount }) => employee_amount,
              ),
            ),
            method: paye?.pay_cycle?.method ?? null,
            paye_due: result.problems.length
              ? null
              : (paye?.employee_amount ?? null),
          },
        }),
      schemes_without_effective_version: (
        await this.schemeRepository.find({
          where: { companyId, jurisdictionCode: jurisdiction },
        })
      )
        .filter(
          (scheme) =>
            (!cycle ||
              scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX) &&
            !effective.some((item) => item.schemeCode === scheme.code),
        )
        .map((scheme) => scheme.code),
    };
  }

  private versionValues(
    dto: SaveStatutoryVersionDto,
    existing?: Pick<
      StatutorySchemeVersion,
      'payCycleRules' | 'payeEarningTreatments'
    >,
  ) {
    if (dto.effective_to && dto.effective_to < dto.effective_from)
      throw new BadRequestException(
        'The end date must be on or after the effective date.',
      );
    if (
      dto.remittance_due_type &&
      (!dto.remittance_basis ||
        (dto.remittance_due_type !== 'NEXT_MONTH_END' &&
          dto.remittance_due_days == null))
    )
      throw new BadRequestException(
        'Specify the remittance deadline basis and the number of days when applicable.',
      );
    if (
      dto.remittance_due_type === 'NEXT_MONTH_DAY' &&
      (dto.remittance_due_days! < 1 || dto.remittance_due_days! > 31)
    )
      throw new BadRequestException(
        'Enter a day between 1 and 31 for the following-month deadline.',
      );
    const bands = (dto.tax_bands ?? []).map((band, index) => ({
      sequence: index + 1,
      lowerBound: money(band.lower_bound, `Band ${index + 1} lower limit`)!,
      upperBound: money(band.upper_bound, `Band ${index + 1} upper limit`),
      fixedAmount: money(band.fixed_amount, `Band ${index + 1} fixed amount`)!,
      rate: percent(band.rate, `Band ${index + 1} rate`)!,
    }));
    const version = {
      effectiveFrom: dto.effective_from,
      effectiveTo: dto.effective_to ?? null,
      calculationMethod: dto.calculation_method,
      calculationBase: dto.calculation_base,
      employeeRate: percent(dto.employee_rate, 'Employee rate'),
      employerRate: percent(dto.employer_rate, 'Employer rate'),
      baseCeiling: money(dto.base_ceiling, 'Base ceiling'),
      payCycleRules:
        dto.pay_cycle_rules?.map((rule) => ({
          frequency: rule.frequency,
          method: rule.method,
          baseCeiling: money(
            rule.base_ceiling,
            `${rule.frequency} base ceiling`,
          ),
          bands: (rule.tax_bands ?? []).map((band) => ({
            lowerBound: money(band.lower_bound, 'Pay cycle lower limit')!,
            upperBound: money(band.upper_bound, 'Pay cycle upper limit'),
            fixedAmount: money(band.fixed_amount, 'Pay cycle fixed amount')!,
            rate: percent(band.rate, 'Pay cycle rate')!,
          })),
        })) ??
        existing?.payCycleRules ??
        [],
      payeEarningTreatments:
        dto.paye_earning_treatments?.map(
          (rule): PayeEarningTreatment => ({
            source: rule.source,
            componentCode: rule.component_code ?? null,
            taxablePercent: percent(rule.taxable_percent, 'Taxable share')!,
            authorityReference: rule.authority_reference.trim(),
            ...(rule.method && { method: rule.method }),
            ...(rule.withholding_rate != null && {
              withholdingRate: percent(
                rule.withholding_rate,
                'Separate withholding rate',
              ),
            }),
          }),
        ) ??
        existing?.payeEarningTreatments ??
        [],
      contributionFrequency: dto.contribution_frequency,
      applicability: dto.applicability,
      eligibilityRules: dto.eligibility_rules
        ? { ...dto.eligibility_rules }
        : null,
      deductBeforePaye: dto.deduct_before_paye,
      membershipNumberRequired: dto.membership_number_required,
      generatesLiability: dto.generates_liability,
      remittanceDueRule:
        dto.generates_liability &&
        dto.remittance_due_type &&
        dto.remittance_basis
          ? {
              type: dto.remittance_due_type,
              basis: dto.remittance_basis,
              ...(dto.remittance_due_type !== 'NEXT_MONTH_END'
                ? { days: dto.remittance_due_days }
                : {}),
            }
          : null,
      legalReference: cleanText(dto.legal_reference),
      changeReason: cleanText(dto.change_reason),
    };
    const problems = versionProblems(version, bands);
    if (problems.length) throw new BadRequestException(problems.join(' '));
    return { version, bands };
  }

  private async validatePayeEarningTreatments(
    manager: EntityManager,
    companyId: number,
    scheme: StatutoryScheme,
    version: Pick<
      StatutorySchemeVersion,
      'payeEarningTreatments' | 'calculationMethod' | 'calculationBase'
    >,
  ) {
    const rules = version.payeEarningTreatments ?? [];
    if (!rules.length) return;
    if (
      scheme.schemeType !== StatutorySchemeTypeEnum.INCOME_TAX ||
      version.calculationMethod !==
        StatutoryCalculationMethodEnum.PROGRESSIVE ||
      version.calculationBase !== StatutoryCalculationBaseEnum.TAXABLE_INCOME
    )
      throw new BadRequestException(
        'Earning treatments require a PAYE rule calculated on taxable income using tax bands.',
      );
    if (
      rules.some(
        ({ source, componentCode }) => source === 'BONUS' && !componentCode,
      )
    )
      throw new BadRequestException(
        'Select an earning component for each bonus treatment.',
      );
    if (rules.some(({ authorityReference }) => !authorityReference.trim()))
      throw new BadRequestException(
        'Enter an authority reference for each PAYE earning treatment.',
      );
    if (
      rules.some(
        ({ source, method }) =>
          method === 'ORIGINAL_PERIOD' && source !== 'ARREARS',
      )
    )
      throw new BadRequestException(
        'Original-period reassessment is available for linked salary arrears.',
      );
    if (
      rules.some(({ method, withholdingRate }) =>
        method === 'SEPARATE_RATE'
          ? withholdingRate == null
          : withholdingRate != null,
      )
    )
      throw new BadRequestException(
        'Supply a withholding rate for each separate-rate treatment.',
      );
    const keys = new Set(
      rules.map(
        ({ source, componentCode }) => `${source}:${componentCode ?? ''}`,
      ),
    );
    if (keys.size !== rules.length)
      throw new BadRequestException(
        'Enter only one PAYE treatment for each source and earning component.',
      );
    const codes = [
      ...new Set(
        rules.flatMap(({ componentCode }) =>
          componentCode ? [componentCode] : [],
        ),
      ),
    ];
    if (codes.length) {
      const components = await manager.getRepository(SalaryComponent).findBy({
        companyId,
        code: In(codes),
        category: SalaryComponentCategoryEnum.EARNING,
      });
      if (components.length !== codes.length)
        throw new BadRequestException(
          'Select earning components in this company for PAYE treatments.',
        );
    }
  }

  private async saveBands(
    manager: EntityManager,
    version: StatutorySchemeVersion,
    bands: Omit<
      StatutoryTaxBand,
      'id' | 'companyId' | 'schemeVersionId' | 'schemeVersion'
    >[],
  ) {
    if (!bands.length) return;
    const repository = manager.getRepository(StatutoryTaxBand);
    await repository.save(
      bands.map((band) =>
        repository.create({
          ...band,
          companyId: version.companyId,
          schemeVersionId: version.id,
        }),
      ),
    );
  }

  private async lockVersion(
    manager: EntityManager,
    companyId: number,
    id: number,
  ) {
    const version = await manager
      .getRepository(StatutorySchemeVersion)
      .findOne({
        where: { id, companyId },
        lock: { mode: 'pessimistic_write' },
      });
    if (!version) throw new NotFoundException('Statutory version not found.');
    return version;
  }

  private loadBands(manager: EntityManager, versionId: number) {
    return manager.getRepository(StatutoryTaxBand).find({
      where: { schemeVersionId: versionId },
      order: { sequence: 'ASC' },
    });
  }

  private async assertAvailablePayeCoverage(
    manager: EntityManager,
    scheme: StatutoryScheme,
    versions: Array<
      Pick<
        StatutorySchemeVersion,
        'effectiveFrom' | 'effectiveTo' | 'eligibilityRules'
      >
    >,
  ) {
    const others = await manager.getRepository(StatutoryScheme).find({
      where: {
        id: Not(scheme.id),
        companyId: scheme.companyId,
        jurisdictionCode: scheme.jurisdictionCode,
        schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
        isActive: true,
      },
      relations: { versions: true },
    });
    for (const other of others) {
      const conflict = other.versions.find(
        (approved) =>
          approved.status === StatutoryVersionStatusEnum.APPROVED &&
          !approved.requiresVerification &&
          versions.some(
            (version) =>
              (!version.effectiveTo ||
                approved.effectiveFrom <= version.effectiveTo) &&
              (!approved.effectiveTo ||
                version.effectiveFrom <= approved.effectiveTo) &&
              payeCoverageOverlaps(
                version.eligibilityRules,
                approved.eligibilityRules,
              ),
          ),
      );
      if (conflict)
        throw new ConflictException(
          `PAYE coverage overlaps ${other.code} version ${conflict.versionNumber} in this jurisdiction. Adjust the effective dates, tax residency or employment tax categories so only one rule applies.`,
        );
    }
  }

  /** A new version must start after the latest approved one. */
  private async assertAfterApproved(
    manager: EntityManager,
    version: StatutorySchemeVersion,
  ) {
    const latest = await manager.getRepository(StatutorySchemeVersion).findOne({
      where: {
        schemeId: version.schemeId,
        status: StatutoryVersionStatusEnum.APPROVED,
      },
      order: { effectiveFrom: 'DESC' },
    });
    if (latest && version.effectiveFrom <= latest.effectiveFrom)
      throw new BadRequestException(
        `The effective date must be after ${latest.effectiveFrom}, when approved version ${latest.versionNumber} starts.`,
      );
  }

  private async assertComponentLinks(
    manager: EntityManager,
    companyId: number,
    links: {
      employeeComponentCode: string | null;
      employerComponentCode: string | null;
    },
  ) {
    const checks: [string | null, SalaryComponentCategoryEnum, string][] = [
      [
        links.employeeComponentCode,
        SalaryComponentCategoryEnum.DEDUCTION,
        'Employee component',
      ],
      [
        links.employerComponentCode,
        SalaryComponentCategoryEnum.EMPLOYER_CONTRIBUTION,
        'Employer component',
      ],
    ];
    for (const [code, category, label] of checks) {
      if (!code) continue;
      const component = await manager
        .getRepository(SalaryComponent)
        .findOneBy({ companyId, code });
      if (!component)
        throw new BadRequestException(`${label} ${code} does not exist.`);
      if (component.category !== category)
        throw new BadRequestException(
          `${label} ${code} must be a ${category.toLowerCase().replace('_', ' ')} component.`,
        );
    }
  }
}

function isEffective(version: StatutorySchemeVersion, onDate: string) {
  return (
    version.status === StatutoryVersionStatusEnum.APPROVED &&
    !version.requiresVerification &&
    coversStatutoryDate(version, onDate)
  );
}

function assertCompanyApprover(actor: AuthenticatedUser) {
  const me = actor.companyMembershipId;
  if (!me)
    throw new ForbiddenException(
      'Only a member of this company can approve statutory versions.',
    );
}

/** Consistency rules for a statutory version's calculation. */
export function versionProblems(
  version: Pick<
    StatutorySchemeVersion,
    | 'calculationMethod'
    | 'calculationBase'
    | 'employeeRate'
    | 'employerRate'
    | 'applicability'
  > &
    Partial<
      Pick<
        StatutorySchemeVersion,
        | 'payCycleRules'
        | 'legalReference'
        | 'eligibilityRules'
        | 'generatesLiability'
        | 'deductBeforePaye'
        | 'membershipNumberRequired'
      >
    >,
  bands: Pick<
    StatutoryTaxBand,
    'lowerBound' | 'upperBound' | 'fixedAmount' | 'rate'
  >[],
  taxBandOptions?: TaxBandValidationOptions,
) {
  const problems: string[] = [];
  if (
    version.eligibilityRules?.employer_exemption_reference &&
    (Number(version.employeeRate) !== 0 ||
      Number(version.employerRate) !== 0 ||
      bands.length > 0 ||
      version.generatesLiability ||
      version.deductBeforePaye ||
      version.membershipNumberRequired)
  )
    problems.push(
      'An employer exemption requires zero rates and no membership deduction or remittance.',
    );
  if (
    version.calculationMethod === StatutoryCalculationMethodEnum.PROGRESSIVE
  ) {
    problems.push(...taxBandProblems(bands, taxBandOptions).errors);
    if (version.employeeRate || version.employerRate)
      problems.push('A progressive scheme takes its rates from the tax bands.');
  } else {
    if (bands.length) problems.push('Only progressive schemes have tax bands.');
    if (!version.employeeRate && !version.employerRate)
      problems.push('Enter an employee rate, an employer rate, or both.');
    if (version.calculationBase === StatutoryCalculationBaseEnum.TAXABLE_INCOME)
      problems.push(
        'Percentage schemes are calculated on earnings, not taxable income.',
      );
  }
  if (
    version.applicability === StatutoryApplicabilityEnum.EMPLOYER &&
    version.employeeRate &&
    Number(version.employeeRate) > 0
  )
    problems.push('An employer obligation cannot have an employee rate.');
  const frequencies = new Set<string>();
  for (const rule of version.payCycleRules ?? []) {
    if (frequencies.has(rule.frequency))
      problems.push(
        `Enter one rule for ${rule.frequency.toLowerCase()} payroll.`,
      );
    frequencies.add(rule.frequency);
    if (
      rule.method === 'MONTH_TO_DATE' &&
      (rule.bands.length || rule.baseCeiling !== null)
    )
      problems.push('Month-to-date rules use the main table and base ceiling.');
    if (rule.method === 'PER_PAY_RUN') {
      if (
        version.calculationMethod === StatutoryCalculationMethodEnum.PROGRESSIVE
      )
        problems.push(
          ...taxBandProblems(rule.bands, taxBandOptions).errors.map(
            (error) => `${rule.frequency}: ${error}`,
          ),
        );
      else if (rule.bands.length)
        problems.push('Only progressive rules use pay-cycle tax bands.');
    }
  }
  if (frequencies.size && !version.legalReference?.trim())
    problems.push(
      'Enter the authority or policy reference for the pay-cycle rules.',
    );
  return problems;
}

export function toSchemeInput(
  scheme: StatutoryScheme,
  version: StatutorySchemeVersion,
): StatutorySchemeInput {
  return {
    schemeCode: scheme.code,
    schemeName: scheme.name,
    schemeType: scheme.schemeType,
    employeeComponentCode: scheme.employeeComponentCode,
    employerComponentCode: scheme.employerComponentCode,
    versionId: version.id,
    versionNumber: version.versionNumber,
    membershipNumberRequired: version.membershipNumberRequired,
    calculationMethod: version.calculationMethod,
    calculationBase: version.calculationBase,
    employeeRate: version.employeeRate,
    employerRate: version.employerRate,
    baseCeiling: version.baseCeiling,
    payCycleRules: version.payCycleRules ?? [],
    payeEarningTreatments: version.payeEarningTreatments ?? [],
    applicability: version.applicability,
    eligibilityRules: version.eligibilityRules,
    deductBeforePaye: version.deductBeforePaye,
    generatesLiability: version.generatesLiability,
    remittanceDueRule: version.remittanceDueRule,
    legalReference: version.legalReference,
    bands: [...(version.taxBands ?? [])]
      .sort((a, b) => a.sequence - b.sequence)
      .map((band) => ({
        lowerBound: band.lowerBound,
        upperBound: band.upperBound,
        fixedAmount: band.fixedAmount,
        rate: band.rate,
      })),
  };
}

function coversStatutoryDate(version: StatutorySchemeVersion, date: string) {
  return (
    version.effectiveFrom <= date &&
    (!version.effectiveTo || version.effectiveTo >= date)
  );
}

function payePreviewDates(cycle: PayePayCyclePreviewDto) {
  const scheduledDate = cycle.scheduled_payment_date;
  const paymentDate = cycle.actual_payment_date ?? scheduledDate;
  const contributionMonth = paymentDate.slice(0, 7);
  const movedMonth = contributionMonth !== scheduledDate.slice(0, 7);
  return {
    paymentDate,
    contributionMonth,
    movedMonth,
    ruleDate: movedMonth ? paymentDate : scheduledDate,
  };
}

function previewPayeHistory(
  cycle: PayePayCyclePreviewDto,
  { paymentDate, contributionMonth }: ReturnType<typeof payePreviewDates>,
  context: StatutoryEmployeeContext,
  schemesOn: (date: string) => StatutorySchemeInput[],
) {
  const payCycle: StatutoryPayCycleContext = {
    frequency: cycle.frequency,
    contributionMonth,
    prior: [],
  };
  let otherMonthPayments = 0;
  const applicableByDate = new Map<string, StatutorySchemeInput[]>();
  for (const payment of cycle.earlier_payments ?? []) {
    if (payment.payment_date > paymentDate)
      throw new BadRequestException(
        'An earlier payment cannot be dated after the payment being tested.',
      );
    const taxableIncome = money(
      payment.taxable_income,
      'Earlier taxable income',
    )!;
    const withheld = money(payment.paye_withheld, 'Earlier PAYE withheld')!;
    if (payment.payment_date.slice(0, 7) !== contributionMonth) {
      otherMonthPayments += 1;
      continue;
    }
    const applicable =
      applicableByDate.get(payment.payment_date) ??
      schemesOn(payment.payment_date).filter(
        (scheme) =>
          scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
          !statutorySkipReason(scheme, context),
      );
    applicableByDate.set(payment.payment_date, applicable);
    const scheme = applicable.length === 1 ? applicable[0] : undefined;
    const rule = scheme?.payCycleRules?.find(
      ({ frequency }) => frequency === cycle.frequency,
    );
    if (!scheme || !rule)
      throw new BadRequestException(
        `Expected one applicable PAYE rule with a ${cycle.frequency.toLowerCase()} calculation on ${payment.payment_date}, the date of an earlier payment.`,
      );
    payCycle.prior.push({
      scheme_code: scheme.schemeCode,
      scheme_type: scheme.schemeType,
      version_id: scheme.versionId,
      employee_amount: withheld,
      employer_amount: '0.00',
      pay_cycle: {
        frequency: cycle.frequency,
        contribution_month: contributionMonth,
        method: rule.method,
        eligible_base: taxableIncome,
      },
    });
  }
  return { payCycle, otherMonthPayments };
}

export async function loadEffectiveStatutorySchemes(
  manager: EntityManager,
  companyId: number,
  onDate: string,
  jurisdiction?: string,
  branchJurisdiction?: string,
): Promise<StatutorySchemeInput[]> {
  const jurisdictionCode =
    jurisdiction ??
    (
      await manager.getRepository(PayrollSettings).findOne({
        where: { companyId },
        select: { jurisdictionCode: true },
      })
    )?.jurisdictionCode ??
    'TZ_MAINLAND';
  if (!branchJurisdiction || branchJurisdiction === jurisdictionCode) {
    return effectiveStatutoryInputs(
      await loadActiveStatutorySchemes(manager, companyId, jurisdictionCode),
      onDate,
    );
  }
  const schemes = await loadActiveStatutorySchemes(manager, companyId, [
    jurisdictionCode,
    branchJurisdiction,
  ]);
  const branchJurisdictions = new Set([branchJurisdiction]);
  return effectiveStatutoryInputs(
    schemes.filter((scheme) =>
      schemeMatchesPayrollJurisdiction(
        scheme,
        jurisdictionCode,
        branchJurisdictions,
      ),
    ),
    onDate,
  );
}

function loadActiveStatutorySchemes(
  manager: EntityManager,
  companyId: number,
  jurisdictionCode: string | string[],
) {
  return manager.getRepository(StatutoryScheme).find({
    where: {
      companyId,
      isActive: true,
      jurisdictionCode: Array.isArray(jurisdictionCode)
        ? In(jurisdictionCode)
        : jurisdictionCode,
    },
    relations: { versions: { taxBands: true } },
    order: { code: 'ASC' },
  });
}

function effectiveStatutoryInputs(schemes: StatutoryScheme[], onDate: string) {
  return schemes.flatMap((scheme) => {
    const versions = (scheme.versions ?? []).filter((item) =>
      isEffective(item, onDate),
    );
    const selected = usesBranchPayrollJurisdiction(scheme.schemeType)
      ? versions
      : versions.slice(0, 1);
    return selected.map((version) => toSchemeInput(scheme, version));
  });
}
