import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { validateOrReject, type ValidationError } from 'class-validator';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import {
  encryptField,
  decryptField,
  isEncryptedField,
  isFieldEncryptionEnabled,
} from '../../../common/crypto/field-encryption';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../../common/utils/permission.util';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';
import { Company } from '../../companies/entities/company.entity';
import { HrAccessService } from '../shared/hr-access.service';
import { requiresDifferentProfileReviewer } from '../shared/hr.utils';
import { SelfServiceRequestTransitionedEvent } from '../notifications/events/self-service.events';
import { EmployeeRelativeInputDto } from './dtos/employee-relative-input.dto';
import {
  FamilyContactDto,
  FamilyContactExceptionDto,
  FamilyContactPolicyDto,
} from './dtos/family-contact.dto';
import { EmployeeDocument } from './entities/employee-document.entity';
import { EmployeeProfileRecordChange } from './entities/employee-profile-record-change.entity';
import { EmployeeRelative } from './entities/employee-relative.entity';
import { Employee } from './entities/employee.entity';
import { EmploymentStatusEnum } from './enums/employment-status.enum';
import { FAMILY_CONTACT_PERMISSIONS as permission } from './family-contact-permissions';
import {
  contactDesignations,
  contactFieldIssues,
  FAMILY_DOCUMENT_TYPE,
  familyContactRequirements,
  FamilyContactPolicy,
  isActiveFamilyContact,
  LEGACY_ARCHIVED_RELATIVE,
  resolveFamilyContactPolicy,
  sameFamilyContact,
  validateFamilyContactPolicy,
} from './family-contact-rules';

const JOURNAL_CONTEXT = 'employee_profile_record_changes.data';
const NATIONAL_ID_CONTEXT = 'employee_relatives.national_id';
const EXCEPTION_GRANTED = 'Contact requirements exception granted';
const EDITABLE_STATUSES = [
  EmploymentStatusEnum.ONBOARDING,
  EmploymentStatusEnum.ACTIVE,
  EmploymentStatusEnum.SUSPENDED,
];
const PERSONAL_FIELDS = [
  'full_name',
  'relationship',
  'phone',
  'alternative_phone',
  'email',
  'address',
  'occupation',
  'gender',
  'date_of_birth',
  'supporting_document_id',
  'notes',
] as const;

type ContactAction = 'CREATE' | 'UPDATE' | 'DELETE' | 'RESTORE';
type ContactMutation = {
  action: ContactAction;
  id?: number;
  data?: FamilyContactDto;
  reason?: string;
};
type ContactPlan = {
  before: EmployeeRelative | null;
  after: EmployeeRelative;
  demoted: EmployeeRelative | undefined;
  reordered: EmployeeRelative | undefined;
};
type ContactException = {
  reason: string;
  expires_at: string;
  granted_by: number;
};

@Injectable()
export class FamilyContactsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
    private readonly events: EventEmitter2,
  ) {}

  can(actor: AuthenticatedUser, key: string) {
    return hasPermission(actor.permissions, key);
  }

  private require(actor: AuthenticatedUser, key: string) {
    if (!this.can(actor, key))
      throw new ForbiddenException(
        'You do not have permission for this family contact action.',
      );
  }

  private async assertEmployeePermission(
    actor: AuthenticatedUser,
    employee: Employee,
    key: string,
  ) {
    this.require(actor, key);
    await this.access.assertCanAccessEmployee(
      narrowActorToPermissions(actor, [key]),
      employee,
    );
  }

  async canAccess(actor: AuthenticatedUser, employee: Employee, key: string) {
    try {
      await this.assertEmployeePermission(actor, employee, key);
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  async findEmployee(
    actor: AuthenticatedUser,
    id?: number,
    manager = this.dataSource.manager,
    lock = false,
  ) {
    this.access.assertCompanyScopedActor(actor);
    const employee = await manager.findOne(Employee, {
      where: {
        company_id: actor.companyId!,
        ...(id === undefined
          ? { company_user_id: actor.companyMembershipId }
          : { id }),
      },
      ...(lock ? { lock: { mode: 'pessimistic_write' } } : {}),
    });
    if (!employee) throw new NotFoundException('Employee not found');
    if (id !== undefined)
      await this.access.assertCanAccessEmployee(actor, employee);
    return employee;
  }

  async policy(companyId: number, manager = this.dataSource.manager) {
    const company = await manager.findOneBy(Company, { id: companyId });
    if (!company) throw new NotFoundException('Company not found');
    return resolveFamilyContactPolicy(company.metadata);
  }

  async updatePolicy(actor: AuthenticatedUser, input: FamilyContactPolicyDto) {
    this.require(actor, permission.policy);
    this.access.assertCompanyScopedActor(actor);
    if (
      !this.access.hasCompanyScope(
        narrowActorToPermissions(actor, [permission.policy]),
      )
    ) {
      throw new ForbiddenException(
        'Company-wide scope is required to change contact policy.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      const company = await manager.findOne(Company, {
        where: { id: actor.companyId! },
        lock: { mode: 'pessimistic_write' },
      });
      if (!company) throw new NotFoundException('Company not found');
      const policy = resolveFamilyContactPolicy({
        family_contacts: {
          ...resolveFamilyContactPolicy(company.metadata),
          ...Object.fromEntries(
            Object.entries(input).filter(
              ([, value]) => value !== null && value !== undefined,
            ),
          ),
        },
      });
      validateFamilyContactPolicy(policy);
      await manager.update(
        Company,
        { id: company.id },
        { metadata: { ...company.metadata, family_contacts: policy } },
      );
      return policy;
    });
  }

  private async activeException(
    employee: Employee,
    manager = this.dataSource.manager,
  ) {
    const change = await manager.findOne(EmployeeProfileRecordChange, {
      where: {
        company_id: employee.company_id,
        employee_id: employee.id,
        record_type: 'relative',
        record_id: IsNull(),
        action: 'UPDATE',
        status: 'APPLIED',
        reason: EXCEPTION_GRANTED,
      },
      order: { id: 'DESC' },
    });
    const exception = this.open<ContactException>(change?.payload ?? null);
    return exception && Date.parse(exception.expires_at) > Date.now()
      ? exception
      : null;
  }

  async grantException(
    actor: AuthenticatedUser,
    employeeId: number,
    input: FamilyContactExceptionDto,
  ) {
    this.require(actor, permission.exception);
    const expiresAt = new Date(input.expires_at);
    if (
      !input.reason?.trim() ||
      !Number.isFinite(expiresAt.getTime()) ||
      expiresAt <= new Date()
    ) {
      throw new BadRequestException(
        'Enter an exception reason and a future expiry.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      const employee = await this.findEmployee(
        actor,
        employeeId,
        manager,
        true,
      );
      await this.assertEmployeePermission(
        actor,
        employee,
        permission.exception,
      );
      const exception = {
        reason: input.reason.trim(),
        expires_at: expiresAt.toISOString(),
        granted_by: actor.id,
      };
      const previous = await this.activeException(employee, manager);
      await this.recordChange(manager, employee, actor, {
        action: 'UPDATE',
        record_id: null,
        reason: EXCEPTION_GRANTED,
        payload: this.seal(exception),
        before_data: this.seal(previous),
      });
      return exception;
    });
  }

  async list(actor: AuthenticatedUser, employeeId?: number) {
    const self = employeeId === undefined;
    if (!self) this.require(actor, permission.read);
    const employee = await this.findEmployee(actor, employeeId);
    if (!self)
      await this.assertEmployeePermission(actor, employee, permission.read);
    const [policy, rows, changes, exception] = await Promise.all([
      this.policy(employee.company_id),
      this.rows(this.dataSource.manager, employee.id),
      self ? this.historyRows(employee, true) : Promise.resolve([]),
      this.activeException(employee),
    ]);
    const editable =
      policy.allow_self_service &&
      EDITABLE_STATUSES.includes(employee.employment_status);
    const available = async (key: string) =>
      self ? editable : this.canAccess(actor, employee, key);
    return {
      contacts: rows.map((row) => this.present(row, policy)),
      policy,
      requirements: familyContactRequirements(rows, policy),
      exception,
      changes: changes.map((change) => this.presentChange(change)),
      capabilities: {
        create: await available(permission.create),
        update: await available(permission.update),
        remove: await available(permission.remove),
        next_of_kin: await available(permission.kin),
        emergency_contact: await available(permission.emergency),
        history:
          self || (await this.canAccess(actor, employee, permission.history)),
        grant_exception:
          !self &&
          (await this.canAccess(actor, employee, permission.exception)),
        manage_policy:
          !self &&
          this.can(actor, permission.policy) &&
          this.access.hasCompanyScope(
            narrowActorToPermissions(actor, [permission.policy]),
          ),
      },
    };
  }

  async history(
    actor: AuthenticatedUser,
    employeeId: number,
    recordId?: number,
  ) {
    this.require(actor, permission.read);
    this.require(actor, permission.history);
    const employee = await this.findEmployee(actor, employeeId);
    await this.assertEmployeePermission(actor, employee, permission.read);
    await this.assertEmployeePermission(actor, employee, permission.history);
    return (await this.historyRows(employee, false, recordId)).map((row) =>
      this.presentChange(row, true),
    );
  }

  private historyRows(employee: Employee, own: boolean, recordId?: number) {
    return this.dataSource.manager.find(EmployeeProfileRecordChange, {
      where: {
        company_id: employee.company_id,
        employee_id: employee.id,
        record_type: 'relative',
        ...(own
          ? {
              status: In([
                'PENDING_HR',
                'APPLIED',
                'REJECTED',
                'CANCELLED',
              ] as const),
            }
          : {}),
        ...(recordId === undefined ? {} : { record_id: recordId }),
      },
      order: { created_at: 'DESC', id: 'DESC' },
      take: 200,
    });
  }

  async summary(
    companyId: number,
    employeeId: number,
    manager = this.dataSource.manager,
  ) {
    const employee = await manager.findOneByOrFail(Employee, {
      id: employeeId,
      company_id: companyId,
    });
    const policy = await this.policy(companyId, manager);
    return {
      ...familyContactRequirements(
        await this.rows(manager, employee.id),
        policy,
      ),
      include_in_profile_completion: policy.include_in_profile_completion,
      exception: Boolean(await this.activeException(employee, manager)),
    };
  }

  async parse(input: object) {
    const dto = plainToInstance(FamilyContactDto, input);
    try {
      await validateOrReject(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
        validationError: { target: false, value: false },
      });
    } catch (errors) {
      if (!Array.isArray(errors)) throw errors;
      throw new BadRequestException(
        errors.flatMap((error: ValidationError) =>
          Object.values(error.constraints ?? {}),
        ),
      );
    }
    return dto;
  }

  async mutate(
    actor: AuthenticatedUser,
    employeeId: number | undefined,
    request: ContactMutation,
  ) {
    const self = employeeId === undefined;
    const parsed = request.data && (await this.parse(request.data));
    const mutation = { ...request, data: parsed };
    const result = await this.dataSource.transaction(async (manager) => {
      const employee = await this.findEmployee(
        actor,
        employeeId,
        manager,
        true,
      );
      const policy = await this.policy(employee.company_id, manager);
      if (self) this.assertSelfEditable(employee, policy);
      else
        await this.assertEmployeePermission(actor, employee, permission.read);
      const rows = await this.rows(manager, employee.id);
      const plan = await this.plan(manager, employee, rows, policy, mutation);
      if (!self)
        await this.authorizePlan(actor, employee, mutation.action, plan);
      if (self && policy.require_hr_approval) {
        const change = await this.queueApproval(
          manager,
          employee,
          actor,
          rows,
          policy,
          mutation,
          plan,
        );
        return {
          status: 'PENDING_HR' as const,
          change: this.presentChange(change),
          contact: null,
        };
      }
      const saved = await this.apply(
        manager,
        employee,
        actor,
        policy,
        mutation,
        plan,
      );
      return {
        status: 'APPLIED' as const,
        contact: this.present(saved, policy),
        change: null,
      };
    });
    if (result.change)
      this.emitTransition(
        actor,
        result.change,
        'submitted',
        'pending_hr_approval',
      );
    return result;
  }

  private async queueApproval(
    manager: EntityManager,
    employee: Employee,
    actor: AuthenticatedUser,
    rows: EmployeeRelative[],
    policy: FamilyContactPolicy,
    mutation: ContactMutation,
    plan: ContactPlan,
  ) {
    const pending = await manager.find(EmployeeProfileRecordChange, {
      where: {
        company_id: employee.company_id,
        employee_id: employee.id,
        record_type: 'relative',
        status: 'PENDING_HR',
      },
    });
    if (
      pending.some((change) =>
        mutation.id
          ? change.record_id === mutation.id
          : change.action === 'CREATE' &&
            sameFamilyContact(
              this.buildRow(
                employee.id,
                null,
                this.open(change.payload) ?? {},
                rows,
                policy,
              ),
              plan.after,
            ),
      )
    ) {
      throw new ConflictException(
        'A change for this contact is already waiting for HR approval.',
      );
    }
    const data = {
      ...mutation.data,
      revision: plan.before ? String(plan.before.record_version) : undefined,
    };
    return this.recordChange(manager, employee, actor, {
      action: mutation.action === 'RESTORE' ? 'UPDATE' : mutation.action,
      record_id: mutation.id ?? null,
      status: 'PENDING_HR',
      reason: mutation.reason,
      payload: this.seal(data),
      before_data: this.seal(plan.before ? this.snapshot(plan.before) : null),
    });
  }

  /** Import and legacy aggregate payloads can add or update rows without replacing stable IDs. */
  async upsertLegacyCollection(
    actor: AuthenticatedUser,
    companyId: number,
    employeeId: number,
    input: EmployeeRelativeInputDto[],
    manager?: EntityManager,
  ) {
    const run = async (transaction: EntityManager) => {
      const employee = await this.findEmployee(
        actor,
        employeeId,
        transaction,
        true,
      );
      if (employee.company_id !== companyId)
        throw new ForbiddenException('Company context does not match.');
      const policy = await this.policy(companyId, transaction);
      const self =
        actor.companyMembershipId === employee.company_user_id &&
        !this.can(actor, permission.create);
      if (self && input.length) this.assertSelfEditable(employee, policy);
      for (const values of input) {
        const rows = await this.rows(transaction, employee.id);
        const normalized = await this.parse(values);
        const proposed = this.buildRow(
          employee.id,
          null,
          normalized,
          rows,
          policy,
        );
        const matches = rows.filter((row) => sameFamilyContact(row, proposed));
        if (matches.length > 1)
          throw new ConflictException(
            'Review matching family contacts before updating this employee.',
          );
        const existing = matches[0];
        const mutation: ContactMutation = existing
          ? { action: 'UPDATE', id: existing.id, data: normalized }
          : { action: 'CREATE', data: normalized };
        const plan = await this.plan(
          transaction,
          employee,
          rows,
          policy,
          mutation,
        );
        if (!self)
          await this.authorizePlan(actor, employee, mutation.action, plan);
        if (self && policy.require_hr_approval) {
          await this.queueApproval(
            transaction,
            employee,
            actor,
            rows,
            policy,
            mutation,
            plan,
          );
        } else {
          await this.apply(
            transaction,
            employee,
            actor,
            policy,
            mutation,
            plan,
          );
        }
      }
    };
    return manager ? run(manager) : this.dataSource.transaction(run);
  }

  async applyLegacyEmergency(
    manager: EntityManager,
    actor: AuthenticatedUser,
    employeeId: number,
    row: EmployeeRelative,
  ) {
    const employee = await this.findEmployee(actor, employeeId, manager, true);
    // The existing approval controller already authorizes this legacy request type.
    const policy = await this.policy(employee.company_id, manager);
    const rows = await this.rows(manager, employee.id);
    const existing = row.id
      ? rows.find((contact) => contact.id === row.id)
      : undefined;
    if (row.id && !existing)
      throw new ConflictException(
        'The emergency contact changed. Return the request for correction.',
      );
    const data = await this.parse({
      full_name: row.full_name,
      relationship: row.relationship,
      phone: row.phone,
      email: row.email,
      address: row.address,
      occupation: row.occupation,
      is_emergency_contact: true,
      is_primary: row.is_primary,
    });
    const mutation: ContactMutation = {
      action: existing ? 'UPDATE' : 'CREATE',
      id: existing?.id,
      data,
    };
    const plan = await this.plan(manager, employee, rows, policy, mutation);
    await this.authorizePlan(actor, employee, mutation.action, plan);
    return this.apply(manager, employee, actor, policy, mutation, plan);
  }

  async applyLegacyEmergencyFields(
    manager: EntityManager,
    actor: AuthenticatedUser,
    employeeId: number,
    changes: Record<string, unknown>,
  ) {
    const { emergency_contact_name, emergency_contact_phone } = changes;
    if (
      emergency_contact_name === undefined &&
      emergency_contact_phone === undefined
    )
      return;
    const employee = await this.findEmployee(actor, employeeId, manager, true);
    const existing = (await this.rows(manager, employee.id)).find(
      (contact) => contact.is_emergency_contact,
    );
    const row = Object.assign(
      new EmployeeRelative(),
      { relationship: 'Emergency contact', is_primary: true },
      existing,
    );
    if (emergency_contact_name !== undefined)
      row.full_name =
        typeof emergency_contact_name === 'string'
          ? emergency_contact_name
          : '';
    if (emergency_contact_phone !== undefined)
      row.phone =
        typeof emergency_contact_phone === 'string'
          ? emergency_contact_phone
          : null;
    await this.applyLegacyEmergency(manager, actor, employee.id, row);
  }

  async review(
    actor: AuthenticatedUser,
    changeId: number,
    approve: boolean,
    comment?: string,
  ) {
    this.require(actor, 'self_service_requests:final_approve');
    this.require(actor, permission.read);
    const result = await this.dataSource.transaction(async (manager) => {
      const candidate = await manager.findOneBy(EmployeeProfileRecordChange, {
        id: changeId,
        company_id: actor.companyId!,
        record_type: 'relative',
      });
      if (!candidate) throw new NotFoundException('Request not found');
      const employee = await this.findEmployee(
        actor,
        candidate.employee_id,
        manager,
        true,
      );
      await this.assertEmployeePermission(actor, employee, permission.read);
      await this.assertEmployeePermission(
        actor,
        employee,
        'self_service_requests:final_approve',
      );
      const change = await manager.findOneOrFail(EmployeeProfileRecordChange, {
        where: {
          id: changeId,
          company_id: employee.company_id,
          employee_id: employee.id,
          record_type: 'relative',
        },
        lock: { mode: 'pessimistic_write' },
      });
      if (change.status !== 'PENDING_HR')
        throw new ConflictException('This request is no longer pending');
      if (requiresDifferentProfileReviewer(actor, change.requested_by_user_id))
        throw new ForbiddenException('You cannot review your own request');
      if (!approve && !comment?.trim())
        throw new BadRequestException('A rejection reason is required');
      if (approve) {
        const policy = await this.policy(employee.company_id, manager);
        const rows = await this.rows(manager, employee.id);
        const mutation = await this.approvedMutation(manager, change, rows);
        const plan = await this.plan(manager, employee, rows, policy, mutation);
        await this.authorizePlan(actor, employee, mutation.action, plan);
        const saved = await this.apply(
          manager,
          employee,
          actor,
          policy,
          mutation,
          plan,
          false,
        );
        change.record_id = saved.id;
        change.after_data = this.seal(this.snapshot(saved));
        change.status = 'APPLIED';
        change.applied_at = new Date();
      } else {
        change.status = 'REJECTED';
      }
      change.reviewed_by_user_id = actor.id;
      change.reviewed_at = new Date();
      change.review_comment = comment?.trim() || null;
      await manager.save(change);
      return this.presentChange(change, true);
    });
    this.emitTransition(
      actor,
      result,
      approve ? 'approved' : 'rejected',
      approve ? 'approved' : 'rejected',
    );
    return result;
  }

  async cancel(actor: AuthenticatedUser, changeId: number) {
    return this.dataSource.transaction(async (manager) => {
      const employee = await this.findEmployee(actor, undefined, manager, true);
      const change = await manager.findOneBy(EmployeeProfileRecordChange, {
        id: changeId,
        company_id: employee.company_id,
        employee_id: employee.id,
        record_type: 'relative',
      });
      if (!change) throw new NotFoundException('Change not found');
      if (change.status !== 'PENDING_HR')
        throw new ConflictException('Only pending requests can be cancelled');
      change.status = 'CANCELLED';
      return this.presentChange(await manager.save(change));
    });
  }

  private async approvedMutation(
    manager: EntityManager,
    change: EmployeeProfileRecordChange,
    rows: EmployeeRelative[],
  ): Promise<ContactMutation> {
    const data = this.open<FamilyContactDto>(change.payload) ?? {};
    const id = change.record_id ?? undefined;
    if (change.action === 'ROLLBACK') {
      const target = await manager.findOneBy(EmployeeProfileRecordChange, {
        id: change.rollback_of_change_id!,
        company_id: change.company_id,
        employee_id: change.employee_id,
        record_type: 'relative',
      });
      if (
        !target?.record_id ||
        target.rolled_back_by_change_id ||
        target.status !== 'APPLIED'
      )
        throw new ConflictException(
          'The original contact change is no longer reversible.',
        );
      const current = await manager.findOneByOrFail(EmployeeRelative, {
        id: target.record_id,
        employee_id: change.employee_id,
      });
      this.assertSnapshot(current, this.open(target.after_data));
      const before = this.open<Partial<EmployeeRelative>>(target.before_data);
      const restoring = target.action === 'DELETE';
      const restored = before ? this.restoreInput(before, current) : undefined;
      await manager.update(
        EmployeeProfileRecordChange,
        { id: target.id },
        { rolled_back_by_change_id: change.id },
      );
      return {
        action:
          target.action === 'CREATE'
            ? 'DELETE'
            : restoring
              ? 'RESTORE'
              : 'UPDATE',
        id: target.record_id,
        data: restored,
      };
    }
    if (id !== undefined)
      this.assertSnapshot(
        rows.find((row) => row.id === id),
        this.open(change.before_data),
      );
    return { action: change.action, id, data };
  }

  private assertSnapshot(
    row: EmployeeRelative | undefined,
    before: Record<string, unknown> | null,
  ) {
    if (
      !row ||
      (before &&
        Object.entries(before).some(([key, value]) => {
          const current = this.snapshot(row)[key];
          return current !== value;
        }))
    )
      throw new ConflictException(
        'The contact changed after this request was submitted. Ask the employee to resubmit.',
      );
  }

  private restoreInput(
    before: Partial<EmployeeRelative>,
    current: EmployeeRelative,
  ): FamilyContactDto {
    const values: FamilyContactDto = Object.fromEntries(
      PERSONAL_FIELDS.filter((key) => key in before).map((key) => [
        key,
        before[key],
      ]),
    );
    const row = { ...current, ...before };
    return {
      ...values,
      designations: contactDesignations(row),
      is_primary_next_of_kin: row.is_primary_next_of_kin,
      emergency_priority: row.emergency_priority,
      is_primary: row.is_primary,
      ...(before.national_id_ciphertext === undefined ||
      before.national_id_ciphertext === current.national_id_ciphertext
        ? {}
        : {
            national_id: before.national_id_ciphertext
              ? decryptField(before.national_id_ciphertext, NATIONAL_ID_CONTEXT)
              : null,
          }),
    };
  }

  private assertSelfEditable(employee: Employee, policy: FamilyContactPolicy) {
    if (
      !policy.allow_self_service ||
      !EDITABLE_STATUSES.includes(employee.employment_status)
    )
      throw new ForbiddenException(
        'Self-service family contact updates are unavailable.',
      );
  }

  private rows(manager: EntityManager, employeeId: number) {
    return manager
      .find(EmployeeRelative, {
        where: { employee_id: employeeId, archived_at: IsNull() },
        order: {
          emergency_priority: { direction: 'ASC', nulls: 'LAST' },
          id: 'ASC',
        },
      })
      .then((rows) => rows.filter(isActiveFamilyContact));
  }

  private snapshot(row: EmployeeRelative): Record<string, unknown> {
    return {
      ...Object.fromEntries(PERSONAL_FIELDS.map((key) => [key, row[key]])),
      is_relative: row.is_relative,
      is_next_of_kin: row.is_next_of_kin,
      is_primary_next_of_kin: row.is_primary_next_of_kin,
      is_emergency_contact: row.is_emergency_contact,
      is_primary: row.is_primary,
      emergency_priority: row.emergency_priority,
      review_required: row.review_required,
      record_version: row.record_version,
      archived_at: row.archived_at?.toISOString() ?? null,
      national_id_ciphertext: row.national_id_ciphertext,
    };
  }

  private buildRow(
    employeeId: number,
    before: EmployeeRelative | null,
    dto: FamilyContactDto,
    rows: EmployeeRelative[],
    policy: FamilyContactPolicy,
  ) {
    const row: EmployeeRelative = Object.assign(
      new EmployeeRelative(),
      {
        employee_id: employeeId,
        is_relative: true,
        is_next_of_kin: false,
        is_primary_next_of_kin: false,
        is_emergency_contact: false,
        is_primary: false,
        emergency_priority: null,
        archived_at: null,
        review_required: false,
        phone: null,
        alternative_phone: null,
        email: null,
        address: null,
        occupation: null,
        gender: null,
        date_of_birth: null,
        national_id_ciphertext: null,
        supporting_document_id: null,
        notes: null,
      },
      before,
    );
    for (const key of PERSONAL_FIELDS) {
      if (dto[key] !== undefined) Object.assign(row, { [key]: dto[key] });
    }
    if (row.email) row.email = row.email.toLowerCase();
    if (dto.designations) {
      row.is_relative = dto.designations.includes('relative');
      row.is_next_of_kin = dto.designations.includes('next_of_kin');
      row.is_emergency_contact = dto.designations.includes('emergency_contact');
    } else if (dto.is_emergency_contact !== undefined) {
      row.is_emergency_contact = dto.is_emergency_contact;
      if (
        !before &&
        row.is_emergency_contact &&
        /^(emergency[ _]contact|friend|colleague|coworker)$/i.test(
          row.relationship ?? '',
        )
      )
        row.is_relative = false;
    }
    row.is_primary_next_of_kin =
      row.is_next_of_kin &&
      (dto.is_primary_next_of_kin ?? row.is_primary_next_of_kin);
    if (dto.is_primary !== undefined) row.is_primary = dto.is_primary;
    if (!row.is_emergency_contact) row.emergency_priority = null;
    else if (dto.emergency_priority !== undefined)
      row.emergency_priority = dto.emergency_priority;
    else if (dto.designations === undefined && !row.emergency_priority) {
      const used = new Set(rows.map((contact) => contact.emergency_priority));
      let priority = 1;
      while (used.has(priority)) priority += 1;
      row.emergency_priority = priority;
    }
    if (dto.national_id !== undefined) {
      if (
        dto.national_id &&
        !contactDesignations(row).some((role) =>
          policy.national_id_required_for.includes(role),
        )
      )
        throw new BadRequestException(
          'National ID collection is disabled for this designation.',
        );
      if (dto.national_id && !isFieldEncryptionEnabled())
        throw new BadRequestException(
          'National ID collection requires field encryption to be configured.',
        );
      row.national_id_ciphertext = dto.national_id
        ? encryptField(dto.national_id, NATIONAL_ID_CONTEXT)
        : null;
    }
    row.record_version = (before?.record_version ?? 0) + 1;
    return row;
  }

  private async plan(
    manager: EntityManager,
    employee: Employee,
    rows: EmployeeRelative[],
    policy: FamilyContactPolicy,
    mutation: ContactMutation,
  ): Promise<ContactPlan> {
    const { id, action, data = {} } = mutation;
    const before =
      id === undefined
        ? null
        : (rows.find((row) => row.id === id) ??
          (action === 'RESTORE'
            ? await manager.findOneBy(EmployeeRelative, {
                id,
                employee_id: employee.id,
              })
            : null));
    if (action !== 'CREATE' && !before)
      throw new NotFoundException('Family contact not found');
    if (data.revision && data.revision !== String(before?.record_version))
      throw new ConflictException(
        'This contact changed. Reload it before saving.',
      );
    const after = this.buildRow(employee.id, before, data, rows, policy);
    const removing = action === 'DELETE';
    after.archived_at = removing ? new Date() : null;
    if (
      action === 'RESTORE' &&
      after.relationship.startsWith(LEGACY_ARCHIVED_RELATIVE)
    )
      after.relationship = after.relationship
        .slice(LEGACY_ARCHIVED_RELATIVE.length)
        .trim();
    if (!removing) {
      await this.validateRow(manager, employee.id, rows, after, data, policy);
      after.review_required = false;
    }
    const demoted =
      !removing && after.is_primary_next_of_kin
        ? rows.find((row) => row.id !== id && row.is_primary_next_of_kin)
        : undefined;
    const reordered =
      !removing && after.emergency_priority
        ? rows.find(
            (row) =>
              row.id !== id &&
              row.emergency_priority === after.emergency_priority,
          )
        : undefined;
    if (reordered && !before?.emergency_priority)
      throw new ConflictException(
        'This emergency priority is already in use. Choose an available priority.',
      );
    const rest = rows
      .filter((row) => row.id !== id)
      .map((row) => ({
        ...row,
        is_primary_next_of_kin:
          row.id === demoted?.id ? false : row.is_primary_next_of_kin,
        emergency_priority:
          row.id === reordered?.id
            ? before!.emergency_priority
            : row.emergency_priority,
      }));
    const next = removing ? rest : [...rest, after];
    await this.validateAggregate(manager, employee, rows, next, policy);
    return { before, after, demoted, reordered };
  }

  private async validateRow(
    manager: EntityManager,
    employeeId: number,
    rows: EmployeeRelative[],
    row: EmployeeRelative,
    data: FamilyContactDto,
    policy: FamilyContactPolicy,
  ) {
    if (
      data.address &&
      !policy.allow_address &&
      data.address !== rows.find((other) => other.id === row.id)?.address
    )
      throw new BadRequestException(
        'Address collection is disabled by company policy.',
      );
    if (data.is_primary_next_of_kin && !row.is_next_of_kin)
      throw new BadRequestException(
        'Primary next of kin requires the Next of Kin designation.',
      );
    if (data.emergency_priority != null && !row.is_emergency_contact)
      throw new BadRequestException(
        'Emergency priority requires the Emergency Contact designation.',
      );
    if (
      row.date_of_birth &&
      row.date_of_birth > new Date().toISOString().slice(0, 10)
    )
      throw new BadRequestException('Date of birth cannot be in the future.');
    if (row.supporting_document_id) {
      if (
        data.supporting_document_id &&
        !contactDesignations(row).some((role) =>
          policy.documents_required_for.includes(role),
        )
      )
        throw new BadRequestException(
          'Document collection is disabled for this designation.',
        );
      const document = await manager.findOneBy(EmployeeDocument, {
        id: row.supporting_document_id,
        employee_id: employeeId,
        type: FAMILY_DOCUMENT_TYPE,
      });
      if (
        !document ||
        document.notes?.startsWith('[ARCHIVED_DOCUMENT]') ||
        (document.retention_until && document.retention_until <= new Date())
      )
        throw new BadRequestException(
          'Choose an available family contact document for this employee.',
        );
    }
    const issues = contactFieldIssues(row, policy);
    if (issues.length) throw new BadRequestException(issues);
    if (
      rows.some((other) => other.id !== row.id && sameFamilyContact(other, row))
    )
      throw new ConflictException(
        'This person already has a contact record. Edit the existing record to add designations.',
      );
  }

  private async validateAggregate(
    manager: EntityManager,
    employee: Employee,
    before: EmployeeRelative[],
    after: EmployeeRelative[],
    policy: FamilyContactPolicy,
  ) {
    const count = (
      rows: EmployeeRelative[],
      key: 'is_next_of_kin' | 'is_emergency_contact',
    ) => rows.filter((row) => row[key]).length;
    const kinCount = count(after, 'is_next_of_kin');
    const emergencyCount = count(after, 'is_emergency_contact');
    if (
      !policy.allow_multiple_next_of_kin &&
      kinCount > Math.max(1, count(before, 'is_next_of_kin'))
    )
      throw new BadRequestException(
        'Company policy allows only one next of kin.',
      );
    if (
      !policy.allow_multiple_emergency_contacts &&
      emergencyCount > Math.max(1, count(before, 'is_emergency_contact'))
    )
      throw new BadRequestException(
        'Company policy allows only one emergency contact.',
      );
    if (
      policy.require_primary_next_of_kin &&
      kinCount &&
      !after.some((row) => row.is_primary_next_of_kin) &&
      (kinCount !== count(before, 'is_next_of_kin') ||
        before.some((row) => row.is_primary_next_of_kin))
    ) {
      throw new BadRequestException(
        'Assign a primary next of kin before saving this change.',
      );
    }
    const old = familyContactRequirements(before, policy).missing;
    const current = familyContactRequirements(after, policy).missing;
    if (
      Object.entries(current).some(
        ([key, item]) =>
          key !== 'primary_next_of_kin' && item.count > (old[key]?.count ?? 0),
      ) &&
      !(await this.activeException(employee, manager))
    ) {
      throw new BadRequestException(
        'This change would leave the employee below the company’s minimum contact requirements. Add a replacement first or obtain an HR exception.',
      );
    }
  }

  private async authorizePlan(
    actor: AuthenticatedUser,
    employee: Employee,
    action: ContactAction,
    plan: ContactPlan,
  ) {
    await this.assertEmployeePermission(actor, employee, permission.read);
    await this.assertEmployeePermission(
      actor,
      employee,
      action === 'CREATE'
        ? permission.create
        : action === 'DELETE'
          ? permission.remove
          : permission.update,
    );
    const { before, after } = plan;
    if (
      action === 'DELETE'
        ? before?.is_next_of_kin
        : Boolean(before?.is_next_of_kin) !== after.is_next_of_kin ||
          Boolean(before?.is_primary_next_of_kin) !==
            after.is_primary_next_of_kin
    )
      await this.assertEmployeePermission(actor, employee, permission.kin);
    if (
      action === 'DELETE'
        ? before?.is_emergency_contact
        : Boolean(before?.is_emergency_contact) !==
            after.is_emergency_contact ||
          (before?.emergency_priority ?? null) !== after.emergency_priority
    )
      await this.assertEmployeePermission(
        actor,
        employee,
        permission.emergency,
      );
  }

  private async apply(
    manager: EntityManager,
    employee: Employee,
    actor: AuthenticatedUser,
    policy: FamilyContactPolicy,
    mutation: ContactMutation,
    plan: ContactPlan,
    log = true,
  ) {
    if (plan.reordered)
      await manager.update(
        EmployeeRelative,
        { id: plan.reordered.id, employee_id: employee.id },
        { emergency_priority: null },
      );
    if (plan.demoted)
      await manager.update(
        EmployeeRelative,
        { id: plan.demoted.id, employee_id: employee.id },
        { is_primary_next_of_kin: false },
      );
    const saved = await manager.save(EmployeeRelative, plan.after);
    const affected = new Map(
      [plan.demoted, plan.reordered]
        .filter((row): row is EmployeeRelative => Boolean(row))
        .map((row) => [row.id, row]),
    );
    for (const row of affected.values()) {
      const updated = await manager.save(EmployeeRelative, {
        ...row,
        is_primary_next_of_kin:
          row.id === plan.demoted?.id ? false : row.is_primary_next_of_kin,
        emergency_priority:
          row.id === plan.reordered?.id
            ? plan.before!.emergency_priority
            : row.emergency_priority,
        record_version: row.record_version + 1,
      });
      await this.recordChange(manager, employee, actor, {
        action: 'UPDATE',
        record_id: row.id,
        reason: 'Primary next of kin or emergency priority changed',
        before_data: policy.maintain_change_history
          ? this.seal(this.snapshot(row))
          : null,
        after_data: policy.maintain_change_history
          ? this.seal(this.snapshot(updated))
          : null,
      });
    }
    if (log)
      await this.recordChange(manager, employee, actor, {
        action: mutation.action === 'RESTORE' ? 'UPDATE' : mutation.action,
        record_id: saved.id,
        reason: mutation.reason,
        before_data:
          policy.maintain_change_history && plan.before
            ? this.seal(this.snapshot(plan.before))
            : null,
        after_data: policy.maintain_change_history
          ? this.seal(this.snapshot(saved))
          : null,
      });
    return saved;
  }

  private recordChange(
    manager: EntityManager,
    employee: Employee,
    actor: AuthenticatedUser,
    change: Partial<EmployeeProfileRecordChange>,
  ) {
    return manager.save(
      EmployeeProfileRecordChange,
      manager.create(EmployeeProfileRecordChange, {
        company_id: employee.company_id,
        employee_id: employee.id,
        record_type: 'relative',
        sensitive: true,
        requested_by_user_id: actor.id,
        status: 'APPLIED',
        applied_at: change.status === 'PENDING_HR' ? null : new Date(),
        ...change,
      }),
    );
  }

  private seal(value: unknown): string | null {
    if (value == null) return null;
    const json = JSON.stringify(value);
    return isFieldEncryptionEnabled()
      ? encryptField(json, JOURNAL_CONTEXT)
      : json;
  }

  private open<T>(value: string | null): T | null {
    return value
      ? (JSON.parse(
          isEncryptedField(value)
            ? decryptField(value, JOURNAL_CONTEXT)
            : value,
        ) as T)
      : null;
  }

  private emitTransition(
    actor: AuthenticatedUser,
    change: { id: number; employee_id: number },
    action: string,
    status: string,
  ) {
    this.events.emit(
      SelfServiceRequestTransitionedEvent.EVENT,
      new SelfServiceRequestTransitionedEvent(
        actor.companyId!,
        'family_contact',
        change.id,
        change.employee_id,
        action,
        action === 'submitted' ? null : 'pending_hr_approval',
        status,
        actor.companyMembershipId ?? null,
        null,
      ),
    );
  }

  presentChange(row: EmployeeProfileRecordChange, showSnapshots = false) {
    const mask = (value: string | null) => {
      if (!showSnapshots) return null;
      const data = this.open<Record<string, unknown>>(value);
      if (!data) return null;
      const { national_id, national_id_ciphertext, ...rest } = data;
      return {
        ...rest,
        ...(national_id != null || national_id_ciphertext != null
          ? { national_id: 'Provided' }
          : {}),
      };
    };
    return {
      id: row.id,
      employee_id: row.employee_id,
      record_id: row.record_id,
      record_type: row.record_type,
      record_label: 'Family contact',
      status: row.status,
      action: row.action,
      reason: row.reason,
      review_comment: row.review_comment,
      reviewed_at: row.reviewed_at,
      created_at: row.created_at,
      applied_at: row.applied_at,
      requested_by_user_id: row.requested_by_user_id,
      reviewed_by_user_id: row.reviewed_by_user_id,
      requested_values: mask(row.payload),
      before: mask(row.before_data),
      after: mask(row.after_data),
      can_roll_back:
        row.status === 'APPLIED' &&
        row.action !== 'ROLLBACK' &&
        Boolean(row.record_id && row.after_data) &&
        !row.rolled_back_by_change_id,
    };
  }

  private present(row: EmployeeRelative, policy: FamilyContactPolicy) {
    return {
      id: row.id,
      employee_id: row.employee_id,
      full_name: row.full_name,
      relationship: row.relationship,
      phone: row.phone,
      alternative_phone: row.alternative_phone,
      email: row.email,
      address: policy.allow_address ? row.address : null,
      occupation: row.occupation,
      gender: row.gender,
      date_of_birth: row.date_of_birth,
      notes: row.notes,
      national_id_provided: Boolean(row.national_id_ciphertext),
      supporting_document_id: row.supporting_document_id,
      designations: contactDesignations(row),
      is_primary_next_of_kin: row.is_primary_next_of_kin,
      emergency_priority: row.emergency_priority,
      review_required: row.review_required,
      revision: String(row.record_version),
      archived_at: row.archived_at,
      is_emergency_contact: row.is_emergency_contact,
      is_primary: row.is_primary,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }
}
