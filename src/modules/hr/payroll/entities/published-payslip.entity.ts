import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  ForeignKey,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Company } from '../../../companies/entities/company.entity';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { Employee } from '../../employees/entities/employee.entity';
import type { PayrollProration } from '../services/payroll-proration';
import type { WageAdjustmentSnapshot } from '../services/payroll-wage-adjustments.service';
import { PayrollRun } from './payroll-run.entity';
import type {
  PayslipPresentation,
  PayslipReleaseMode,
} from '../services/payslip-issuance.types';

export const PublishedPayslipLineCategory = {
  BASIC: 'BASIC',
  ALLOWANCE: 'ALLOWANCE',
  BONUS: 'BONUS',
  OVERTIME: 'OVERTIME',
  ARREARS: 'ARREARS',
  ADJUSTMENT: 'ADJUSTMENT',
  OTHER_EARNING: 'OTHER_EARNING',
  NON_CASH_BENEFIT: 'NON_CASH_BENEFIT',
  PAYE: 'PAYE',
  PENSION: 'PENSION',
  HEALTH_INSURANCE: 'HEALTH_INSURANCE',
  OTHER_STATUTORY: 'OTHER_STATUTORY',
  LOAN: 'LOAN',
  SALARY_ADVANCE: 'SALARY_ADVANCE',
  OTHER_DEDUCTION: 'OTHER_DEDUCTION',
  EMPLOYER_CONTRIBUTION: 'EMPLOYER_CONTRIBUTION',
} as const;

export type PublishedPayslipLineCategory =
  (typeof PublishedPayslipLineCategory)[keyof typeof PublishedPayslipLineCategory];

export const PublishedPayslipPaymentStatus = {
  PAID: 'PAID',
  PENDING: 'PENDING',
  FAILED: 'FAILED',
} as const;

export type PublishedPayslipPaymentStatus =
  (typeof PublishedPayslipPaymentStatus)[keyof typeof PublishedPayslipPaymentStatus];

export type FinanceSalaryLine = {
  category: PublishedPayslipLineCategory;
  code: string;
  label: string;
  amount: string;
  /** Internal snapshot of component visibility at calculation time. */
  hiddenOnPayslip?: true;
  earningRuleId?: number;
};

/**
 * Externally approved earnings and deductions released for employee access.
 * Payment reporting can change without rewriting the published salary.
 */
@Entity('published_payslips')
@Index(
  'UQ_published_payslip_run_employee',
  ['companyId', 'payrollRunId', 'employeeId'],
  {
    unique: true,
    where: 'payroll_run_id IS NOT NULL',
  },
)
@Index(
  'UQ_published_payslip_external_month',
  ['companyId', 'employeeId', 'period'],
  { unique: true, where: 'payroll_run_id IS NULL' },
)
@Index('IDX_published_payslip_employee', ['employeeId'])
@Index('IDX_published_payslip_run', ['companyId', 'payrollRunId'])
@ForeignKey(
  () => PayrollRun,
  ['companyId', 'payrollRunId'],
  ['companyId', 'id'],
  {
    name: 'FK_published_payslip_run',
    onDelete: 'CASCADE',
  },
)
@Check(
  'CHK_published_payslip_period',
  `"period" ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$'`,
)
@Check(
  'CHK_published_payslip_totals',
  `"basic_salary" >= 0 AND "net_salary" >= 0 AND "total_deductions" >= 0 AND "employer_contributions" >= 0 AND "gross_salary" = "net_salary" + "total_deductions"`,
)
@Check(
  'CHK_published_payslip_payment',
  `"payment_status" IN ('PAID', 'PENDING', 'FAILED') AND (("payment_status" = 'PAID') = ("payment_date" IS NOT NULL))`,
)
export class PublishedPayslip {
  @PrimaryGeneratedColumn({ primaryKeyConstraintName: 'PK_published_payslip' })
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'employee_id' })
  employeeId: number;

  @Column({ name: 'payroll_run_id', type: 'int', nullable: true })
  payrollRunId: number | null;

  @Column({ type: 'varchar', length: 80 })
  reference: string;

  @Column({ type: 'varchar', length: 7 })
  period: string;

  @Column({ type: 'varchar', length: 3 })
  currency: string;

  @Column({ name: 'basic_salary', type: 'numeric', precision: 18, scale: 2 })
  basicSalary: string;

  @Column({ type: 'jsonb', nullable: true })
  proration: PayrollProration | null;

  @Column({ name: 'gross_salary', type: 'numeric', precision: 18, scale: 2 })
  grossSalary: string;

  @Column({ name: 'net_salary', type: 'numeric', precision: 18, scale: 2 })
  netSalary: string;

  @Column({ name: 'wage_adjustment', type: 'jsonb', nullable: true })
  wageAdjustment: WageAdjustmentSnapshot | null;

  @Column({
    name: 'total_deductions',
    type: 'numeric',
    precision: 18,
    scale: 2,
  })
  totalDeductions: string;

  @Column({
    name: 'employer_contributions',
    type: 'numeric',
    precision: 18,
    scale: 2,
  })
  employerContributions: string;

  @Column({ type: 'jsonb' })
  lines: FinanceSalaryLine[];

  @Column({ name: 'approval_reference', type: 'varchar', length: 200 })
  approvalReference: string;

  @Column({ name: 'payment_status', type: 'varchar', length: 10 })
  paymentStatus: PublishedPayslipPaymentStatus;

  @Column({ name: 'payment_date', type: 'date', nullable: true })
  paymentDate: string | null;

  @Column({
    name: 'payment_reference',
    type: 'varchar',
    length: 200,
    nullable: true,
  })
  paymentReference: string | null;

  @Column({ name: 'published_by_company_user_id', type: 'int', nullable: true })
  publishedByCompanyUserId: number | null;

  @CreateDateColumn({ name: 'published_at', type: 'timestamptz' })
  publishedAt: Date;

  @Column({ name: 'statement_start', type: 'date', nullable: true })
  statementStart: string | null;

  @Column({ name: 'statement_end', type: 'date', nullable: true })
  statementEnd: string | null;

  @Column({ name: 'scheduled_payment_date', type: 'date', nullable: true })
  scheduledPaymentDate: string | null;

  @Column({
    name: 'taxable_salary',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
  })
  taxableSalary: string | null;

  @Column({
    name: 'financial_year_start_month',
    type: 'smallint',
    nullable: true,
  })
  financialYearStartMonth: number | null;

  @Column({ name: 'presentation_snapshot', type: 'jsonb', nullable: true })
  presentationSnapshot: PayslipPresentation | null;

  @Column({
    name: 'release_at',
    type: 'timestamptz',
    nullable: true,
    default: () => 'now()',
  })
  releaseAt: Date | null;

  @Column({ name: 'release_on', type: 'date', nullable: true })
  releaseOn: string | null;

  @Column({
    name: 'release_mode',
    type: 'varchar',
    length: 12,
    default: 'ON_LOCK',
  })
  releaseMode: PayslipReleaseMode;

  @Column({ name: 'release_actor_id', type: 'int', nullable: true })
  releaseActorId: number | null;

  @Column({ name: 'issuance_revision', type: 'int', default: 1 })
  issuanceRevision: number;

  @ManyToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'company_id',
    foreignKeyConstraintName: 'FK_published_payslip_company',
  })
  company: Company;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'employee_id',
    foreignKeyConstraintName: 'FK_published_payslip_employee',
  })
  employee: Employee;

  @ManyToOne(() => CompanyUser, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'published_by_company_user_id',
    foreignKeyConstraintName: 'FK_published_payslip_publisher',
  })
  publisher: CompanyUser | null;
}
