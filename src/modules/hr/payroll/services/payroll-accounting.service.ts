import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { CompaniesService } from '../../../companies/companies.service';
import { Role } from '../../../roles/entities/role.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  SaveAccountingMappingsDto,
  SaveApprovalWorkflowDto,
  SaveGlAccountDto,
} from '../dto/payroll-setup.dto';
import {
  PayrollAccountingMapping,
  PayrollGlAccount,
} from '../entities/payroll-accounting.entities';
import {
  PayrollApprovalLevel,
  PayrollApprovalWorkflow,
} from '../entities/payroll-approval.entities';
import { SalaryComponent } from '../entities/salary-component.entity';
import { resolveEarningRules } from './payroll-earning-rules';
import {
  GlAccountTypeEnum,
  PAYROLL_RUN_STAGES,
  PayrollApprovalWorkflowTypeEnum,
  PayrollApproverTypeEnum,
  PayrollPostingEventEnum,
  PayrollRecordStatusEnum,
} from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import {
  assertExpectedVersion,
  cleanText,
  payrollBusinessDate,
} from './payroll-setup.helpers';

@Injectable()
export class PayrollAccountingService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(PayrollGlAccount)
    private readonly accountRepository: Repository<PayrollGlAccount>,
    @InjectRepository(PayrollAccountingMapping)
    private readonly mappingRepository: Repository<PayrollAccountingMapping>,
    @InjectRepository(PayrollApprovalWorkflow)
    private readonly workflowRepository: Repository<PayrollApprovalWorkflow>,
    private readonly companies: CompaniesService,
  ) {}

  /* ---------- GL accounts ---------- */

  listAccounts(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.accountRepository.find({
      where: { companyId },
      order: { accountType: 'ASC', code: 'ASC' },
    });
  }

  async createAccount(actor: AuthenticatedUser, dto: SaveGlAccountDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (await this.accountRepository.existsBy({ companyId, code: dto.code }))
      throw new ConflictException(`GL account ${dto.code} already exists.`);
    const account = await this.accountRepository.save(
      this.accountRepository.create({
        companyId,
        code: dto.code,
        name: dto.name.trim(),
        accountType: dto.account_type,
        status:
          dto.is_active === false
            ? PayrollRecordStatusEnum.INACTIVE
            : PayrollRecordStatusEnum.ACTIVE,
      }),
    );
    await this.auditService.log({
      actor,
      companyId,
      action: 'payroll.gl_account.created',
      entityType: 'PAYROLL_GL_ACCOUNT',
      entityId: account.id,
      afterValues: { ...account },
    });
    return account;
  }

  async updateAccount(
    actor: AuthenticatedUser,
    id: number,
    dto: SaveGlAccountDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const account = await this.accountRepository.findOneBy({ id, companyId });
    if (!account) throw new NotFoundException('GL account not found.');
    assertExpectedVersion(account, dto.expected_version, 'The account');
    if (dto.code !== account.code || dto.account_type !== account.accountType) {
      const [posted] = await this.dataSource.query<{ present: number }[]>(
        'SELECT 1 AS present FROM payroll_ledger_lines WHERE company_id=$1 AND account_id=$2 LIMIT 1',
        [companyId, id],
      );
      if (posted)
        throw new ConflictException(
          'Keep the existing code and type for an account with posted payroll journals. Create a new account for a different code or type.',
        );
    }
    if (dto.code !== account.code) {
      if (await this.accountRepository.existsBy({ companyId, code: dto.code }))
        throw new ConflictException(`GL account ${dto.code} already exists.`);
    }
    if (dto.is_active === false) {
      const used = await this.mappingRepository
        .createQueryBuilder('mapping')
        .where('mapping.companyId = :companyId', { companyId })
        .andWhere(
          '(mapping.debitAccountId = :id OR mapping.creditAccountId = :id)',
          { id },
        )
        .getCount();
      if (used)
        throw new BadRequestException(
          'This account is used by accounting mappings; remap them first.',
        );
    }
    const before = { ...account };
    account.code = dto.code;
    account.name = dto.name.trim();
    account.accountType = dto.account_type;
    if (dto.is_active !== undefined)
      account.status = dto.is_active
        ? PayrollRecordStatusEnum.ACTIVE
        : PayrollRecordStatusEnum.INACTIVE;
    const saved = await this.accountRepository.save(account);
    await this.auditService.log({
      actor,
      companyId,
      action: 'payroll.gl_account.updated',
      entityType: 'PAYROLL_GL_ACCOUNT',
      entityId: saved.id,
      beforeValues: before,
      afterValues: { ...saved },
    });
    return saved;
  }

  /* ---------- Accounting mappings ---------- */

  async listMappings(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const [mappings, catalog] = await Promise.all([
      this.mappingRepository.find({
        where: { companyId },
        relations: { component: true, debitAccount: true, creditAccount: true },
      }),
      this.dataSource.getRepository(SalaryComponent).find({
        where: { companyId, status: PayrollRecordStatusEnum.ACTIVE },
        order: { category: 'ASC', displayOrder: 'ASC', code: 'ASC' },
      }),
    ]);
    const date = payrollBusinessDate();
    const components = await resolveEarningRules(
      this.dataSource.manager,
      catalog,
      date,
    );
    const byId = new Map(
      components.map((component) => [component.id, component]),
    );
    const mapped = new Set(
      mappings.map((mapping) => mapping.componentId).filter(Boolean),
    );
    return {
      mappings: mappings.map((mapping) => ({
        ...mapping,
        component:
          (mapping.componentId && byId.get(mapping.componentId)) ||
          mapping.component,
      })),
      unmapped_components: components
        .filter((component) => !mapped.has(component.id))
        .map((component) => ({
          id: component.id,
          code: component.code,
          name: component.name,
          category: component.category,
        })),
      net_salary_payment_mapped: mappings.some(
        (mapping) =>
          mapping.postingEvent === PayrollPostingEventEnum.NET_SALARY_PAYMENT,
      ),
    };
  }

  /** Upserts the given mappings (one per component / posting event). */
  async saveMappings(actor: AuthenticatedUser, dto: SaveAccountingMappingsDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      if (
        dto.mappings.some(
          ({ posting_event }) =>
            posting_event === PayrollPostingEventEnum.RECOVERY_RECEIPT,
        )
      )
        await lockPayrollLifecycle(manager, companyId);
      const accounts = await manager
        .getRepository(PayrollGlAccount)
        .find({ where: { companyId } });
      const accountByCode = new Map(accounts.map((item) => [item.code, item]));
      const componentCodes = dto.mappings
        .map((item) => item.component_code?.trim().toUpperCase())
        .filter((code): code is string => Boolean(code));
      const components = componentCodes.length
        ? await manager
            .getRepository(SalaryComponent)
            .find({ where: { companyId, code: In(componentCodes) } })
        : [];
      const componentByCode = new Map(
        components.map((item) => [item.code, item]),
      );
      const repository = manager.getRepository(PayrollAccountingMapping);
      const seen = new Set<string>();
      const saved: PayrollAccountingMapping[] = [];
      for (const item of dto.mappings) {
        const componentCode = item.component_code?.trim().toUpperCase() ?? null;
        const isComponent =
          item.posting_event === PayrollPostingEventEnum.COMPONENT;
        if (isComponent !== Boolean(componentCode))
          throw new BadRequestException(
            isComponent
              ? 'A component mapping needs a component code.'
              : `${item.posting_event} is not mapped to a component.`,
          );
        const key = componentCode ?? item.posting_event;
        if (seen.has(key))
          throw new BadRequestException(`${key} is mapped more than once.`);
        seen.add(key);
        const component = componentCode
          ? componentByCode.get(componentCode)
          : null;
        if (componentCode && !component)
          throw new BadRequestException(
            `Component ${componentCode} does not exist.`,
          );
        const debit = accountByCode.get(
          item.debit_account_code.trim().toUpperCase(),
        );
        const credit = accountByCode.get(
          item.credit_account_code.trim().toUpperCase(),
        );
        if (!debit || !credit)
          throw new BadRequestException(
            `${key}: unknown GL account ${!debit ? item.debit_account_code : item.credit_account_code}.`,
          );
        if (debit.id === credit.id)
          throw new BadRequestException(
            `${key}: debit and credit accounts must differ.`,
          );
        if (
          debit.status !== PayrollRecordStatusEnum.ACTIVE ||
          credit.status !== PayrollRecordStatusEnum.ACTIVE
        )
          throw new BadRequestException(`${key}: GL account is inactive.`);
        if (
          item.posting_event === PayrollPostingEventEnum.RECOVERY_RECEIPT &&
          (![GlAccountTypeEnum.BANK, GlAccountTypeEnum.ASSET].includes(
            debit.accountType,
          ) ||
            credit.accountType !== GlAccountTypeEnum.ASSET)
        )
          throw new BadRequestException(
            'A direct recovery receipt requires a bank or cash asset debit and a receivable asset credit.',
          );
        const existing = await repository.findOne({
          where: component
            ? { companyId, componentId: component.id }
            : { companyId, postingEvent: item.posting_event },
        });
        const mapping =
          existing ??
          repository.create({
            companyId,
            postingEvent: item.posting_event,
            componentId: component?.id ?? null,
          });
        mapping.debitAccountId = debit.id;
        mapping.creditAccountId = credit.id;
        mapping.updatedByCompanyUserId = actor.companyMembershipId ?? null;
        saved.push(await repository.save(mapping));
      }
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.accounting_mappings.saved',
          entityType: 'PAYROLL_ACCOUNTING_MAPPING',
          entityId: 'bulk',
          afterValues: { mappings: dto.mappings },
        },
        manager,
      );
      return saved;
    });
  }

  async deleteMapping(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const mapping = await this.mappingRepository.findOneBy({ id, companyId });
    if (!mapping) throw new NotFoundException('Mapping not found.');
    await this.mappingRepository.delete({ id, companyId });
    await this.auditService.log({
      actor,
      companyId,
      action: 'payroll.accounting_mapping.deleted',
      entityType: 'PAYROLL_ACCOUNTING_MAPPING',
      entityId: id,
      beforeValues: { ...mapping },
    });
    return { deleted: true };
  }

  /* ---------- Approval workflows ---------- */

  async getWorkflow(
    actor: AuthenticatedUser,
    type: PayrollApprovalWorkflowTypeEnum,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const workflow = await this.workflowRepository.findOne({
      where: { companyId, workflowType: type },
      relations: { levels: { role: true, companyUser: { user: true } } },
    });
    if (!workflow) return null;
    return {
      ...workflow,
      levels: [...workflow.levels]
        .sort((a, b) => a.levelOrder - b.levelOrder)
        .map((level) => ({
          id: level.id,
          level_order: level.levelOrder,
          name: level.name,
          responsibility: level.responsibility,
          approver_type: level.approverType,
          role_id: level.roleId,
          role_name: level.role?.display_name ?? level.role?.name ?? null,
          company_user_id: level.companyUserId,
          company_user_name: level.companyUser?.user
            ? [
                level.companyUser.user.first_name,
                level.companyUser.user.last_name,
              ]
                .filter(Boolean)
                .join(' ')
            : null,
        })),
    };
  }

  async saveWorkflow(
    actor: AuthenticatedUser,
    type: PayrollApprovalWorkflowTypeEnum,
    dto: SaveApprovalWorkflowDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const isRun = type === PayrollApprovalWorkflowTypeEnum.PAYROLL_RUN;
    const adjustmentPermission =
      type === PayrollApprovalWorkflowTypeEnum.ARREARS
        ? 'payroll:arrears-approve'
        : type === PayrollApprovalWorkflowTypeEnum.RECOVERY
          ? 'payroll:deductions-approve'
          : null;
    if (
      adjustmentPermission &&
      !this.hrAccessService.hasCompanyScope(
        narrowActorToPermissions(actor, ['payroll:config']),
      )
    )
      throw new ForbiddenException(
        'Company-wide payroll setup permission is required.',
      );
    if (isRun) {
      if (
        !hasPermission(actor.permissions, 'payroll:workflow-manage') ||
        !this.hrAccessService.hasCompanyScope(
          narrowActorToPermissions(actor, ['payroll:workflow-manage']),
        )
      )
        throw new ForbiddenException(
          'Payroll workflow management permission is required.',
        );
      const names = dto.levels.map(({ name }) => name.trim());
      const validOrder = PAYROLL_RUN_STAGES.filter((name) =>
        names.includes(name),
      );
      if (
        names.length !== validOrder.length ||
        names.some((name, index) => validOrder[index] !== name)
      )
        throw new BadRequestException(
          'Assign at most one Review and one Approval stage, in that order.',
        );
      const users = dto.levels.flatMap((level) =>
        level.company_user_id ? [level.company_user_id] : [],
      );
      if (new Set(users).size !== users.length)
        throw new BadRequestException(
          'Assign different people to review and approve payroll.',
        );
    } else if (dto.is_active && !dto.levels.length) {
      throw new BadRequestException(
        'An active approval workflow needs at least one level.',
      );
    }
    await this.dataSource.transaction(async (manager) => {
      if (isRun || adjustmentPermission)
        await lockPayrollLifecycle(manager, companyId);
      for (const [index, level] of dto.levels.entries()) {
        const label = `Level ${index + 1} (${level.name})`;
        const permission =
          adjustmentPermission ??
          (level.name.trim() === 'Review'
            ? 'payroll:runs-review'
            : 'payroll:runs-approve');
        if (level.approver_type === PayrollApproverTypeEnum.ROLE) {
          if (!level.role_id || level.company_user_id)
            throw new BadRequestException(`${label}: choose a role.`);
          const role = await manager.getRepository(Role).findOne({
            where: { id: level.role_id, company_id: companyId },
            ...((isRun || adjustmentPermission) && {
              relations: { permissions: true },
            }),
          });
          if (!role) throw new BadRequestException(`${label}: role not found.`);
          if (
            (isRun || adjustmentPermission) &&
            !hasPermission(
              role.permissions.map(({ name }) => name),
              permission,
            )
          )
            throw new BadRequestException(
              `${label}: choose a role with ${permission}.`,
            );
        } else {
          if (!level.company_user_id || level.role_id)
            throw new BadRequestException(`${label}: choose a user.`);
          const member = await manager.getRepository(CompanyUser).findOneBy({
            id: level.company_user_id,
            company_id: companyId,
            status: 'active',
          });
          if (!member)
            throw new BadRequestException(`${label}: user not found.`);
          if (isRun || adjustmentPermission) {
            const eligible =
              await this.companies.listActiveMembershipsWithPermission(
                companyId,
                permission,
                manager,
              );
            if (
              !eligible.some(({ membershipId }) => membershipId === member.id)
            )
              throw new BadRequestException(
                `${label}: choose a user with ${permission}.`,
              );
          }
        }
      }
      const repository = manager.getRepository(PayrollApprovalWorkflow);
      const existing = await repository.findOne({
        where: { companyId, workflowType: type },
        lock: { mode: 'pessimistic_write' },
      });
      if (existing)
        assertExpectedVersion(existing, dto.expected_version, 'The workflow');
      const levelRepository = manager.getRepository(PayrollApprovalLevel);
      const before = existing
        ? {
            ...existing,
            levels: await levelRepository.find({
              where: { workflowId: existing.id },
              order: { levelOrder: 'ASC' },
            }),
          }
        : null;
      const workflow =
        existing ?? repository.create({ companyId, workflowType: type });
      workflow.name = dto.name.trim();
      workflow.isActive = isRun ? dto.levels.length > 0 : dto.is_active;
      workflow.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      const saved = await repository.save(workflow);
      await levelRepository.delete({ workflowId: saved.id });
      await levelRepository.save(
        dto.levels.map((level, index) =>
          levelRepository.create({
            companyId,
            workflowId: saved.id,
            levelOrder: index + 1,
            name: level.name.trim(),
            responsibility: cleanText(level.responsibility),
            approverType: level.approver_type,
            roleId:
              level.approver_type === PayrollApproverTypeEnum.ROLE
                ? level.role_id!
                : null,
            companyUserId:
              level.approver_type === PayrollApproverTypeEnum.USER
                ? level.company_user_id!
                : null,
          }),
        ),
      );
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.approval_workflow.saved',
          entityType: 'PAYROLL_APPROVAL_WORKFLOW',
          entityId: saved.id,
          beforeValues: before,
          afterValues: { ...saved, levels: dto.levels },
        },
        manager,
      );
    });
    return this.getWorkflow(actor, type);
  }

  /** Company roles and active users that can be chosen as approvers. */
  async approverOptions(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const [
      roles,
      members,
      reviewers,
      approvers,
      preparers,
      enrollmentPreparers,
    ] = await Promise.all([
      this.dataSource.getRepository(Role).find({
        where: { company_id: companyId },
        relations: { permissions: true },
        order: { name: 'ASC' },
      }),
      this.dataSource.getRepository(CompanyUser).find({
        where: { company_id: companyId, status: 'active' },
        relations: { user: true },
      }),
      this.companies.listActiveMembershipsWithPermission(
        companyId,
        'payroll:runs-review',
      ),
      this.companies.listActiveMembershipsWithPermission(
        companyId,
        'payroll:runs-approve',
      ),
      this.companies.listActiveMembershipsWithPermission(
        companyId,
        'payroll:runs-process',
      ),
      this.companies.listActiveMembershipsWithPermission(
        companyId,
        'payroll:profiles',
      ),
    ]);
    return {
      roles: roles.map((role) => ({
        id: role.id,
        name: role.name,
        display_name: role.display_name ?? role.name,
        can_review_run: hasPermission(
          role.permissions.map(({ name }) => name),
          'payroll:runs-review',
        ),
        can_approve_run: hasPermission(
          role.permissions.map(({ name }) => name),
          'payroll:runs-approve',
        ),
      })),
      users: members
        .map((member) => ({
          id: member.id,
          name: [member.user?.first_name, member.user?.last_name]
            .filter(Boolean)
            .join(' '),
          email: member.user?.email ?? null,
          can_review_run: reviewers.some(
            ({ membershipId }) => membershipId === member.id,
          ),
          can_approve_run: approvers.some(
            ({ membershipId }) => membershipId === member.id,
          ),
          can_prepare_run: preparers.some(
            ({ membershipId }) => membershipId === member.id,
          ),
          can_prepare_enrollment: enrollmentPreparers.some(
            ({ membershipId }) => membershipId === member.id,
          ),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }
}
