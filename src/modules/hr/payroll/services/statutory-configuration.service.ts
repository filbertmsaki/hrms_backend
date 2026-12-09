import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  ApproveStatutoryVersionDto,
  CreateStatutorySchemeDto,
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
} from '../entities/statutory.entities';
import {
  SalaryComponentCategoryEnum,
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutoryVersionStatusEnum,
} from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import { countPayrollEmployerHeadcount } from './payroll-employer-headcount';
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
  StatutorySchemeInput,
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
        .map((version) => ({
          ...version,
          taxBands: [...(version.taxBands ?? [])].sort(
            (a, b) => a.sequence - b.sequence,
          ),
        }));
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
          jurisdictionCode: dto.jurisdiction_code?.trim() || 'TZ_MAINLAND',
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
          .existsBy({
            schemeId: scheme.id,
            status: StatutoryVersionStatusEnum.APPROVED,
          });
        if (!approved)
          throw new BadRequestException(
            'A scheme can be activated only once a version is approved.',
          );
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
    const values = this.versionValues(dto);
    return this.dataSource.transaction(async (manager) => {
      const version = await this.lockVersion(manager, companyId, versionId);
      assertExpectedVersion(version, dto.expected_version, 'The version');
      if (!EDITABLE_VERSION_STATUSES.includes(version.status))
        throw new BadRequestException(
          'Only draft or rejected versions can be edited.',
        );
      const before = { ...version };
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
      const bands = await manager.getRepository(StatutoryTaxBand).find({
        where: { schemeVersionId: version.id },
        order: { sequence: 'ASC' },
      });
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
    return this.dataSource.transaction(async (manager) => {
      const version = await this.lockVersion(manager, companyId, versionId);
      if (version.status !== StatutoryVersionStatusEnum.PENDING_APPROVAL)
        throw new BadRequestException(
          'Only a version pending approval can be approved.',
        );
      assertCompanyApprover(actor);
      if (!dto.rates_verified)
        throw new BadRequestException(
          'Confirm the rates, bases and applicability were verified with the relevant authority.',
        );
      await this.assertAfterApproved(manager, version);
      const repository = manager.getRepository(StatutorySchemeVersion);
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
  ): Promise<StatutorySchemeInput[]> {
    return loadEffectiveStatutorySchemes(
      manager ?? this.dataSource.manager,
      companyId,
      onDate,
    );
  }

  async preview(actor: AuthenticatedUser, dto: StatutoryPreviewDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const onDate = dto.as_of ?? isoDay(new Date());
    let schemes = await this.effectiveSchemeInputs(companyId, onDate);
    if (dto.draft_version_id) {
      const draft = await this.versionRepository.findOne({
        where: { id: dto.draft_version_id, companyId },
        relations: { scheme: true, taxBands: true },
      });
      if (!draft) throw new NotFoundException('Version not found.');
      schemes = [
        ...schemes.filter((item) => item.schemeCode !== draft.scheme.code),
        toSchemeInput(draft.scheme, draft),
      ];
    }
    const employerSector =
      dto.employer_sector ??
      (
        await this.dataSource
          .getRepository(PayrollSettings)
          .findOne({ where: { companyId }, select: { employerSector: true } })
      )?.employerSector ??
      null;
    const employerHeadcount =
      dto.employer_headcount ??
      (await countPayrollEmployerHeadcount(
        this.dataSource.manager,
        companyId,
        onDate,
      ));
    const gross = money(dto.gross, 'Gross')!;
    const result = calculateStatutoryObligations(
      schemes,
      {
        gross,
        basic: money(dto.basic, 'Basic') ?? gross,
        payeEarnings: money(dto.paye_earnings, 'Taxable earnings') ?? gross,
        pensionable: money(dto.pensionable, 'Pensionable earnings') ?? gross,
        sdlBase: gross,
        wcfBase: gross,
      },
      {
        memberships: (dto.memberships ?? []).map((item) =>
          item.trim().toUpperCase(),
        ),
        loanBeneficiary: dto.loan_beneficiary ?? false,
        employerHeadcount,
        employerSector,
      },
    );
    return {
      as_of: onDate,
      employer_sector: employerSector,
      employer_headcount: employerHeadcount,
      ...result,
      schemes_without_effective_version: (
        await this.schemeRepository.find({ where: { companyId } })
      )
        .filter(
          (scheme) => !schemes.some((item) => item.schemeCode === scheme.code),
        )
        .map((scheme) => scheme.code),
    };
  }

  private versionValues(dto: SaveStatutoryVersionDto) {
    if (dto.effective_to && dto.effective_to < dto.effective_from)
      throw new BadRequestException(
        'The end date must be on or after the effective date.',
      );
    if (
      dto.remittance_due_type &&
      (!dto.remittance_basis ||
        (dto.remittance_due_type === 'DAYS_AFTER' &&
          dto.remittance_due_days == null))
    )
      throw new BadRequestException(
        'Specify the remittance deadline basis and the number of days when applicable.',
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
              ...(dto.remittance_due_type === 'DAYS_AFTER'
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
    version.effectiveFrom <= onDate &&
    (!version.effectiveTo || version.effectiveTo >= onDate)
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
  >,
  bands: Pick<
    StatutoryTaxBand,
    'lowerBound' | 'upperBound' | 'fixedAmount' | 'rate'
  >[],
) {
  const problems: string[] = [];
  if (
    version.calculationMethod === StatutoryCalculationMethodEnum.PROGRESSIVE
  ) {
    problems.push(...taxBandProblems(bands).errors);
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
  return problems;
}

function toSchemeInput(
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

export async function loadEffectiveStatutorySchemes(
  manager: EntityManager,
  companyId: number,
  onDate: string,
): Promise<StatutorySchemeInput[]> {
  const settings = await manager
    .getRepository(PayrollSettings)
    .findOne({ where: { companyId }, select: { jurisdictionCode: true } });
  const schemes = await manager.getRepository(StatutoryScheme).find({
    where: {
      companyId,
      isActive: true,
      jurisdictionCode: settings?.jurisdictionCode ?? 'TZ_MAINLAND',
    },
    relations: { versions: { taxBands: true } },
    order: { code: 'ASC' },
  });
  return schemes.flatMap((scheme) => {
    const version = (scheme.versions ?? []).find((item) =>
      isEffective(item, onDate),
    );
    return version ? [toSchemeInput(scheme, version)] : [];
  });
}
