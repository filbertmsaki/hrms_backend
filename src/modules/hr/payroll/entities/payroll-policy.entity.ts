import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

/**
 * Payroll → Setup → Payroll Policies. How an employment, attendance or leave
 * event affects pay. Keys and allowed treatments come from
 * PAYROLL_POLICY_CATALOG; one row per key per company.
 */
@Entity('payroll_policies')
@Unique('UQ_payroll_policy_key', ['companyId', 'policyKey'])
export class PayrollPolicy {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'policy_key', type: 'varchar', length: 60 })
  policyKey: string;

  @Column({ type: 'varchar', length: 60 })
  treatment: string;

  /** Treatment-specific values, e.g. { pay_percentage: 50 }. */
  @Column({ type: 'jsonb', nullable: true })
  parameters: Record<string, unknown> | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom: string;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;

  @Column({ name: 'updated_by_company_user_id', type: 'int', nullable: true })
  updatedByCompanyUserId: number | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
