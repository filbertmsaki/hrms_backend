import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import {
  PayrollRecordStatusEnum,
  SalaryComponentBaseEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryComponentFrequencyEnum,
} from '../payroll.enums';
import type { PayrollReportGroup } from './payroll-run.entity';
import type { EarningAttendanceMetric } from '../earning-attendance-source';
import type { BenefitValuationKind } from '../benefit-valuation';

/** Extra parameters some calculation methods need. */
export type SalaryComponentCalculationConfig = {
  /** HOURLY_FORMULA: overtime multiplier, e.g. 1.5. */
  hourly_multiplier?: string | null;
  /** HOURLY_FORMULA: monthly hours used to derive the hourly rate. */
  monthly_hours_divisor?: string | null;
  /** DAILY_RATE: fixed daily amount. */
  daily_rate?: string | null;
  /** POLICY_BASED: the payroll or benefit policy key that drives it. */
  policy_key?: string | null;
  /** FORMULA: decimal expression using other earning codes in brackets. */
  formula?: string | null;
  attendance_metric?: EarningAttendanceMetric | null;
  leave_type_code?: string | null;
  annual_amount?: string | null;
  benefit_valuation?: BenefitValuationKind | null;
  period_input_source?: string | null;
};

/**
 * Payroll → Setup → Salary Components. A single company-wide library; salary
 * structures reference these instead of creating components per employee.
 */
@Entity('salary_components')
@Unique('UQ_salary_component_code', ['companyId', 'code'])
@Index('IDX_salary_component_company_category', ['companyId', 'category'])
@Check(
  'CHK_salary_component_percentage',
  '"default_percentage" IS NULL OR "default_percentage" BETWEEN 0 AND 1000',
)
@Check(
  'CHK_salary_component_amount',
  '"default_amount" IS NULL OR "default_amount" >= 0',
)
export class SalaryComponent {
  /** Effective rule selected for this calculation. */
  earningRuleId?: number;
  approvedEarningIsFuture?: true;

  @Column({
    name: 'initial_earning_review_required',
    type: 'boolean',
    default: false,
  })
  initialEarningReviewRequired: boolean;

  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ type: 'varchar', length: 40 })
  code: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ type: 'varchar', length: 30 })
  category: SalaryComponentCategoryEnum;

  @Column({ name: 'report_group', type: 'varchar', length: 12, nullable: true })
  reportGroup: PayrollReportGroup | null;

  @Column({ name: 'calculation_method', type: 'varchar', length: 30 })
  calculationMethod: SalaryComponentCalculationEnum;

  /** What PERCENTAGE / HOURLY_FORMULA components are calculated from. */
  @Column({
    name: 'calculation_base',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  calculationBase: SalaryComponentBaseEnum | null;

  @Column({
    name: 'default_amount',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
  })
  defaultAmount: string | null;

  @Column({
    name: 'default_percentage',
    type: 'numeric',
    precision: 9,
    scale: 4,
    nullable: true,
  })
  defaultPercentage: string | null;

  @Column({ name: 'calculation_config', type: 'jsonb', nullable: true })
  calculationConfig: SalaryComponentCalculationConfig | null;

  @Column({
    type: 'varchar',
    length: 20,
    default: SalaryComponentFrequencyEnum.MONTHLY,
  })
  frequency: SalaryComponentFrequencyEnum;

  /** Statutory scheme this component carries (PAYE, NSSF…), if any. */
  @Column({
    name: 'statutory_scheme_code',
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  statutorySchemeCode: string | null;

  @Column({ name: 'include_in_gross', default: false })
  includeInGross: boolean;

  @Column({ name: 'include_in_paye', default: false })
  includeInPaye: boolean;

  @Column({ name: 'include_in_pension', default: false })
  includeInPension: boolean;

  @Column({ name: 'include_in_sdl', default: false })
  includeInSdl: boolean;

  @Column({ name: 'include_in_wcf', default: false })
  includeInWcf: boolean;

  @Column({ name: 'include_in_consolidated_salary', default: false })
  includeInConsolidatedSalary: boolean;

  /** Authorized users may set an employee-specific amount or rate. */
  @Column({ name: 'allow_employee_override', default: false })
  allowEmployeeOverride: boolean;

  @Column({ name: 'prorate', default: false })
  prorate: boolean;

  @Column({ name: 'show_on_payslip', default: true })
  showOnPayslip: boolean;

  /**
   * Required when an earning is excluded from PAYE, pension, SDL or WCF:
   * the legal basis for the exemption.
   */
  @Column({ name: 'statutory_treatment_note', type: 'text', nullable: true })
  statutoryTreatmentNote: string | null;

  /** Seeded system components: code, category and statutory flags locked. */
  @Column({ name: 'is_system', default: false })
  isSystem: boolean;

  @Column({
    type: 'varchar',
    length: 20,
    default: PayrollRecordStatusEnum.ACTIVE,
  })
  status: PayrollRecordStatusEnum;

  @Column({ name: 'display_order', type: 'int', default: 100 })
  displayOrder: number;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ name: 'created_by_company_user_id', type: 'int', nullable: true })
  createdByCompanyUserId: number | null;

  @Column({ name: 'updated_by_company_user_id', type: 'int', nullable: true })
  updatedByCompanyUserId: number | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
