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
import { EmploymentTypeEnum } from '../../employees/enums/employment-type.enum';
import { Position } from '../../positions/entities/position.entity';
import {
  PayrollFrequencyEnum,
  SalaryComponentBaseEnum,
  SalaryComponentCalculationEnum,
  SalaryStructureStatusEnum,
  StructureLineApplicabilityEnum,
} from '../payroll.enums';
import { SalaryComponent } from './salary-component.entity';
import { SalaryGrade } from './salary-grade.entity';

/**
 * Payroll → Setup → Salary Structures. A versioned template of components an
 * employee receives. Employees are linked by code, so a new approved version
 * applies to everyone on the structure from its effective date.
 */
@Entity('salary_structures')
@Unique('UQ_salary_structure_version', ['companyId', 'code', 'versionNumber'])
@Index('IDX_salary_structure_company_code_status', [
  'companyId',
  'code',
  'status',
])
@Index('IDX_salary_structure_eligible_position', ['eligiblePositionId'], {
  where: '"eligible_position_id" IS NOT NULL',
})
@Check(
  'CHK_salary_structure_basic_range',
  '"minimum_basic" IS NULL OR "maximum_basic" IS NULL OR "minimum_basic" <= "maximum_basic"',
)
@Check(
  'CHK_salary_structure_dates',
  '"effective_to" IS NULL OR "effective_to" >= "effective_from"',
)
export class SalaryStructure {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ type: 'varchar', length: 40 })
  code: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ name: 'version_number', type: 'int', default: 1 })
  versionNumber: number;

  @Column({
    type: 'varchar',
    length: 20,
    default: SalaryStructureStatusEnum.DRAFT,
  })
  status: SalaryStructureStatusEnum;

  @Column({ name: 'salary_grade_id', type: 'int', nullable: true })
  salaryGradeId: number | null;

  /** Who the structure is for, e.g. "Senior officers". */
  @Column({
    name: 'target_employees',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  targetEmployees: string | null;

  @Column({
    name: 'eligible_employment_type',
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  eligibleEmploymentType: EmploymentTypeEnum | null;

  @Column({ name: 'eligible_position_id', type: 'int', nullable: true })
  eligiblePositionId: number | null;

  @ManyToOne(() => Position, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'eligible_position_id',
    foreignKeyConstraintName: 'salary_structures_eligible_position_id_fkey',
  })
  eligiblePosition?: Position | null;

  @Column({
    type: 'varchar',
    length: 20,
    default: PayrollFrequencyEnum.MONTHLY,
  })
  frequency: PayrollFrequencyEnum;

  @Column({ type: 'varchar', length: 3, default: 'TZS' })
  currency: string;

  @Column({
    name: 'minimum_basic',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
  })
  minimumBasic: string | null;

  @Column({
    name: 'maximum_basic',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
  })
  maximumBasic: string | null;

  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom: string;

  @Column({ name: 'effective_to', type: 'date', nullable: true })
  effectiveTo: string | null;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ name: 'change_reason', type: 'text', nullable: true })
  changeReason: string | null;

  @Column({ name: 'created_by_company_user_id', type: 'int', nullable: true })
  createdByCompanyUserId: number | null;

  @Column({
    name: 'submitted_by_company_user_id',
    type: 'int',
    nullable: true,
  })
  submittedByCompanyUserId: number | null;

  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt: Date | null;

  @Column({
    name: 'approved_by_company_user_id',
    type: 'int',
    nullable: true,
  })
  approvedByCompanyUserId: number | null;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt: Date | null;

  @Column({ name: 'rejection_reason', type: 'text', nullable: true })
  rejectionReason: string | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => SalaryGrade, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'salary_grade_id' })
  salaryGrade: SalaryGrade | null;

  @OneToMany(() => SalaryStructureLine, (line) => line.structure)
  lines: SalaryStructureLine[];
}

/** One component in a structure, with its default calculation. */
@Entity('salary_structure_lines')
@Unique('UQ_salary_structure_line_component', ['structureId', 'componentId'])
@Check(
  'CHK_salary_structure_line_values',
  '("amount" IS NULL OR "amount" >= 0) AND ("percentage" IS NULL OR "percentage" BETWEEN 0 AND 1000)',
)
export class SalaryStructureLine {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'structure_id' })
  structureId: number;

  @Column({ name: 'component_id' })
  componentId: number;

  @Column({ name: 'calculation_method', type: 'varchar', length: 30 })
  calculationMethod: SalaryComponentCalculationEnum;

  @Column({
    name: 'calculation_base',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  calculationBase: SalaryComponentBaseEnum | null;

  @Column({ type: 'numeric', precision: 18, scale: 2, nullable: true })
  amount: string | null;

  @Column({ type: 'numeric', precision: 9, scale: 4, nullable: true })
  percentage: string | null;

  @Column({
    type: 'varchar',
    length: 20,
    default: StructureLineApplicabilityEnum.ALWAYS,
  })
  applicability: StructureLineApplicabilityEnum;

  @Column({
    name: 'applicable_employment_type',
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  applicableEmploymentType: EmploymentTypeEnum | null;

  @Column({ name: 'display_order', type: 'int', default: 100 })
  displayOrder: number;

  @ManyToOne(() => SalaryStructure, (structure) => structure.lines, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'structure_id' })
  structure: SalaryStructure;

  @ManyToOne(() => SalaryComponent, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'component_id' })
  component: SalaryComponent;
}
