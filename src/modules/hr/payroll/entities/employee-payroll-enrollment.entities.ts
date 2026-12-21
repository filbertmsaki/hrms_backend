import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { encryptedColumnTransformer } from '../../../../common/crypto/field-encryption';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { EmployeeBankAccount } from '../../employees/entities/employee-bank-account.entity';
import { EmployeeCompensationVersion } from '../../employee-movements/entities/employee-compensation-version.entity';
import {
  EmployeePayrollEnrollmentStatusEnum,
  EnrollmentApprovalDecisionEnum,
} from '../payroll.enums';
import { PayrollCalendar } from './payroll-calendar.entities';
import type { ApprovalLevelInput } from '../services/enrollment-approval';
import type { PayrollContractWarning } from '../services/payroll-contract-warning';

/** Result of the phase 3 validation, stored on the enrollment. */
export type EnrollmentValidationCheck = {
  code: string;
  severity: 'ERROR' | 'WARNING';
  passed: boolean;
  message: string;
  fixHref?: string;
  contractWarning?: PayrollContractWarning;
};

export type EnrollmentValidationSummary = {
  checkedAt: string;
  ready: boolean;
  errorCount: number;
  warningCount: number;
  checks: EnrollmentValidationCheck[];
};

/**
 * Phase 2: puts one employee on payroll — calendar, salary structure and
 * approved salary, payment details — through the EMPLOYEE_ENROLLMENT approval
 * chain. Phase 3 validates and activates it. An employee has at most one
 * enrollment in progress and
 * at most one ACTIVE enrollment; a new enrollment replaces the ACTIVE one when
 * activated.
 */
@Entity('employee_payroll_enrollments')
@Index('UQ_employee_payroll_enrollment_active', ['companyId', 'employeeId'], {
  unique: true,
  where: `"status" = 'ACTIVE'`,
})
@Index(
  'UQ_employee_payroll_enrollment_in_progress',
  ['companyId', 'employeeId'],
  {
    unique: true,
    where: `"status" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'RETURNED', 'REJECTED')`,
  },
)
@Index('IDX_employee_payroll_enrollment_status', ['companyId', 'status'])
@Index('IDX_employee_payroll_enrollment_due', ['effectiveFrom', 'id'], {
  where: `"status" IN ('APPROVED', 'SCHEDULED')`,
})
export class EmployeePayrollEnrollment {
  @PrimaryGeneratedColumn({
    primaryKeyConstraintName: 'PK_employee_payroll_enrollment',
  })
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'employee_id' })
  employeeId: number;

  @Column({ name: 'calendar_id' })
  calendarId: number;

  /** Structure resolved by code and date (SalaryStructureResolver). */
  @Column({ name: 'salary_structure_code', type: 'varchar', length: 40 })
  salaryStructureCode: string;

  /** The approved salary this enrollment pays. */
  @Column({ name: 'compensation_version_id', type: 'int', nullable: true })
  compensationVersionId: number | null;

  @Column({ name: 'grade_code', type: 'varchar', length: 20, nullable: true })
  gradeCode: string | null;

  @Column({ name: 'payment_method', type: 'varchar', length: 30 })
  paymentMethod: string;

  @Column({ name: 'bank_account_id', type: 'int', nullable: true })
  bankAccountId: number | null;

  @Column({ name: 'cost_center', type: 'varchar', length: 60, nullable: true })
  costCenter: string | null;

  @Column({ name: 'cost_center_override', default: false })
  costCenterOverride: boolean;

  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom: string;

  @Column({ name: 'effective_to', type: 'date', nullable: true })
  effectiveTo: string | null;

  @Column({
    type: 'varchar',
    length: 30,
    default: EmployeePayrollEnrollmentStatusEnum.DRAFT,
  })
  status: EmployeePayrollEnrollmentStatusEnum;

  /** Level awaiting a decision while PENDING_APPROVAL; null otherwise. */
  @Column({ name: 'current_level_order', type: 'smallint', nullable: true })
  currentLevelOrder: number | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ name: 'rejection_reason', type: 'text', nullable: true })
  rejectionReason: string | null;

  /** Last phase 3 validation run. */
  @Column({ name: 'validation_summary', type: 'jsonb', nullable: true })
  validationSummary: EnrollmentValidationSummary | null;

  @Column({
    name: 'approval_fingerprint',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  approvalFingerprint: string | null;

  @Column({ name: 'approval_levels', type: 'jsonb', nullable: true })
  approvalLevels: (ApprovalLevelInput & { approverLabel: string })[] | null;

  @Column({
    name: 'uat_own_approval_company_user_id',
    type: 'int',
    nullable: true,
  })
  uatOwnApprovalCompanyUserId: number | null;

  @ManyToOne(() => CompanyUser, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'uat_own_approval_company_user_id',
    foreignKeyConstraintName: 'FK_enrollment_uat_own_approval_company_user',
  })
  uatOwnApprover: CompanyUser | null;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt: Date | null;

  @Column({ name: 'activated_at', type: 'timestamptz', nullable: true })
  activatedAt: Date | null;

  @Column({
    name: 'activation_last_attempt_at',
    type: 'timestamptz',
    nullable: true,
  })
  activationLastAttemptAt: Date | null;

  @Column({ name: 'activation_blocked_reason', type: 'text', nullable: true })
  activationBlockedReason: string | null;

  @Column({
    name: 'activated_by_company_user_id',
    type: 'int',
    nullable: true,
  })
  activatedByCompanyUserId: number | null;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt: Date | null;

  @Column({ name: 'end_reason', type: 'text', nullable: true })
  endReason: string | null;

  @Column({ name: 'created_by_company_user_id', type: 'int', nullable: true })
  createdByCompanyUserId: number | null;

  @Column({
    name: 'submitted_by_company_user_id',
    type: 'int',
    nullable: true,
  })
  submittedByCompanyUserId: number | null;

  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt: Date | null;

  @Column({ name: 'updated_by_company_user_id', type: 'int', nullable: true })
  updatedByCompanyUserId: number | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'employee_id',
    foreignKeyConstraintName: 'FK_employee_payroll_enrollment_employee',
  })
  employee: Employee;

  @ManyToOne(() => PayrollCalendar, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'calendar_id',
    foreignKeyConstraintName: 'FK_employee_payroll_enrollment_calendar',
  })
  calendar: PayrollCalendar;

  @ManyToOne(() => EmployeeCompensationVersion, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({
    name: 'compensation_version_id',
    foreignKeyConstraintName:
      'FK_employee_payroll_enrollment_compensation_version',
  })
  compensationVersion: EmployeeCompensationVersion | null;

  @ManyToOne(() => EmployeeBankAccount, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({
    name: 'bank_account_id',
    foreignKeyConstraintName: 'FK_employee_payroll_enrollment_bank_account',
  })
  bankAccount: EmployeeBankAccount | null;

  @OneToMany(() => EmployeePayrollEnrollmentApproval, (item) => item.enrollment)
  approvals: EmployeePayrollEnrollmentApproval[];
}

/** One decision per approval level (history; rows are never edited). */
@Entity('employee_payroll_enrollment_approvals')
@Index('IDX_employee_payroll_enrollment_approval_enrollment', ['enrollmentId'])
export class EmployeePayrollEnrollmentApproval {
  @PrimaryGeneratedColumn({
    primaryKeyConstraintName: 'PK_employee_payroll_enrollment_approval',
  })
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'enrollment_id' })
  enrollmentId: number;

  /** null for AUTO_APPROVED. */
  @Column({ name: 'level_order', type: 'smallint', nullable: true })
  levelOrder: number | null;

  @Column({ name: 'level_name', type: 'varchar', length: 120, nullable: true })
  levelName: string | null;

  @Column({ type: 'varchar', length: 20 })
  decision: EnrollmentApprovalDecisionEnum;

  @Column({
    name: 'decided_by_company_user_id',
    type: 'int',
    nullable: true,
  })
  decidedByCompanyUserId: number | null;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @CreateDateColumn({ name: 'decided_at', type: 'timestamptz' })
  decidedAt: Date;

  @ManyToOne(() => EmployeePayrollEnrollment, (item) => item.approvals, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'enrollment_id',
    foreignKeyConstraintName:
      'FK_employee_payroll_enrollment_approval_enrollment',
  })
  enrollment: EmployeePayrollEnrollment;
}

/**
 * An employee's membership of a statutory scheme (NSSF, PSSSF, NHIF, HESLB…).
 * A HESLB row marks a loan beneficiary. Feeds `memberships` of the statutory
 * calculator and the membership-number checks of phase 3.
 */
@Entity('employee_statutory_memberships')
@Unique('UQ_employee_statutory_membership', [
  'companyId',
  'employeeId',
  'schemeCode',
  'effectiveFrom',
])
@Index('IDX_employee_statutory_membership_employee', [
  'companyId',
  'employeeId',
])
export class EmployeeStatutoryMembership {
  @PrimaryGeneratedColumn({
    primaryKeyConstraintName: 'PK_employee_statutory_membership',
  })
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'employee_id' })
  employeeId: number;

  @Column({ name: 'scheme_code', type: 'varchar', length: 30 })
  schemeCode: string;

  @Column({
    name: 'membership_number',
    type: 'text',
    nullable: true,
    transformer: encryptedColumnTransformer(
      'employee_statutory_memberships.membership_number',
    ),
  })
  membershipNumber: string | null;

  @Column({
    name: 'verification_reference',
    type: 'varchar',
    length: 160,
    nullable: true,
  })
  verificationReference: string | null;

  @Column({ name: 'verified_at', type: 'timestamptz', nullable: true })
  verifiedAt: Date | null;

  @Column({ name: 'verified_by_company_user_id', type: 'int', nullable: true })
  verifiedByCompanyUserId: number | null;

  @Column({
    name: 'exception_reference',
    type: 'varchar',
    length: 160,
    nullable: true,
  })
  exceptionReference: string | null;

  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom: string;

  @Column({ name: 'effective_to', type: 'date', nullable: true })
  effectiveTo: string | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ name: 'updated_by_company_user_id', type: 'int', nullable: true })
  updatedByCompanyUserId: number | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'employee_id',
    foreignKeyConstraintName: 'FK_employee_statutory_membership_employee',
  })
  employee: Employee;
}
