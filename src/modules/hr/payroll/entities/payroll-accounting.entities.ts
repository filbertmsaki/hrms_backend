import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import {
  GlAccountTypeEnum,
  PayrollPostingEventEnum,
  PayrollRecordStatusEnum,
} from '../payroll.enums';
import { SalaryComponent } from './salary-component.entity';

/** General ledger accounts payroll posts to (Salary Expense, PAYE Payable…). */
@Entity('payroll_gl_accounts')
@Unique('UQ_payroll_gl_account_code', ['companyId', 'code'])
export class PayrollGlAccount {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ type: 'varchar', length: 40 })
  code: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ name: 'account_type', type: 'varchar', length: 20 })
  accountType: GlAccountTypeEnum;

  @Column({
    type: 'varchar',
    length: 20,
    default: PayrollRecordStatusEnum.ACTIVE,
  })
  status: PayrollRecordStatusEnum;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

/**
 * Payroll → Setup → Accounting & Approvals. Debit/credit accounts for each
 * salary component, and for the net salary payment.
 */
@Entity('payroll_accounting_mappings')
@Index(
  'UQ_payroll_accounting_mapping_component',
  ['companyId', 'componentId'],
  {
    unique: true,
    where: '"component_id" IS NOT NULL',
  },
)
@Index('UQ_payroll_accounting_mapping_event', ['companyId', 'postingEvent'], {
  unique: true,
  where: `"posting_event" <> 'COMPONENT'`,
})
@Check(
  'CHK_payroll_accounting_mapping_target',
  `("posting_event" = 'COMPONENT') = ("component_id" IS NOT NULL)`,
)
@Check(
  'CHK_payroll_accounting_mapping_accounts',
  '"debit_account_id" <> "credit_account_id"',
)
export class PayrollAccountingMapping {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({
    name: 'posting_event',
    type: 'varchar',
    length: 30,
    default: PayrollPostingEventEnum.COMPONENT,
  })
  postingEvent: PayrollPostingEventEnum;

  @Column({ name: 'component_id', type: 'int', nullable: true })
  componentId: number | null;

  @Column({ name: 'debit_account_id' })
  debitAccountId: number;

  @Column({ name: 'credit_account_id' })
  creditAccountId: number;

  @Column({ name: 'updated_by_company_user_id', type: 'int', nullable: true })
  updatedByCompanyUserId: number | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => SalaryComponent, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'component_id' })
  component: SalaryComponent | null;

  @ManyToOne(() => PayrollGlAccount, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'debit_account_id' })
  debitAccount: PayrollGlAccount;

  @ManyToOne(() => PayrollGlAccount, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'credit_account_id' })
  creditAccount: PayrollGlAccount;
}
