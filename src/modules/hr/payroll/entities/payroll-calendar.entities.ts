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

/** Payroll → Setup → Payroll Calendars. Employees are assigned to one. */
@Entity('payroll_calendars')
@Unique('UQ_payroll_calendar_code', ['companyId', 'code'])
@Check('CHK_payroll_calendar_dates', '"end_date" >= "start_date"')
@Check(
  'CHK_payroll_calendar_days',
  '"payment_day" BETWEEN 1 AND 31 AND "cutoff_day" BETWEEN 1 AND 31',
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
export class PayrollPeriod {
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
