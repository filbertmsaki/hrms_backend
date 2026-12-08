import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import type { FinanceSalaryLine } from './published-payslip.entity';
import type { ApprovalLevelInput } from '../services/enrollment-approval';
import type { PayrollProration } from '../services/payroll-proration';
import type { PayrollRunStage } from '../payroll.enums';

export type PayrollRunApprovalLevel = ApprovalLevelInput & {
  name: PayrollRunStage;
  decision?: { companyUserId: number; at: string; overrideReason?: string };
};

export type PayrollRunResult = {
  employeeId: number;
  enrollmentId: number;
  compensationVersionId: number;
  compensationVersionIds: number[];
  currency: string;
  basicSalary: string;
  proration?: PayrollProration;
  grossSalary: string;
  totalDeductions: string;
  netSalary: string;
  employerContributions: string;
  lines: FinanceSalaryLine[];
  journal: {
    componentCode: string;
    debitAccountId: number;
    creditAccountId: number;
    amount: string;
  }[];
  recoveries: { accountId: number; amount: string }[];
  publishedPayslipId?: number;
};

@Entity('payroll_runs')
@Unique('UQ_rebuilt_payroll_run_period', ['companyId', 'periodId'])
export class PayrollRun {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id', type: 'int' })
  companyId: number;

  @Column({ name: 'period_id', type: 'int' })
  periodId: number;

  @Column({ type: 'varchar', length: 20 })
  status: 'CALCULATED' | 'APPROVED' | 'LOCKED';

  @Column({ type: 'jsonb' })
  results: PayrollRunResult[];

  @Column({ type: 'varchar', length: 64 })
  fingerprint: string;

  /** Delegation in effect when this calculation was prepared. */
  @Column({ name: 'approval_levels', type: 'jsonb', nullable: true })
  approvalLevels: PayrollRunApprovalLevel[] | null;

  @Column({ name: 'prepared_by', type: 'int' })
  preparedBy: number;

  @Column({ name: 'approved_by', type: 'int', nullable: true })
  approvedBy: number | null;

  @Column({ name: 'locked_by', type: 'int', nullable: true })
  lockedBy: number | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

@Entity('employee_payroll_period_inputs')
@Index('IDX_payroll_period_input_employee', [
  'companyId',
  'periodId',
  'employeeId',
])
@Unique('UQ_payroll_period_input_correction_reference', [
  'companyId',
  'employeeId',
  'sourcePeriodId',
  'reference',
])
export class PayrollPeriodInput {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id', type: 'int' })
  companyId: number;

  @Column({ name: 'period_id', type: 'int' })
  periodId: number;

  @Column({ name: 'employee_id', type: 'int' })
  employeeId: number;

  @Column({ name: 'source_period_id', type: 'int', nullable: true })
  sourcePeriodId: number | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  reference: string | null;

  @Column({ name: 'component_code', type: 'varchar', length: 80 })
  componentCode: string;

  @Column({ type: 'decimal', precision: 18, scale: 2 })
  amount: string;

  @Column({ type: 'text' })
  reason: string;

  @Column({ type: 'varchar', length: 20 })
  status: 'DRAFT' | 'APPROVED' | 'CANCELLED';

  @Column({ name: 'requested_by', type: 'int' })
  requestedBy: number;

  @Column({ name: 'approved_by', type: 'int', nullable: true })
  approvedBy: number | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
