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
import type { StatutoryLine } from '../services/statutory-calculator';
import type { PayrollDeductionApplication } from '../services/employee-deductions.service';
import type { WageAdjustmentSnapshot } from '../services/payroll-wage-adjustments.service';
import type { PayrollArrearsAllocation } from '../services/payroll-arrears.service';

export const payrollMovementTypes = [
  'Transfer',
  'New joiner',
  'Reinstated',
  'Terminated',
  'Salary change',
  'Arrears',
  'Acting allowance',
  'Stopped pay',
  'Disciplinary adjustment',
] as const;

export type PayrollMovementType = (typeof payrollMovementTypes)[number];
export type PayrollMovement = {
  employeeId: number;
  type: PayrollMovementType;
  date: string;
  reason: string;
  reference: string;
  identity?: PayrollReportIdentity;
  componentCode?: string;
  actingPositionSalary?: string;
};

export type PayrollReportGroup = 'ARREARS' | 'ACTING' | 'LOAN' | 'ADVANCE';

export type PayrollReportIdentity = {
  number: string;
  name: string;
  hireDate: string | null;
  exitDate: string | null;
  exitReason: string | null;
  monthlyBasic?: string;
};

export type PayrollReportContext = {
  source: 'CALCULATION' | 'CURRENT_RECORD_BACKFILL';
  company: string;
  calendar: string;
  period: {
    name: string;
    startDate: string;
    endDate: string;
    paymentDate: string;
  };
  previousPeriodId: number | null;
  settings?: Pick<
    ReturnType<
      typeof import('../services/payroll-period-settings').periodSettings
    >,
    'processingDate' | 'financialYear' | 'taxYear'
  > & {
    referenceFormat: string;
    approvalRequired?: boolean;
    carryForwardRules?: import('../payroll.enums').PayrollCarryForwardRules;
  };
  movements: PayrollMovement[];
  excluded: {
    employeeId: number;
    identity: PayrollReportIdentity;
    reason: string;
  }[];
  legacyIdentities?: Record<string, { number: string; name: string }>;
};

export type PayrollRunApprovalLevel = ApprovalLevelInput & {
  name: PayrollRunStage;
  decision?: { companyUserId: number; at: string; overrideReason?: string };
};

export type PayrollRunResult = {
  employeeId: number;
  enrollmentId: number;
  compensationVersionId: number;
  compensationVersionIds: number[];
  gradeVersions?: import('../services/payroll-grade-timeline').PayrollGradeVersionSnapshot[];
  structureVersions?: {
    structureId: number;
    code: string;
    versionNumber: number;
    compensationVersionId: number;
    from: string;
    to: string;
  }[];
  currency: string;
  overtimeSources?: PayrollOvertimeSource[];
  attendancePremiumSources?: { code: string; workDate: string }[];
  attendancePayDays?: PayrollAttendancePayDay[];
  leaveEncashmentIds?: number[];
  leaveAllowanceSources?: {
    requestId: number;
    earningCode: string;
    amount: string;
  }[];
  basicSalary: string;
  proration?: PayrollProration;
  organizationalAllocations?: import('../services/payroll-organization-allocation').PayrollOrganizationAllocation[];
  accountingDimensions?: {
    branch: string | null;
    department: string | null;
    costCentre: string | null;
    branchId?: number | null;
    departmentId?: number | null;
    costCentreId?: number | null;
  };
  grossSalary: string;
  totalDeductions: string;
  netSalary: string;
  wageAdjustment?: WageAdjustmentSnapshot;
  arrears?: PayrollArrearsAllocation[];
  employerContributions: string;
  lines: FinanceSalaryLine[];
  journal: {
    componentCode: string;
    debitAccountId: number;
    creditAccountId: number;
    amount: string;
  }[];
  recoveries: { accountId: number; amount: string }[];
  employeeDeductions?: PayrollDeductionApplication[];
  deferredDeductions?: import('../services/payroll-carry-forward').PayrollDeferredDeduction[];
  rewardAllocations?: Array<{
    inputId: number;
    recipientId: number;
    caseId: number;
    employeeId: number;
    componentCode: string;
    amount: string;
    currency: string;
  }>;
  finalSettlementId?: number;
  publishedPayslipId?: number;
  report?: {
    identity: PayrollReportIdentity;
    taxableIncome: string;
    nonStatutoryPreTax?: string;
    statutory: StatutoryLine[];
    components: Record<
      string,
      {
        order: number;
        group: PayrollReportGroup | null;
        version: number;
        earningRuleId?: number;
      }
    >;
    corrections: {
      code: string;
      amount: string;
      reason: string;
      reference: string | null;
      sourcePeriodId: number | null;
    }[];
  };
};

export type PayrollOvertimeSource = {
  sourcePeriodId: number;
  requestId: number | null;
  workDate: string;
  minutes: number;
  compensationVersionId: number;
  earningCode: string;
  earningRuleId: number | null;
  amount: string;
  nightSupplement?: { earningCode: string; amount: string };
};

export type PayrollAttendancePayDay = {
  date: string;
  basic: string;
  deducted: string;
  leaveRequestId?: number;
  sick?: boolean;
  absenceAllowed: boolean;
  covered: boolean;
  startsAt: string | null;
  endsAt: string | null;
};

@Entity('payroll_runs')
@Unique('UQ_rebuilt_payroll_run_period', ['companyId', 'periodId'])
@Unique('UQ_payroll_run_company_id', ['companyId', 'id'])
export class PayrollRun {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id', type: 'int' })
  companyId: number;

  @Column({ name: 'period_id', type: 'int' })
  periodId: number;

  @Column({ type: 'varchar', length: 20 })
  status: 'CALCULATED' | 'APPROVED' | 'LOCKED' | 'CANCELLED';

  @Column({ type: 'jsonb' })
  results: PayrollRunResult[];

  @Column({ name: 'report_context', type: 'jsonb', nullable: true })
  reportContext: PayrollReportContext | null;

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
  @Column({ name: 'earned_on', type: 'date', nullable: true })
  earnedOn: string | null;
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

  /** Days paid, for components paid per day (per diem). */
  @Column({ type: 'decimal', precision: 6, scale: 2, nullable: true })
  quantity: string | null;

  /** Daily rate the amount was calculated from. */
  @Column({ type: 'decimal', precision: 18, scale: 2, nullable: true })
  rate: string | null;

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
