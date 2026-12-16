import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import type { BenefitValuationEvidence } from '../benefit-valuation';

export type EmployeePayrollComponentSection =
  | 'EARNING'
  | 'DEDUCTION'
  | 'BENEFIT'
  | 'EXTERNAL_LOAN';

@Entity('employee_payroll_component_changes')
@Index('IDX_payroll_component_changes_employee', [
  'companyId',
  'employeeId',
  'componentCode',
  'effectiveFrom',
])
export class EmployeePayrollComponentChange {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id', type: 'int' })
  companyId: number;

  @Column({ name: 'employee_id', type: 'int' })
  employeeId: number;

  @Column({ name: 'component_code', type: 'varchar', length: 40 })
  componentCode: string;

  @Column({ type: 'varchar', length: 20 })
  section: EmployeePayrollComponentSection;

  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom: string;

  @Column({ name: 'effective_to', type: 'date', nullable: true })
  effectiveTo: string | null;

  @Column({ type: 'numeric', precision: 18, scale: 2, nullable: true })
  amount: string | null;

  @Column({ name: 'valuation_evidence', type: 'jsonb', nullable: true })
  valuationEvidence: BenefitValuationEvidence | null;

  @Column({ type: 'numeric', precision: 9, scale: 4, nullable: true })
  rate: string | null;

  @Column({ type: 'boolean', default: false })
  stopped: boolean;

  @Column({ type: 'varchar', length: 150, nullable: true })
  provider: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  reference: string | null;

  @Column({ name: 'document_id', type: 'int', nullable: true })
  documentId: number | null;

  @Column({ name: 'previous_id', type: 'int', nullable: true })
  previousId: number | null;

  @Column({ type: 'text' })
  reason: string;

  @Column({ type: 'varchar', length: 20 })
  status: 'DRAFT' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

  @Column({ name: 'decision_reason', type: 'text', nullable: true })
  decisionReason: string | null;

  @Column({ name: 'requested_by', type: 'int' })
  requestedBy: number;

  @Column({ name: 'decided_by', type: 'int', nullable: true })
  decidedBy: number | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
