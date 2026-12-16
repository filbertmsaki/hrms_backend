import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  looksMasked,
  maskAccountNumber,
} from '../../../../common/crypto/field-encryption';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { findVerifiedEmployeeTaxId } from '../../employees/employee-tax-identification';
import {
  employeePayrollNumber,
  isEmployeePayrollNumberTaken,
} from '../../employees/employee-payroll-source';
import { Employee } from '../../employees/entities/employee.entity';
import { EmployeeTaxDetails } from '../../employees/entities/employee-tax-details.entity';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  EmployeeStatutoryMembershipDto,
  EmployeePayrollNumberDto,
  EmployeeTaxDetailsDto,
  VerifyEmployeeMembershipDto,
} from '../dto/employee-payroll-source.dto';
import { EmployeeStatutoryMembership } from '../entities/employee-payroll-enrollment.entities';
import { StatutoryScheme } from '../entities/statutory.entities';
import { StatutorySchemeTypeEnum } from '../payroll.enums';
import { PayrollMoney } from './payroll-money.util';
import { PayrollAuditService } from './payroll-audit.service';
import {
  assertSalaryChangeWindow,
  lockPayrollLifecycle,
} from './payroll-change-window';
import {
  assertExpectedVersion,
  isoDay,
  payrollBusinessDate,
} from './payroll-setup.helpers';

type DatedRecord = {
  id: number;
  effectiveFrom: string;
  effectiveTo: string | null;
};
const WRITE = 'payroll:profiles';
const READ = 'payroll:profiles-read';

function membershipView(row: EmployeeStatutoryMembership) {
  return { ...row, membershipNumber: maskAccountNumber(row.membershipNumber) };
}

function checkDates(
  rows: DatedRecord[],
  id: number | undefined,
  start: string,
  end: string | null,
) {
  if (end && end < start)
    throw new BadRequestException(
      'The end date must be on or after the start date.',
    );
  if (
    rows.some(
      (row) =>
        row.id !== id &&
        (!end || row.effectiveFrom <= end) &&
        (!row.effectiveTo || row.effectiveTo >= start),
    )
  )
    throw new ConflictException(
      'The dates overlap an existing record. End the earlier record before starting the next one.',
    );
}

function firstChangedDate(
  existing: DatedRecord | undefined,
  start: string,
  end: string | null,
  sameValues: boolean,
) {
  if (!existing || !sameValues || existing.effectiveFrom !== start)
    return existing && existing.effectiveFrom < start
      ? existing.effectiveFrom
      : start;
  if (existing.effectiveTo === end) return null;
  const firstEnd =
    existing.effectiveTo && (!end || existing.effectiveTo < end)
      ? existing.effectiveTo
      : end!;
  const next = new Date(`${firstEnd}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return isoDay(next);
}

@Injectable()
export class EmployeePayrollSourceService {
  constructor(
    private readonly source: DataSource,
    private readonly access: HrAccessService,
    private readonly audit: PayrollAuditService,
  ) {}

  async list(actor: AuthenticatedUser, employeeId: number) {
    const companyId = await this.scope(actor, employeeId, [READ, WRITE]);
    const { manager } = this.source;
    const [taxDetails, memberships, schemes, taxId, employee] =
      await Promise.all([
        manager.getRepository(EmployeeTaxDetails).find({
          where: { companyId, employeeId },
          order: { effectiveFrom: 'DESC' },
        }),
        manager.getRepository(EmployeeStatutoryMembership).find({
          where: { companyId, employeeId },
          order: { effectiveFrom: 'DESC', schemeCode: 'ASC' },
        }),
        manager.getRepository(StatutoryScheme).find({
          where: { companyId, isActive: true },
          select: { code: true, name: true, schemeType: true },
          order: { code: 'ASC' },
        }),
        findVerifiedEmployeeTaxId(manager, employeeId, payrollBusinessDate()),
        manager
          .getRepository(Employee)
          .findOneByOrFail({ company_id: companyId, id: employeeId }),
      ]);
    const balances = memberships.length
      ? await manager.query<
          {
            membership_id: number;
            balance_as_of: string;
            outstanding_amount: string;
            authority_reference: string;
          }[]
        >(
          `SELECT DISTINCT ON (membership_id) membership_id, balance_as_of::text, outstanding_amount::text, authority_reference
      FROM payroll_student_loan_statements WHERE membership_id = ANY($1::integer[])
      ORDER BY membership_id, balance_as_of DESC, id DESC`,
          [memberships.map(({ id }) => id)],
        )
      : [];
    return {
      taxDetails,
      memberships: memberships.map((row) => ({
        ...membershipView(row),
        loanStatement:
          balances.find((statement) => statement.membership_id === row.id) ??
          null,
      })),
      schemes,
      maskedTin: maskAccountNumber(taxId?.identification_number),
      payrollNumber: employeePayrollNumber(employee),
      externalPayrollNumber: employee.payroll_external_number,
    };
  }

  async saveNumber(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: EmployeePayrollNumberDto,
  ) {
    return this.change(
      actor,
      employeeId,
      async (manager, companyId, employee) => {
        if (
          dto.expected_external_payroll_number !==
          employee.payroll_external_number
        )
          throw new ConflictException(
            'The payroll identifier changed. Reload the employee profile.',
          );
        const number = dto.external_payroll_number?.trim() || null;
        if (
          await isEmployeePayrollNumberTaken(
            manager,
            companyId,
            employeeId,
            number ?? employee.employee_no,
          )
        )
          throw new ConflictException(
            'This payroll identifier belongs to another employee.',
          );
        if (number !== employee.payroll_external_number) {
          await manager
            .getRepository(Employee)
            .update(
              { company_id: companyId, id: employeeId },
              { payroll_external_number: number },
            );
          await this.record(
            manager,
            actor,
            companyId,
            employeeId,
            employeeId,
            'employee.external_payroll_number.saved',
          );
        }
        return {
          payrollNumber: number ?? employee.employee_no,
          externalPayrollNumber: number,
        };
      },
    );
  }

  async saveTax(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: EmployeeTaxDetailsDto,
    id?: number,
  ) {
    return this.change(actor, employeeId, async (manager, companyId) => {
      const repository = manager.getRepository(EmployeeTaxDetails);
      const rows = await repository.findBy({ companyId, employeeId });
      const existing = rows.find((row) => row.id === id);
      this.checkVersion(existing, id, dto.expected_version);
      const end = dto.effective_to ?? null;
      checkDates(rows, id, dto.effective_from, end);
      const taxResidencyCode: string = dto.tax_residency_code;
      const employmentTaxCategory: string = dto.employment_tax_category;
      const changeDate = firstChangedDate(
        existing,
        dto.effective_from,
        end,
        existing?.taxResidencyCode === taxResidencyCode &&
          existing?.employmentTaxCategory === employmentTaxCategory,
      );
      if (changeDate)
        await assertSalaryChangeWindow(
          manager,
          companyId,
          employeeId,
          changeDate,
        );
      const saved = await repository.save(
        repository.create({
          ...existing,
          companyId,
          employeeId,
          effectiveFrom: dto.effective_from,
          effectiveTo: end,
          taxResidencyCode,
          employmentTaxCategory,
          updatedByCompanyUserId: actor.companyMembershipId ?? null,
        }),
      );
      await this.record(
        manager,
        actor,
        companyId,
        employeeId,
        saved.id,
        'employee.payroll_tax_details.saved',
      );
      return saved;
    });
  }

  async saveMembership(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: EmployeeStatutoryMembershipDto,
    id?: number,
  ) {
    return this.change(actor, employeeId, async (manager, companyId) => {
      const repository = manager.getRepository(EmployeeStatutoryMembership);
      const rows = await repository.findBy({ companyId, employeeId });
      const existing = rows.find((row) => row.id === id);
      this.checkVersion(existing, id, dto.expected_version);
      if (
        existing?.schemeCode !== dto.scheme_code &&
        !(await manager
          .getRepository(StatutoryScheme)
          .existsBy({ companyId, code: dto.scheme_code, isActive: true }))
      )
        throw new BadRequestException(
          'Select an active statutory scheme from company payroll setup.',
        );
      const end = dto.effective_to ?? null;
      checkDates(
        rows.filter((row) => row.schemeCode === dto.scheme_code),
        id,
        dto.effective_from,
        end,
      );
      if (looksMasked(dto.membership_number))
        throw new BadRequestException('Enter the full membership number.');
      const number =
        dto.membership_number === undefined
          ? (existing?.membershipNumber ?? null)
          : dto.membership_number?.trim() || null;
      const sameIdentity =
        !!existing &&
        existing.schemeCode === dto.scheme_code &&
        existing.membershipNumber === number;
      if (existing && !sameIdentity) {
        const [statement] = await manager.query<{ id: number }[]>(
          'SELECT id FROM payroll_student_loan_statements WHERE membership_id=$1 LIMIT 1',
          [existing.id],
        );
        if (statement)
          throw new ConflictException(
            'End this verified loan membership and add a new membership for the replacement account.',
          );
      }
      const changeDate = firstChangedDate(
        existing,
        dto.effective_from,
        end,
        sameIdentity,
      );
      if (changeDate)
        await assertSalaryChangeWindow(
          manager,
          companyId,
          employeeId,
          changeDate,
        );
      const saved = await repository.save(
        repository.create({
          ...existing,
          companyId,
          employeeId,
          schemeCode: dto.scheme_code,
          membershipNumber: number,
          effectiveFrom: dto.effective_from,
          effectiveTo: end,
          verificationReference: sameIdentity
            ? existing.verificationReference
            : null,
          verifiedAt: sameIdentity ? existing.verifiedAt : null,
          verifiedByCompanyUserId: sameIdentity
            ? existing.verifiedByCompanyUserId
            : null,
          exceptionReference: sameIdentity ? existing.exceptionReference : null,
          updatedByCompanyUserId: actor.companyMembershipId ?? null,
        }),
      );
      await this.record(
        manager,
        actor,
        companyId,
        employeeId,
        saved.id,
        'employee.statutory_membership.saved',
      );
      return membershipView(saved);
    });
  }

  async verifyMembership(
    actor: AuthenticatedUser,
    employeeId: number,
    id: number,
    dto: VerifyEmployeeMembershipDto,
  ) {
    return this.change(actor, employeeId, async (manager, companyId) => {
      const repository = manager.getRepository(EmployeeStatutoryMembership);
      const row = await repository.findOneBy({ companyId, employeeId, id });
      this.checkVersion(row, id, dto.expected_version);
      if (!row) throw new NotFoundException('Membership not found.');
      const reference = dto.verification_reference.trim();
      if (!reference)
        throw new BadRequestException('Enter a verification reference.');
      const exception = dto.exception_reference?.trim() || null;
      const hasStatement =
        dto.loan_outstanding != null || dto.loan_balance_as_of != null;
      if (hasStatement) {
        if (
          dto.loan_outstanding == null ||
          !dto.loan_balance_as_of ||
          dto.loan_balance_as_of > payrollBusinessDate() ||
          (row.effectiveTo && dto.loan_balance_as_of > row.effectiveTo)
        ) {
          throw new BadRequestException(
            'Enter the authority balance and a statement date through today, within the loan membership end date if it has ended.',
          );
        }
        const scheme = await manager
          .getRepository(StatutoryScheme)
          .findOneBy({ companyId, code: row.schemeCode });
        if (
          scheme?.schemeType !== StatutorySchemeTypeEnum.STUDENT_LOAN ||
          !row.membershipNumber
        ) {
          throw new BadRequestException(
            'Record an authority balance against a numbered student loan membership.',
          );
        }
        const [prior] = await manager.query<
          { balance_as_of: string; outstanding_amount: string }[]
        >(
          'SELECT balance_as_of::text, outstanding_amount::text FROM payroll_student_loan_statements WHERE membership_id=$1 AND authority_reference=$2',
          [row.id, reference],
        );
        if (
          prior &&
          (prior.balance_as_of !== dto.loan_balance_as_of ||
            PayrollMoney.toCents(prior.outstanding_amount) !==
              PayrollMoney.toCents(dto.loan_outstanding))
        ) {
          throw new ConflictException(
            'This authority reference already has a different verified balance.',
          );
        }
        if (!prior) {
          await manager.query(
            `INSERT INTO payroll_student_loan_statements
             (membership_id, balance_as_of, outstanding_amount, authority_reference, confirmed_by) VALUES ($1,$2,$3,$4,$5)`,
            [
              row.id,
              dto.loan_balance_as_of,
              dto.loan_outstanding,
              reference,
              this.access.ensureActorMembershipId(actor),
            ],
          );
          await this.record(
            manager,
            actor,
            companyId,
            employeeId,
            row.id,
            'employee.student_loan_statement.verified',
          );
        }
        if (row.verifiedAt) return membershipView(row);
      }
      if (
        row.verifiedAt &&
        row.verificationReference === reference &&
        row.exceptionReference === exception
      )
        return membershipView(row);
      await assertSalaryChangeWindow(
        manager,
        companyId,
        employeeId,
        row.effectiveFrom,
      );
      row.verificationReference = reference;
      row.exceptionReference = exception;
      row.verifiedAt = new Date();
      row.verifiedByCompanyUserId = actor.companyMembershipId ?? null;
      row.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      const saved = await repository.save(row);
      await this.record(
        manager,
        actor,
        companyId,
        employeeId,
        id,
        'employee.statutory_membership.verified',
      );
      return membershipView(saved);
    });
  }

  private async scope(
    actor: AuthenticatedUser,
    employeeId: number,
    permissions: string[],
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const employee = await this.source
      .getRepository(Employee)
      .findOneBy({ id: employeeId, company_id: companyId });
    if (!employee) throw new NotFoundException('Employee not found.');
    await this.access.assertCanAccessEmployee(
      narrowActorToPermissions(actor, permissions),
      employee,
    );
    return companyId;
  }

  private async change<T>(
    actor: AuthenticatedUser,
    employeeId: number,
    action: (
      manager: EntityManager,
      companyId: number,
      employee: Employee,
    ) => Promise<T>,
  ) {
    const companyId = await this.scope(actor, employeeId, [WRITE]);
    return this.source.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const employee = await manager.getRepository(Employee).findOne({
        where: { company_id: companyId, id: employeeId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!employee) throw new NotFoundException('Employee not found.');
      await this.access.assertCanAccessEmployee(
        narrowActorToPermissions(actor, [WRITE]),
        employee,
      );
      return action(manager, companyId, employee);
    });
  }

  private checkVersion(
    existing: { version: number } | null | undefined,
    id: number | undefined,
    version: number | undefined,
  ) {
    if (id === undefined) return;
    if (!existing)
      throw new NotFoundException('Employee payroll record not found.');
    if (version === undefined)
      throw new ConflictException(
        'Reload the employee profile before editing this record.',
      );
    assertExpectedVersion(existing, version, 'The employee payroll record');
  }

  private record(
    manager: EntityManager,
    actor: AuthenticatedUser,
    companyId: number,
    employeeId: number,
    id: number,
    action: string,
  ) {
    return this.audit.log(
      {
        actor,
        companyId,
        action,
        entityType: 'EMPLOYEE_PAYROLL_SOURCE',
        entityId: id,
        summary: { employee_id: employeeId },
      },
      manager,
    );
  }
}
