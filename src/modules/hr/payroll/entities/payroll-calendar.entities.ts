import {
  Check,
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
import {
  PayrollCalendarStatusEnum,
  PayrollFrequencyEnum,
  PayrollPeriodStatusEnum,
} from '../payroll.enums';
import type {
  PayrollDateAdjustment,
  PayrollMonthRule,
  PayrollNonWorkingDayRule,
} from '../services/payroll-period-generator';

/** Payroll → Setup → Payroll Calendars. Employees are assigned to one. */
@Entity('payroll_calendars')
@Unique('UQ_payroll_calendar_code', ['companyId', 'code'])
@Check('CHK_payroll_calendar_dates', '"end_date" >= "start_date"')
@Check(
  'CHK_payroll_calendar_days',
  '"payment_day" BETWEEN 1 AND 31 AND "cutoff_day" BETWEEN 1 AND 31',
)
@Check(
  'CHK_payroll_calendar_non_working_day_rule',
  `"non_working_day_rule" IN ('PREVIOUS_WORKING_DAY', 'NEXT_WORKING_DAY', 'NO_ADJUSTMENT')`,
)
export class PayrollCalendar {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ type: 'varchar', length: 40 })
  code: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({
    type: 'varchar',
    length: 20,
    default: PayrollFrequencyEnum.MONTHLY,
  })
  frequency: PayrollFrequencyEnum;

  @Column({ name: 'start_date', type: 'date' })
  startDate: string;

  @Column({ name: 'end_date', type: 'date' })
  endDate: string;

  @Column({ name: 'payment_day', type: 'smallint' })
  paymentDay: number;

  @Column({ name: 'cutoff_day', type: 'smallint' })
  cutoffDay: number;

  @Column({ name: 'inherit_company_days', default: false })
  inheritCompanyDays: boolean;

  /** Moves payment and cut-off dates that fall on a weekend or holiday. */
  @Column({
    name: 'non_working_day_rule',
    type: 'varchar',
    length: 30,
    default: 'PREVIOUS_WORKING_DAY',
  })
  nonWorkingDayRule: PayrollNonWorkingDayRule;

  /** Recurring per-month payment/cut-off days, e.g. December pays early. */
  @Column({
    name: 'month_rules',
    type: 'jsonb',
    default: () => "'[]'",
  })
  monthRules: PayrollMonthRule[];

  @Column({
    type: 'varchar',
    length: 20,
    default: PayrollCalendarStatusEnum.DRAFT,
  })
  status: PayrollCalendarStatusEnum;

  /** Calendar new enrollments default to. At most one per company. */
  @Column({ name: 'is_default', default: false })
  isDefault: boolean;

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

  @OneToMany(() => PayrollPeriod, (period) => period.calendar)
  periods: PayrollPeriod[];
}

/** One pay period of a calendar, generated from the calendar's dates. */
@Entity('payroll_periods')
@Unique('UQ_payroll_period_sequence', ['calendarId', 'sequence'])
@Unique('UQ_payroll_period_code', ['companyId', 'calendarId', 'code'])
@Index('IDX_payroll_period_company_dates', [
  'companyId',
  'startDate',
  'endDate',
])
@Check('CHK_payroll_period_dates', '"end_date" >= "start_date"')
@Check(
  'CHK_payroll_period_processing_override',
  '"processing_date_override" BETWEEN "cutoff_date" AND "payment_date"',
)
export class PayrollPeriod {
  @Column({ name: 'report_movements', type: 'jsonb', default: () => "'[]'" })
  reportMovements: import('./payroll-run.entity').PayrollMovement[];

  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'calendar_id' })
  calendarId: number;

  @Column({ type: 'smallint' })
  sequence: number;

  /** e.g. 2027-01 */
  @Column({ type: 'varchar', length: 20 })
  code: string;

  /** e.g. January 2027 */
  @Column({ type: 'varchar', length: 60 })
  name: string;

  @Column({ name: 'start_date', type: 'date' })
  startDate: string;

  @Column({ name: 'end_date', type: 'date' })
  endDate: string;

  @Column({ name: 'cutoff_date', type: 'date' })
  cutoffDate: string;

  @Column({ name: 'payment_date', type: 'date' })
  paymentDate: string;

  @Column({ name: 'processing_date_override', type: 'date', nullable: true })
  processingDateOverride: string | null;

  /** Starting days for the batch that generated this period. */
  @Column({ name: 'nominal_payment_day', type: 'smallint', nullable: true })
  nominalPaymentDay: number | null;

  @Column({ name: 'nominal_cutoff_day', type: 'smallint', nullable: true })
  nominalCutoffDay: number | null;

  /** How the dates differ from the starting days, and why. */
  @Column({
    name: 'date_adjustments',
    type: 'jsonb',
    default: () => "'[]'",
  })
  dateAdjustments: PayrollDateAdjustment[];

  /** HR set the dates by hand; recalculation leaves them alone. */
  @Column({ name: 'dates_overridden', default: false })
  datesOverridden: boolean;

  @Column({ name: 'override_reason', type: 'text', nullable: true })
  overrideReason: string | null;

  @Column({
    name: 'overridden_by_company_user_id',
    type: 'int',
    nullable: true,
  })
  overriddenByCompanyUserId: number | null;

  @Column({ name: 'overridden_at', type: 'timestamptz', nullable: true })
  overriddenAt: Date | null;

  @Column({
    type: 'varchar',
    length: 20,
    default: PayrollPeriodStatusEnum.SCHEDULED,
  })
  status: PayrollPeriodStatusEnum;

  /** When the period moved from SCHEDULED to OPEN (Payroll → Activation). */
  @Column({ name: 'opened_at', type: 'timestamptz', nullable: true })
  openedAt: Date | null;

  @Column({ name: 'opened_by_company_user_id', type: 'int', nullable: true })
  openedByCompanyUserId: number | null;

  /** Readiness totals and per-employee results captured when it opened. */
  @Column({ name: 'readiness_snapshot', type: 'jsonb', nullable: true })
  readinessSnapshot: Record<string, unknown> | null;

  @Column({
    name: 'automatic_calculation_attempted_on',
    type: 'date',
    nullable: true,
  })
  automaticCalculationAttemptedOn: string | null;

  @Column({
    name: 'automatic_calculation_error',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  automaticCalculationError: string | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => PayrollCalendar, (calendar) => calendar.periods, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'calendar_id' })
  calendar: PayrollCalendar;
}
