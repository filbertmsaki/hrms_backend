import {
  Column,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

export enum EmployeeTaxResidency {
  RESIDENT = 'RESIDENT',
  NON_RESIDENT = 'NON_RESIDENT',
}

export enum EmployeeTaxCategory {
  PRIMARY_EMPLOYMENT = 'PRIMARY_EMPLOYMENT',
  SECONDARY_EMPLOYMENT = 'SECONDARY_EMPLOYMENT',
}

@Entity('employee_tax_details')
@Unique('UQ_employee_tax_details_start', [
  'companyId',
  'employeeId',
  'effectiveFrom',
])
export class EmployeeTaxDetails {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'employee_id' })
  employeeId: number;

  @Column({ name: 'tax_residency_code', type: 'varchar', length: 40 })
  taxResidencyCode: string;

  @Column({ name: 'employment_tax_category', type: 'varchar', length: 60 })
  employmentTaxCategory: string;

  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom: string;

  @Column({ name: 'effective_to', type: 'date', nullable: true })
  effectiveTo: string | null;

  @Column({ name: 'updated_by_company_user_id', type: 'int', nullable: true })
  updatedByCompanyUserId: number | null;

  @VersionColumn()
  version: number;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
