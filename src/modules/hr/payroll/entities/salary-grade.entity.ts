import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { PayrollRecordStatusEnum } from '../payroll.enums';

/**
 * Payroll → Setup → Salary Grades. A grade is the permitted salary band for
 * a position, not the employee's actual salary.
 */
@Entity('salary_grades')
@Unique('UQ_salary_grade_code', ['companyId', 'code'])
@Check(
  'CHK_salary_grade_band',
  '"minimum_amount" >= 0 AND "minimum_amount" <= "midpoint_amount" AND "midpoint_amount" <= "maximum_amount"',
)
export class SalaryGrade {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ type: 'varchar', length: 20 })
  code: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ type: 'varchar', length: 3, default: 'TZS' })
  currency: string;

  @Column({ name: 'minimum_amount', type: 'numeric', precision: 18, scale: 2 })
  minimumAmount: string;

  @Column({
    name: 'midpoint_amount',
    type: 'numeric',
    precision: 18,
    scale: 2,
  })
  midpointAmount: string;

  @Column({ name: 'maximum_amount', type: 'numeric', precision: 18, scale: 2 })
  maximumAmount: string;

  @Column({ name: 'sort_order', type: 'int', default: 100 })
  sortOrder: number;

  @Column({
    type: 'varchar',
    length: 20,
    default: PayrollRecordStatusEnum.ACTIVE,
  })
  status: PayrollRecordStatusEnum;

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
