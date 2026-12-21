import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { SalaryComponent } from './salary-component.entity';

export const earningRuleFields = [
  'name',
  'reportGroup',
  'calculationMethod',
  'calculationBase',
  'defaultAmount',
  'defaultPercentage',
  'calculationConfig',
  'frequency',
  'statutorySchemeCode',
  'includeInGross',
  'includeInPaye',
  'includeInPension',
  'includeInSdl',
  'includeInWcf',
  'includeInConsolidatedSalary',
  'allowEmployeeOverride',
  'prorate',
  'showOnPayslip',
  'statutoryTreatmentNote',
  'displayOrder',
  'description',
] as const satisfies (keyof SalaryComponent)[];

export type EarningRuleSettings = Pick<
  SalaryComponent,
  (typeof earningRuleFields)[number]
>;

@Entity('payroll_earning_rules')
export class PayrollEarningRule {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'component_id' })
  componentId: number;

  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom: string;

  @Column({ type: 'varchar', length: 12 })
  status: 'PENDING' | 'APPROVED' | 'REJECTED';

  @Column({ type: 'jsonb' })
  settings: EarningRuleSettings;

  @Column({ name: 'prepared_by', type: 'integer', nullable: true })
  preparedBy: number | null;

  @Column({ name: 'reviewed_by', type: 'integer', nullable: true })
  reviewedBy: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
