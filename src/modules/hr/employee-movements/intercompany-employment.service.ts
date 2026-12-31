import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { isDeepStrictEqual } from 'node:util';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';
import { hasPermission } from '../../../common/utils/permission.util';
import { Company } from '../../companies/entities/company.entity';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { sha256Json } from '../contracts/contract-live-values';
import { EmployeesService } from '../employees/employees.service';
import { Employee } from '../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../employees/enums/employment-status.enum';
import { EmploymentHistoryService } from '../employment-history/employment-history.service';
import { EmploymentEventTypeEnum } from '../employment-history/enums/employment-event-type.enum';
import { lockPayrollLifecycle } from '../payroll/services/payroll-change-window';
import { payrollBusinessDate } from '../payroll/services/payroll-setup.helpers';
import { HrAccessService } from '../shared/hr-access.service';
import { normalizeDateInput } from '../shared/hr.utils';
import {
  captureContract,
  captureIssuer,
  capturePlacement,
  verifyEvidenceDocument,
} from './intercompany-employment-evidence';
import {
  changesLegalEmployer,
  readWorkflowSnapshot,
  type WorkflowSnapshot,
} from './intercompany-employment-workflows';
import type {
  DecideIntercompanyHandoffDto,
  SubmitIntercompanyHandoffDto,
} from './intercompany-employment.controller';

const REVIEW = 'employee_movements:intercompany-review';
const FINANCE = 'employee_movements:intercompany-finance';
const CLOSED = ['COMPLETED', 'CANCELLED'];
type FinanceDisposition = {
  leave: string;
  loan_advance: string;
  wage_hold: string;
  final_settlement?: string;
  payroll: string;
};
type Decision = {
  action: string;
  company_id: number;
  user_id: number;
  at: string;
  evidence_reference: string;
  evidence_document_id?: number;
  request_hash?: string;
  finance_disposition?: FinanceDisposition;
  workflow_snapshots?: WorkflowSnapshot[];
};
type IdentityMethod = 'SHARED_ACCOUNT' | 'REVIEWED_EVIDENCE';
type Handoff = {
  id: number;
  status: string;
  source_company_id: number;
  receiving_company_id: number;
  source_employee_id: number;
  receiving_employee_id: number | null;
  mode: SubmitIntercompanyHandoffDto['mode'];
  effective_date: string;
  end_date: string | null;
  source_employer_reference: string;
  receiving_employer_reference: string | null;
  requested_by_user_id: number;
  confirmed_source_finance_at: Date | null;
  confirmed_receiving_finance_at: Date | null;
  source_offboarding_id: number | null;
  decisions: Decision[];
  completed_at: Date | null;
  organization_id: number | null;
  person_id: string | null;
  reason: string | null;
  source_issuer: ReturnType<typeof captureIssuer> | null;
  receiving_issuer: ReturnType<typeof captureIssuer> | null;
  receiving_placement: Awaited<ReturnType<typeof capturePlacement>> | null;
  receiving_contract: Awaited<ReturnType<typeof captureContract>> | null;
  identity_method: IdentityMethod | null;
};
const fields = `id, status, source_company_id, receiving_company_id, source_employee_id, receiving_employee_id,
  mode, effective_date::text, end_date::text, source_employer_reference, receiving_employer_reference, requested_by_user_id,
  confirmed_source_finance_at, confirmed_receiving_finance_at, source_offboarding_id, decisions, completed_at,
  organization_id, person_id, reason, source_issuer, receiving_issuer, receiving_placement, receiving_contract, identity_method`;

@Injectable()
export class IntercompanyEmploymentService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
    private readonly history: EmploymentHistoryService,
    private readonly employees: EmployeesService,
  ) {}

  private allows(actor: AuthenticatedUser, permission: string) {
    return (
      Boolean(actor.companyMembershipId) &&
      hasPermission(actor.permissions, permission) &&
      this.access.hasCompanyScope(narrowActorToPermissions(actor, [permission]))
    );
  }

  private scope(actor: AuthenticatedUser, permission: string) {
    if (!this.allows(actor, permission))
      throw new ForbiddenException(
        'Intercompany cases require company-wide scope for this action.',
      );
    return this.access.ensureActorCompanyId(actor);
  }

  private view(row: Handoff, company: number, actor: AuthenticatedUser) {
    const isSource = row.source_company_id === company;
    const canReview = this.allows(actor, REVIEW);
    const canFinance = this.allows(actor, FINANCE);
    return {
      id: row.id,
      status: row.status,
      mode: row.mode,
      side: isSource ? 'SOURCE' : 'RECEIVING',
      effective_date: row.effective_date,
      end_date: row.end_date,
      secondment_active:
        row.mode === 'SECONDMENT' &&
        row.status === 'COMPLETED' &&
        row.end_date !== null &&
        row.end_date >= payrollBusinessDate(),
      reason: row.reason,
      requires_replacement:
        row.organization_id === null && !CLOSED.includes(row.status),
      source_company_id: row.source_company_id,
      receiving_company_id: row.receiving_company_id,
      employee_id: isSource
        ? row.source_employee_id
        : row.receiving_employee_id,
      legal_employer_reference: isSource
        ? row.source_employer_reference
        : row.receiving_employer_reference,
      issuer: isSource ? row.source_issuer : row.receiving_issuer,
      receiving_placement: isSource ? undefined : row.receiving_placement,
      receiving_contract_reference: isSource
        ? undefined
        : row.receiving_contract?.reference_no,
      identity_verified: row.identity_method !== null,
      source_finance_confirmed: Boolean(row.confirmed_source_finance_at),
      receiving_finance_confirmed: Boolean(row.confirmed_receiving_finance_at),
      source_offboarding_id:
        isSource && canFinance ? row.source_offboarding_id : undefined,
      decisions: row.decisions.map(
        ({
          action,
          company_id,
          at,
          evidence_reference,
          evidence_document_id,
          finance_disposition,
          user_id,
        }) =>
          company_id === company &&
          (['CONFIRM_FINANCE', 'COMPLETE'].includes(action)
            ? canFinance
            : canReview)
            ? {
                action,
                company_id,
                at,
                evidence_reference,
                evidence_document_id,
                finance_disposition,
                user_id,
              }
            : { action, company_id, at },
      ),
    };
  }

  async list(actor: AuthenticatedUser) {
    const canReview = this.allows(actor, REVIEW);
    const company = this.scope(actor, canReview ? REVIEW : FINANCE);
    const rows = await this.dataSource.query<Handoff[]>(
      `SELECT ${fields} FROM intercompany_employment_handoffs
      WHERE $1 IN (source_company_id, receiving_company_id) ORDER BY id DESC LIMIT 250`,
      [company],
    );
    return rows.map((row) => this.view(row, company, actor));
  }

  async workflows(actor: AuthenticatedUser, id: number) {
    const company = this.scope(actor, FINANCE);
    if (id < 1 || id > 2_147_483_647)
      throw new BadRequestException('Invalid handoff ID.');
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      const [row] = await manager.query<Handoff[]>(
        `SELECT ${fields} FROM intercompany_employment_handoffs
         WHERE id = $1 AND $2 IN (source_company_id, receiving_company_id)`,
        [id, company],
      );
      if (!row) throw new NotFoundException('Intercompany handoff not found.');
      const source = company === row.source_company_id;
      const side = source ? 'SOURCE' : 'RECEIVING';
      const confirmation = row.decisions.find(
        ({ action, company_id }) =>
          action === 'CONFIRM_FINANCE' && company_id === company,
      );
      const confirmedAt = source
        ? row.confirmed_source_finance_at
        : row.confirmed_receiving_finance_at;
      if (CLOSED.includes(row.status) || row.organization_id === null) {
        const archived =
          row.decisions.find(({ action }) => action === 'COMPLETE')
            ?.workflow_snapshots ??
          confirmation?.workflow_snapshots ??
          [];
        return {
          side,
          confirmed_at: confirmedAt,
          snapshot: archived.find((snapshot) => snapshot.side === side) ?? null,
          archived: true,
          can_complete: false,
          blockers: [],
          source_separations: [],
        };
      }

      const snapshot = await readWorkflowSnapshot(manager, row, side);
      const peer =
        row.status === 'READY' && source
          ? await readWorkflowSnapshot(manager, row, 'RECEIVING')
          : null;
      const blockers = this.workflowBlockers(
        peer ? [snapshot, peer] : [snapshot],
      );
      const sourceSeparations =
        source &&
        changesLegalEmployer(row.mode) &&
        !confirmedAt &&
        row.status === 'RECEIVING_APPROVED'
          ? await manager.query<
              { id: number; reference: string; last_working_date: string }[]
            >(
              `SELECT id, offboarding_code AS reference, last_working_date::text FROM offboarding_requests
             WHERE company_id = $1 AND employee_id = $2 AND deleted_at IS NULL AND status = 'completed'
               AND last_working_date < $3::date ORDER BY last_working_date DESC, id DESC`,
              [company, row.source_employee_id, row.effective_date],
            )
          : [];
      return {
        side,
        confirmed_at: confirmedAt,
        snapshot,
        archived: false,
        can_complete: source && row.status === 'READY' && blockers.length === 0,
        blockers,
        source_separations: sourceSeparations,
      };
    });
  }

  private workflowBlockers(snapshots: WorkflowSnapshot[]) {
    return snapshots.flatMap(({ side, items }) =>
      items
        .filter(({ status }) => status === 'ACTION_REQUIRED')
        .map(({ kind }) => ({ side, kind })),
    );
  }

  async receivingCompanies(actor: AuthenticatedUser) {
    const company = this.scope(actor, REVIEW);
    return this.dataSource.query<{ id: number; name: string }[]>(
      `SELECT destination.id, destination.name FROM companies source
       JOIN organizations org ON org.id = source.organization_id AND org.status = 'active'
       JOIN companies destination ON destination.organization_id = org.id
       WHERE source.id = $1 AND source.status = 'active' AND destination.status = 'active' AND destination.id <> source.id
       ORDER BY destination.name, destination.id`,
      [company],
    );
  }

  private async handoffCompanies(
    manager: EntityManager,
    sourceId: number,
    receivingId: number,
  ) {
    const companies = await manager.getRepository(Company).find({
      where: { id: In([sourceId, receivingId]), status: 'active' },
      order: { id: 'ASC' },
      lock: { mode: 'pessimistic_read' },
    });
    const source = companies.find((row) => row.id === sourceId);
    const receiving = companies.find((row) => row.id === receivingId);
    if (
      !source?.organization_id ||
      receiving?.organization_id !== source.organization_id
    )
      throw new NotFoundException(
        'Select a receiving company in the same active organization.',
      );
    const [organization] = await manager.query<{ id: number }[]>(
      `SELECT id FROM organizations WHERE id = $1 AND status = 'active' FOR SHARE`,
      [source.organization_id],
    );
    if (!organization)
      throw new NotFoundException(
        'Select a receiving company in the same active organization.',
      );
    return { source, receiving, organizationId: organization.id };
  }

  private async registerReceivingEmployee(
    manager: EntityManager,
    actor: AuthenticatedUser,
    row: Handoff,
  ) {
    const company = this.scope(actor, 'employees:create');
    const source = await manager.getRepository(Employee).findOneByOrFail({
      id: row.source_employee_id,
      company_id: row.source_company_id,
    });
    const memberships = manager.getRepository(CompanyUser);
    const identity = await memberships.findOneBy({
      id: source.company_user_id ?? 0,
      company_id: row.source_company_id,
    });
    const destination =
      identity &&
      (await memberships.findOneBy({
        user_id: identity.user_id,
        company_id: company,
        status: 'active',
      }));
    if (!destination) {
      throw new BadRequestException(
        'Add the employee’s existing user account to the receiving company before registering their profile.',
      );
    }
    const { employeeId } = await this.employees.createForCompanyUser(
      company,
      destination.id,
      {
        first_name: source.first_name,
        middle_name: source.middle_name ?? undefined,
        last_name: source.last_name,
        gender: source.gender,
        hire_date: row.effective_date,
      },
      actor,
      manager,
    );
    return manager
      .getRepository(Employee)
      .findOneByOrFail({ company_id: company, id: employeeId });
  }

  async submit(actor: AuthenticatedUser, dto: SubmitIntercompanyHandoffDto) {
    const company = this.scope(actor, REVIEW);
    const effective = normalizeDateInput(dto.effective_date, 'effective_date');
    const end = dto.end_date
      ? normalizeDateInput(dto.end_date, 'end_date')
      : null;
    const employer = dto.legal_employer_reference.trim().toUpperCase();
    const evidence = dto.evidence_reference.trim();
    const reason = dto.reason.trim();
    if (
      company === dto.receiving_company_id ||
      !employer ||
      !evidence ||
      !reason ||
      effective < payrollBusinessDate() ||
      (end && end < effective) ||
      (dto.mode === 'SECONDMENT' ? !end : !!end)
    ) {
      throw new BadRequestException(
        'Provide different companies, a valid effective date, employer identity, reason and supporting evidence. Only secondments have an end date.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      const { source, organizationId } = await this.handoffCompanies(
        manager,
        company,
        dto.receiving_company_id,
      );
      const issuer = captureIssuer(source, employer);
      const employee = await manager.getRepository(Employee).findOne({
        where: { id: dto.source_employee_id, company_id: company },
        lock: { mode: 'pessimistic_write' },
      });
      if (!employee)
        throw new NotFoundException(
          'Select an active source employee and receiving company.',
        );
      if (employee.employment_status !== EmploymentStatusEnum.ACTIVE)
        throw new ConflictException(
          'Source employment must be active when the transfer is initiated.',
        );
      const [existing] = await manager.query<{ id: number }[]>(
        `SELECT id FROM intercompany_employment_handoffs
         WHERE (source_employee_id = $1 OR receiving_employee_id = $1)
         AND (status NOT IN ('COMPLETED','CANCELLED') OR
           (status = 'COMPLETED' AND mode = 'SECONDMENT'
            AND end_date >= $2::date AND effective_date <= COALESCE($3::date, 'infinity'::date))) LIMIT 1`,
        [employee.id, effective, end],
      );
      if (existing)
        throw new ConflictException(
          'This employee already has a conflicting intercompany handoff.',
        );
      if (dto.evidence_document_id)
        await verifyEvidenceDocument(
          manager,
          dto.evidence_document_id,
          company,
          employee.id,
        );
      const decisions: Decision[] = [
        {
          action: 'SUBMITTED',
          company_id: company,
          user_id: actor.id,
          at: new Date().toISOString(),
          evidence_reference: evidence,
          ...(dto.evidence_document_id && {
            evidence_document_id: dto.evidence_document_id,
          }),
        },
      ];
      const [row] = await manager.query<Handoff[]>(
        `INSERT INTO intercompany_employment_handoffs(source_company_id, receiving_company_id,
        source_employee_id, mode, effective_date, end_date, source_employer_reference, requested_by_user_id, decisions,
        organization_id, reason, source_issuer)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12::jsonb) RETURNING ${fields}`,
        [
          company,
          dto.receiving_company_id,
          employee.id,
          dto.mode,
          effective,
          end,
          employer,
          actor.id,
          JSON.stringify(decisions),
          organizationId,
          reason,
          JSON.stringify(issuer),
        ],
      );
      return this.view(row, company, actor);
    });
  }

  private async verifyIdentity(
    manager: EntityManager,
    row: Handoff,
    receivingId: number,
    reviewed: boolean,
  ) {
    // Serializes incoming and outgoing cases, including cases initiated concurrently from different companies.
    const employees = await manager.getRepository(Employee).find({
      where: [
        { id: row.source_employee_id, company_id: row.source_company_id },
        { id: receivingId, company_id: row.receiving_company_id },
      ],
      order: { id: 'ASC' },
      lock: { mode: 'pessimistic_write' },
    });
    const target = employees.find((employee) => employee.id === receivingId);
    const source = employees.find(
      (employee) => employee.id === row.source_employee_id,
    );
    if (!target || !source)
      throw new ConflictException(
        'Both company employee profiles are required.',
      );
    if (
      row.mode === 'SECONDMENT' &&
      [source, target].some(
        ({ employment_status }) =>
          employment_status !== EmploymentStatusEnum.ACTIVE,
      )
    )
      throw new ConflictException(
        'A secondment requires active employment in the source company and an active receiving profile.',
      );
    const profileIds = employees.map(({ id }) => id);
    const [overlapping] = await manager.query<{ id: number }[]>(
      `SELECT id FROM intercompany_employment_handoffs WHERE id <> $1
       AND (source_employee_id = ANY($2::int[]) OR receiving_employee_id = ANY($2::int[]))
       AND (status NOT IN ('COMPLETED','CANCELLED') OR
         (status = 'COMPLETED' AND mode = 'SECONDMENT' AND end_date >= $3::date
          AND effective_date <= COALESCE($4::date, 'infinity'::date))) LIMIT 1`,
      [row.id, profileIds, row.effective_date, row.end_date],
    );
    if (overlapping)
      throw new ConflictException(
        'An employee profile already has a conflicting handoff.',
      );

    const accounts = await manager.query<{ user_id: number; status: string }[]>(
      `SELECT cu.user_id, cu.status FROM employees e
       JOIN company_users cu ON cu.id = e.company_user_id AND cu.company_id = e.company_id
       WHERE e.id = ANY($1::int[])`,
      [profileIds],
    );
    if (accounts.length === 2 && accounts[0].user_id !== accounts[1].user_id)
      throw new ConflictException(
        'The employee profiles belong to different user accounts.',
      );
    const sharedAccount =
      accounts.length === 2 &&
      accounts.every(({ status }) => status === 'active');
    if (!sharedAccount && !reviewed)
      throw new ConflictException(
        'Verify both profiles against the approved identity evidence.',
      );

    const linked = await manager.query<
      { person_id: string; organization_id: number }[]
    >(
      `SELECT person_id, organization_id FROM organization_person_employments WHERE employee_id = ANY($1::int[])`,
      [profileIds],
    );
    if (
      linked.some(
        ({ organization_id }) => organization_id !== row.organization_id,
      ) ||
      new Set(linked.map(({ person_id }) => person_id)).size > 1
    )
      throw new ConflictException(
        'The profiles are already linked to different verified identities.',
      );
    const method: IdentityMethod = reviewed
      ? 'REVIEWED_EVIDENCE'
      : 'SHARED_ACCOUNT';
    return { target, profileIds, personId: linked[0]?.person_id, method };
  }

  private async persistIdentity(
    manager: EntityManager,
    organizationId: number,
    identity: Awaited<
      ReturnType<IntercompanyEmploymentService['verifyIdentity']>
    >,
  ) {
    const personId =
      identity.personId ??
      (
        await manager.query<{ id: string }[]>(
          'INSERT INTO organization_people(organization_id) VALUES ($1) RETURNING id',
          [organizationId],
        )
      )[0].id;
    await manager.query(
      `INSERT INTO organization_person_employments (organization_id, person_id, company_id, employee_id)
       SELECT $1, $2, company_id, id FROM employees WHERE id = ANY($3::int[])
       ON CONFLICT (employee_id) DO NOTHING`,
      [organizationId, personId, identity.profileIds],
    );
    return personId;
  }

  private async verifySeparation(manager: EntityManager, row: Handoff) {
    const [exit] = await manager.query<{ id: number }[]>(
      `SELECT id FROM offboarding_requests WHERE id = $1 AND company_id = $2
      AND employee_id = $3 AND status = 'completed' AND deleted_at IS NULL AND last_working_date < $4::date`,
      [
        row.source_offboarding_id,
        row.source_company_id,
        row.source_employee_id,
        row.effective_date,
      ],
    );
    if (!exit)
      throw new ConflictException(
        'Link the completed source separation with a last working day before the receiving effective date.',
      );
  }

  async decide(
    actor: AuthenticatedUser,
    id: number,
    dto: DecideIntercompanyHandoffDto,
  ) {
    const company = this.scope(
      actor,
      ['CONFIRM_FINANCE', 'COMPLETE'].includes(dto.action) ? FINANCE : REVIEW,
    );
    const evidence = dto.evidence_reference.trim();
    if (!evidence) throw new BadRequestException('Enter supporting evidence.');
    const requestHash = sha256Json({ ...dto, evidence_reference: evidence });
    return this.dataSource.transaction(async (manager) => {
      const [row] = await manager.query<Handoff[]>(
        `SELECT ${fields} FROM intercompany_employment_handoffs
        WHERE id = $1 AND $2 IN (source_company_id, receiving_company_id) FOR UPDATE`,
        [id, company],
      );
      if (!row) throw new NotFoundException('Intercompany handoff not found.');
      const source = company === row.source_company_id;
      let financeDisposition: FinanceDisposition | undefined;
      let workflowSnapshots: WorkflowSnapshot[] | undefined;
      const replay = row.decisions.find(
        (item) =>
          item.action === dto.action &&
          item.company_id === company &&
          item.user_id === actor.id &&
          item.evidence_reference === evidence,
      );
      if (replay) {
        if (replay.request_hash && replay.request_hash !== requestHash)
          throw new ConflictException(
            'This decision was already recorded with different details.',
          );
        return this.view(row, company, actor);
      }
      if (CLOSED.includes(row.status))
        throw new ConflictException('The handoff is closed.');
      if (
        (dto.action === 'CANCEL' && source) ||
        (dto.action === 'DECLINE_RECEIVING' &&
          !source &&
          row.status !== 'SUBMITTED')
      ) {
        row.status = 'CANCELLED';
      } else if (!row.organization_id) {
        throw new ConflictException(
          'Cancel this legacy case and submit a verified handoff.',
        );
      } else {
        const companies = await this.handoffCompanies(
          manager,
          row.source_company_id,
          row.receiving_company_id,
        );
        // Snapshots remain as approved, while changed registration numbers require a fresh case.
        captureIssuer(companies.source, row.source_employer_reference);
        if (row.receiving_employer_reference)
          captureIssuer(companies.receiving, row.receiving_employer_reference);
        if (
          dto.action === 'APPROVE_SOURCE' &&
          source &&
          row.status === 'SUBMITTED'
        ) {
          if (actor.id === row.requested_by_user_id)
            throw new ForbiddenException(
              'A different reviewer must approve the request.',
            );
          row.status = 'SOURCE_APPROVED';
        } else if (
          dto.action === 'ACCEPT_RECEIVING' &&
          !source &&
          row.status === 'SOURCE_APPROVED'
        ) {
          if (
            actor.id === row.requested_by_user_id ||
            row.decisions.some(
              (item) =>
                item.action === 'APPROVE_SOURCE' && actor.id === item.user_id,
            )
          ) {
            throw new ForbiddenException(
              'The receiving reviewer must act independently.',
            );
          }
          const employer = dto.legal_employer_reference?.trim().toUpperCase();
          if (
            !employer ||
            Boolean(dto.register_receiving_employee) ===
              Boolean(dto.receiving_employee_id) ||
            (row.mode !== 'SAME_EMPLOYER' && dto.register_receiving_employee)
          ) {
            throw new BadRequestException(
              'Choose a receiving employee and enter the employer reference. Profile registration on a handoff is available for same-employer transfers.',
            );
          }
          const issuer = captureIssuer(companies.receiving, employer);
          const requiresNewEmployment = [
            'EMPLOYER_CHANGE',
            'SEPARATION_AND_REHIRE',
          ].includes(row.mode);
          if (
            (row.mode === 'SAME_EMPLOYER' &&
              employer !== row.source_employer_reference) ||
            (requiresNewEmployment &&
              employer === row.source_employer_reference)
          )
            throw new ConflictException(
              'The legal employers do not match the approved transfer mode.',
            );
          const receivingId = dto.register_receiving_employee
            ? (await this.registerReceivingEmployee(manager, actor, row)).id
            : dto.receiving_employee_id!;
          const identity = await this.verifyIdentity(
            manager,
            row,
            receivingId,
            dto.verified_same_person === true,
          );
          const target = identity.target;
          if (
            ![
              EmploymentStatusEnum.ACTIVE,
              EmploymentStatusEnum.ONBOARDING,
            ].includes(target.employment_status) ||
            !target.hire_date ||
            target.hire_date > row.effective_date ||
            (requiresNewEmployment &&
              target.hire_date !== row.effective_date) ||
            (requiresNewEmployment && !dto.receiving_contract_id)
          ) {
            throw new BadRequestException(
              'Verify the receiving employment start date and provide a signed receiving contract for a change of employer.',
            );
          }
          row.receiving_placement = await capturePlacement(manager, target);
          row.receiving_contract = dto.receiving_contract_id
            ? await captureContract(
                manager,
                target,
                dto.receiving_contract_id,
                row.effective_date,
                employer,
                requiresNewEmployment,
              )
            : null;
          row.receiving_employee_id = target.id;
          row.receiving_employer_reference = employer;
          row.receiving_issuer = issuer;
          row.identity_method = identity.method;
          row.status = 'RECEIVING_APPROVED';
        } else if (
          dto.action === 'CONFIRM_FINANCE' &&
          row.status === 'RECEIVING_APPROVED'
        ) {
          if (
            row.decisions.some(
              (item) =>
                item.user_id === actor.id &&
                ['SUBMITTED', 'APPROVE_SOURCE', 'ACCEPT_RECEIVING'].includes(
                  item.action,
                ),
            )
          )
            throw new ForbiddenException(
              'A separate Finance reviewer must reconcile the handoff.',
            );
          if (
            source
              ? row.confirmed_source_finance_at
              : row.confirmed_receiving_finance_at
          )
            throw new ConflictException(
              'This company has already reconciled the handoff.',
            );
          const leave = dto.leave_disposition?.trim();
          const loanAdvance = dto.loan_advance_disposition?.trim();
          const wageHold = dto.wage_hold_disposition?.trim();
          const payroll = dto.payroll_disposition?.trim();
          if (!leave || !loanAdvance || !wageHold || !payroll)
            throw new BadRequestException(
              'Record the company’s disposition for leave, loans and advances, wage holds, and payroll.',
            );
          if (source) {
            row.confirmed_source_finance_at = new Date();
            row.source_offboarding_id = dto.source_offboarding_id ?? null;
            if (row.source_offboarding_id || changesLegalEmployer(row.mode))
              await this.verifySeparation(manager, row);
          } else row.confirmed_receiving_finance_at = new Date();
          const snapshot = await readWorkflowSnapshot(
            manager,
            row,
            source ? 'SOURCE' : 'RECEIVING',
          );
          workflowSnapshots = [snapshot];
          financeDisposition = {
            leave,
            loan_advance: loanAdvance,
            wage_hold: wageHold,
            final_settlement:
              dto.final_settlement_disposition?.trim() ||
              snapshot.items.find(({ kind }) => kind === 'final_settlement')
                ?.detail,
            payroll,
          };
          if (
            row.confirmed_source_finance_at &&
            row.confirmed_receiving_finance_at
          )
            row.status = 'READY';
        } else if (
          dto.action === 'COMPLETE' &&
          source &&
          row.status === 'READY'
        ) {
          const businessDate = payrollBusinessDate();
          if (row.effective_date > businessDate)
            throw new ConflictException(
              'The effective date has not been reached.',
            );
          if (row.end_date && row.end_date < businessDate)
            throw new ConflictException(
              'The secondment window has already ended.',
            );
          for (const id of [
            row.source_company_id,
            row.receiving_company_id,
          ].sort((a, b) => a - b))
            await lockPayrollLifecycle(manager, id);
          const identity = await this.verifyIdentity(
            manager,
            row,
            row.receiving_employee_id!,
            row.identity_method === 'REVIEWED_EVIDENCE',
          );
          if (
            ![
              EmploymentStatusEnum.ACTIVE,
              EmploymentStatusEnum.ONBOARDING,
            ].includes(identity.target.employment_status) ||
            !isDeepStrictEqual(
              row.receiving_placement,
              await capturePlacement(manager, identity.target),
            )
          )
            throw new ConflictException(
              'The approved receiving placement changed. Submit a new handoff.',
            );
          if (
            row.receiving_contract &&
            !isDeepStrictEqual(
              row.receiving_contract,
              await captureContract(
                manager,
                identity.target,
                row.receiving_contract.id,
                row.effective_date,
                row.receiving_employer_reference!,
                ['EMPLOYER_CHANGE', 'SEPARATION_AND_REHIRE'].includes(row.mode),
              ),
            )
          )
            throw new ConflictException(
              'The approved receiving contract changed. Submit a new handoff.',
            );
          workflowSnapshots = [
            await readWorkflowSnapshot(manager, row, 'SOURCE'),
            await readWorkflowSnapshot(manager, row, 'RECEIVING'),
          ];
          const pending = this.workflowBlockers(workflowSnapshots);
          if (pending.length) {
            const labels = {
              leave: 'leave',
              loan_advance: 'loans and advances',
              wage_hold: 'wage holds',
              final_settlement: 'final settlement',
              payroll: 'payroll enrollment',
            };
            throw new ConflictException(
              `Resolve the company workflows before completing this handoff: ${pending.map(({ side, kind }) => `${side.toLowerCase()} ${labels[kind]}`).join(', ')}.`,
            );
          }
          row.person_id = await this.persistIdentity(
            manager,
            row.organization_id,
            identity,
          );
          row.status = 'COMPLETED';
          row.completed_at = new Date();
          for (const [companyId, employeeId] of [
            [row.source_company_id, row.source_employee_id],
            [row.receiving_company_id, row.receiving_employee_id!],
          ]) {
            const employee = await manager
              .getRepository(Employee)
              .findOneByOrFail({ company_id: companyId, id: employeeId });
            await this.history.record(
              {
                companyId,
                employeeId,
                eventType: EmploymentEventTypeEnum.MOVEMENT_APPLIED,
                title: 'Intercompany employment handoff',
                effectiveDate: row.effective_date,
                sourceModule: 'employee_movements',
                sourceEntityType: 'INTERCOMPANY_HANDOFF',
                sourceEntityId: row.id,
                dedupeKey: `intercompany-handoff:${row.id}`,
                actorCompanyUserId:
                  companyId === company ? actor.companyMembershipId : undefined,
                newValues: {
                  employee_no: employee.employee_no,
                  mode: row.mode,
                  effective_date: row.effective_date,
                  end_date: row.end_date,
                  ...(companyId === row.receiving_company_id && {
                    placement: row.receiving_placement,
                  }),
                },
              },
              manager,
            );
          }
        } else
          throw new ConflictException(
            'The requested decision is unavailable for this company and status.',
          );
      }
      if (dto.evidence_document_id)
        await verifyEvidenceDocument(
          manager,
          dto.evidence_document_id,
          company,
          source ? row.source_employee_id : row.receiving_employee_id,
        );
      row.decisions.push({
        action: dto.action,
        company_id: company,
        user_id: actor.id,
        at: new Date().toISOString(),
        evidence_reference: evidence,
        request_hash: requestHash,
        ...(dto.evidence_document_id && {
          evidence_document_id: dto.evidence_document_id,
        }),
        ...(financeDisposition && { finance_disposition: financeDisposition }),
        ...(workflowSnapshots && { workflow_snapshots: workflowSnapshots }),
      });
      await manager.query(
        `UPDATE intercompany_employment_handoffs SET status=$2, receiving_employee_id=$3, receiving_employer_reference=$4,
        confirmed_source_finance_at=$5, confirmed_receiving_finance_at=$6, source_offboarding_id=$7, decisions=$8::jsonb, completed_at=$9,
        receiving_issuer=$10::jsonb, receiving_placement=$11::jsonb, receiving_contract=$12::jsonb, identity_method=$13, person_id=$14 WHERE id=$1`,
        [
          id,
          row.status,
          row.receiving_employee_id,
          row.receiving_employer_reference,
          row.confirmed_source_finance_at,
          row.confirmed_receiving_finance_at,
          row.source_offboarding_id,
          JSON.stringify(row.decisions),
          row.completed_at,
          row.receiving_issuer && JSON.stringify(row.receiving_issuer),
          row.receiving_placement && JSON.stringify(row.receiving_placement),
          row.receiving_contract && JSON.stringify(row.receiving_contract),
          row.identity_method,
          row.person_id,
        ],
      );
      return this.view(row, company, actor);
    });
  }
}
