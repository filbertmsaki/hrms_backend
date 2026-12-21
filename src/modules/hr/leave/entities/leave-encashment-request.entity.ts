import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Company } from '../../../companies/entities/company.entity';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { LeaveBalance } from './leave-balance.entity';
import { LeaveBalanceTransaction } from './leave-balance-transaction.entity';
import { LeaveType } from './leave-type.entity';

@Entity('leave_encashment_requests')
@Index('IDX_leave_encashment_company_status', ['company_id', 'status'])
@Index('IDX_leave_encashment_employee_year', [
  'employee_id',
  'leave_type_id',
  'fiscal_year',
])
export class LeaveEncashmentRequest {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  company_id: number;

  @Column()
  employee_id: number;

  @Column()
  leave_type_id: number;

  @Column()
  leave_balance_id: number;

  @Column({ length: 20 })
  fiscal_year: string;

  @Column({ type: 'decimal', precision: 8, scale: 2 })
  requested_days: string;

  @Column({ type: 'decimal', precision: 8, scale: 2, nullable: true })
  approved_days: string | null;

  @Column({ type: 'decimal', precision: 8, scale: 2 })
  minimum_balance_after_encashment: string;

  @Column({ type: 'text' })
  reason: string;

  @Column({ type: 'varchar', length: 20, default: 'pending' })
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';

  @Column({ type: 'text', nullable: true })
  reviewer_comments: string | null;

  @Column({ type: 'int', nullable: true })
  reviewed_by_company_user_id: number | null;

  @Column({ type: 'int', nullable: true })
  created_by_company_user_id: number | null;

  @Column({ type: 'int', nullable: true, unique: true })
  ledger_transaction_id: number | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  payroll_handoff_reference: string | null;

  /** Legacy: input id from the removed payroll engine (no longer set). */
  @Column({ type: 'int', nullable: true, unique: true })
  payroll_input_id: number | null;

  @Column({ type: 'timestamp', nullable: true })
  payroll_handed_off_at: Date | null;

  @Column({ type: 'int', nullable: true })
  payroll_handed_off_by_company_user_id: number | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  payroll_period_code: string | null;

  @Column({ type: 'int', nullable: true })
  internal_payroll_period_id: number | null;

  @Column({ type: 'varchar', length: 3, nullable: true })
  currency: string | null;

  @Column({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  payable_amount: string | null;

  /**
   * NOT_PAID → IN_PAYROLL (HR recorded the payroll handoff) → PAID when HR
   * records the payment. REVERSED is a legacy state of the removed payroll sync.
   */
  @Column({ type: 'varchar', length: 20, default: 'NOT_PAID' })
  payment_status: 'NOT_PAID' | 'IN_PAYROLL' | 'PAID' | 'FAILED' | 'REVERSED';

  @Column({ type: 'timestamp', nullable: true })
  paid_at: Date | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  payment_reference: string | null;

  /** employee = self-service, hr = filed by HR, rollover = year-end run. */
  @Column({ type: 'varchar', length: 20, default: 'employee' })
  source: 'employee' | 'hr' | 'rollover';

  @Column({ type: 'int', nullable: true })
  rollover_line_id: number | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  salary_basis: 'basic' | 'gross' | null;

  @Column({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  salary_amount: string | null;

  @Column({ type: 'decimal', precision: 8, scale: 2, nullable: true })
  rate_divisor: string | null;

  @Column({ type: 'decimal', precision: 14, scale: 4, nullable: true })
  daily_rate: string | null;

  /** Policy-calculated amount (salary basis ÷ divisor × approved days). */
  @Column({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  calculated_amount: string | null;

  @Column({ type: 'jsonb', nullable: true })
  calculation: Record<string, unknown> | null;

  @Column({ default: false })
  amount_overridden: boolean;

  @Column({ type: 'text', nullable: true })
  override_reason: string | null;

  @Column({ type: 'int', nullable: true })
  overridden_by_company_user_id: number | null;

  @Column({ type: 'int', nullable: true })
  payroll_run_id: number | null;

  @Column({ type: 'int', nullable: true })
  payroll_result_id: number | null;

  /** payroll = confirmed from the paid payroll run; manual = recorded by HR. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  payment_confirmed_via: 'payroll' | 'manual' | null;

  @Column({ type: 'timestamptz', nullable: true })
  payment_synced_at: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  reversed_at: Date | null;

  @Column({ type: 'text', nullable: true })
  reversal_reason: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @Column({ type: 'timestamp', nullable: true })
  reviewed_at: Date | null;

  @ManyToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'company_id' })
  company: Company;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee: Employee;

  @ManyToOne(() => LeaveType, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'leave_type_id' })
  leave_type: LeaveType;

  @ManyToOne(() => LeaveBalance, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'leave_balance_id' })
  leave_balance: LeaveBalance;

  @ManyToOne(() => LeaveBalanceTransaction, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'ledger_transaction_id' })
  ledger_transaction: LeaveBalanceTransaction | null;

  @ManyToOne(() => CompanyUser, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'reviewed_by_company_user_id' })
  reviewer: CompanyUser | null;

  @ManyToOne(() => CompanyUser, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'created_by_company_user_id' })
  created_by: CompanyUser | null;
}
