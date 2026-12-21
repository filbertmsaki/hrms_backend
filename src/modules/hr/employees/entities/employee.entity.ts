import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  OneToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { Company } from '../../../companies/entities/company.entity';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { Branch } from '../../branches/entities/branch.entity';
import { CostCenter } from '../../cost-centers/entities/cost-center.entity';
import { Department } from '../../departments/entities/department.entity';
import { EmploymentContractType } from '../../contracts/entities/employment-contract.entity';
import { EmployeeGrade } from '../../grades/entities/employee-grade.entity';
import { EmployeeConfirmationStatusEnum } from '../enums/employee-confirmation-status.enum';
import { Position } from '../../positions/entities/position.entity';
import { EmploymentStatusEnum } from '../enums/employment-status.enum';
import { EmploymentTypeEnum } from '../enums/employment-type.enum';
import { EmployeeAddress } from './employee-address.entity';
import { EmployeeBankAccount } from './employee-bank-account.entity';
import { EmployeeContact } from './employee-contact.entity';
import { EmployeeDepartment } from './employee-department.entity';
import { EmployeeDocument } from './employee-document.entity';
import { EmployeePosition } from './employee-position.entity';
import { EmployeeExperience } from './employee-experience.entity';
import { EmployeeIdentification } from './employee-identification.entity';
import { EmployeeAcademicQualification } from './employee-academic-qualification.entity';
import { EmployeeProfessionalQualification } from './employee-professional-qualification.entity';
import { EmployeeRelative } from './employee-relative.entity';
import { ProfileImageSourceEnum } from '../enums/profile-image-source.enum';
import { DefaultAvatar } from '../../default-avatars/entities/default-avatar.entity';
import {
  EmployeeCategory,
  WorkingArrangement,
} from '../../shared/employment-classification';

// NAMING CONVENTION: This entity uses snake_case TypeScript property names that map
// directly to snake_case DB columns (no explicit @Column({ name }) mapping needed).
// Newer entities (Shift, AttendanceDailySummary, AccessGroup, etc.) use camelCase
// properties with explicit @Column({ name: 'snake_case' }) mappings. Both patterns
// work correctly with TypeORM. New entities should follow the camelCase pattern.
@Entity('employees')
@Check(
  'CHK_employee_proposed_contract_type',
  `"proposed_contract_type" IN ('PERMANENT', 'FIXED_TERM', 'SPECIFIC_TASK')`,
)
@Index('IDX_employee_company', ['company_id'])
@Index('workforce_employee_company_identity', ['company_id', 'id'], {
  unique: true,
})
@Index('IDX_employee_employee_no', ['employee_no'])
@Index('UQ_employee_external_payroll_number', { synchronize: false })
@Index('IDX_employee_employment_status', ['employment_status'])
@Index('IDX_employee_company_category', ['company_id', 'employee_category'])
@Index('IDX_employee_company_working_arrangement', [
  'company_id',
  'working_arrangement',
])
@Index('IDX_employee_primary_branch', ['primary_branch_id'])
@Index('IDX_employee_primary_department', ['primary_department_id'])
@Index('IDX_employee_primary_position', ['primary_position_id'])
@Index('IDX_employee_reports_to', ['reports_to'])
@Unique('UQ_employee_company_employee_no', ['company_id', 'employee_no'])
@Unique('UQ_employee_company_user', ['company_user_id'])
export class Employee {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  company_id: number;

  @Column({ type: 'int', nullable: true })
  company_user_id: number | null;

  @Column({ length: 50 })
  employee_no: string;

  @Column({ type: 'varchar', length: 60, nullable: true })
  payroll_external_number: string | null;

  @Column({ length: 100 })
  first_name: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  middle_name: string | null;

  @Column({ length: 100 })
  last_name: string;

  @Column({ type: 'varchar', length: 302, nullable: true })
  preferred_name: string | null;

  @Column({ type: 'varchar', length: 20 })
  gender: string;

  @Column({ type: 'date', nullable: true })
  date_of_birth: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  marital_status: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  nationality: string | null;

  @Column({ type: 'text', nullable: true })
  profile_photo_url: string | null;

  @Column({
    type: 'enum',
    enum: ProfileImageSourceEnum,
    nullable: true,
  })
  profile_image_source: ProfileImageSourceEnum | null;

  @Column({ type: 'int', nullable: true })
  default_avatar_id: number | null;

  @Column({ type: 'int', nullable: true })
  primary_branch_id: number | null;

  @Column({ type: 'int', nullable: true })
  primary_department_id: number | null;

  @Column({ type: 'int', nullable: true })
  primary_position_id: number | null;

  @Column({ type: 'int', nullable: true })
  grade_id: number | null;

  @Column({ type: 'int', nullable: true })
  cost_center_id: number | null;

  @Column({
    type: 'enum',
    enum: EmploymentStatusEnum,
    default: EmploymentStatusEnum.ONBOARDING,
  })
  employment_status: EmploymentStatusEnum;

  @Column({
    type: 'enum',
    enum: EmploymentTypeEnum,
    default: EmploymentTypeEnum.FULL_TIME,
  })
  employment_type: EmploymentTypeEnum;

  @Column({ type: 'varchar', length: 32, nullable: true })
  employee_category: EmployeeCategory | null;

  @Column({ type: 'varchar', length: 16, nullable: true })
  working_arrangement: WorkingArrangement | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  proposed_contract_type: EmploymentContractType | null;

  @Column({ type: 'date', nullable: true })
  hire_date: string | null;

  // Null keeps policy-based probation for employees without a registration choice.
  @Column({ type: 'boolean', nullable: true })
  probation_required: boolean | null;

  @Column({ type: 'date', nullable: true })
  probation_start_date: string | null;

  @Column({ type: 'date', nullable: true })
  probation_end_date: string | null;

  @Column({ type: 'date', nullable: true })
  confirmation_due_date: string | null;

  @Column({ type: 'date', nullable: true })
  confirmation_date: string | null;

  @Column({
    type: 'varchar',
    length: 40,
    default: EmployeeConfirmationStatusEnum.NOT_APPLICABLE,
  })
  confirmation_status: EmployeeConfirmationStatusEnum;

  @Column({ type: 'int', nullable: true })
  confirmed_by_company_user_id: number | null;

  @Column({ type: 'text', nullable: true })
  confirmation_notes: string | null;

  @Column({ type: 'date', nullable: true })
  exit_date: string | null;

  // From this date the employee is exempt from attendance tracking: days
  // without punches are NOT_TRACKED instead of ABSENT, and no alerts are sent.
  @Column({ type: 'date', nullable: true })
  attendance_exempt_from: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  attendance_exempt_reason: string | null;

  @Column({ type: 'int', nullable: true })
  reports_to: number | null;

  @Column({ type: 'text', nullable: true })
  exit_reason: string | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ type: 'json', nullable: true })
  metadata: Record<string, unknown> | null;

  @Column({ type: 'timestamptz', nullable: true })
  status_changed_at: Date | null;

  @Column({ type: 'int', nullable: true })
  status_changed_by_company_user_id: number | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @OneToOne(() => CompanyUser, (companyUser) => companyUser.employee, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'company_user_id' })
  company_user: CompanyUser | null;

  @ManyToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'company_id' })
  company: Company;

  @ManyToOne(() => Branch, (branch) => branch.primary_employees, {
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'primary_branch_id' })
  primary_branch: Branch | null;

  @ManyToOne(() => Department, (department) => department.primary_employees, {
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'primary_department_id' })
  primary_department: Department | null;

  @ManyToOne(() => Position, (position) => position.primary_employees, {
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'primary_position_id' })
  primary_position: Position | null;

  @ManyToOne(() => EmployeeGrade, (grade) => grade.employees, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'grade_id' })
  grade: EmployeeGrade | null;

  @ManyToOne(() => CostCenter, (costCenter) => costCenter.employees, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'cost_center_id' })
  cost_center: CostCenter | null;

  @ManyToOne(() => DefaultAvatar, (defaultAvatar) => defaultAvatar.employees, {
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'default_avatar_id' })
  default_avatar: DefaultAvatar | null;

  @ManyToOne(() => Employee, (employee) => employee.direct_reports, {
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'reports_to' })
  manager: Employee | null;

  @ManyToOne(() => CompanyUser, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'confirmed_by_company_user_id' })
  confirmed_by: CompanyUser | null;

  @ManyToOne(() => CompanyUser, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'status_changed_by_company_user_id' })
  status_changed_by: CompanyUser | null;

  @OneToMany(() => Employee, (employee) => employee.manager)
  direct_reports: Employee[];

  @OneToMany(
    () => EmployeeDepartment,
    (employeeDepartment) => employeeDepartment.employee,
    {
      cascade: true,
    },
  )
  department_assignments: EmployeeDepartment[];

  @OneToMany(
    () => EmployeePosition,
    (employeePosition) => employeePosition.employee,
    {
      cascade: true,
    },
  )
  position_assignments: EmployeePosition[];

  @OneToMany(
    () => EmployeeContact,
    (employeeContact) => employeeContact.employee,
    {
      cascade: true,
    },
  )
  contacts: EmployeeContact[];

  @OneToMany(
    () => EmployeeAddress,
    (employeeAddress) => employeeAddress.employee,
    {
      cascade: true,
    },
  )
  addresses: EmployeeAddress[];

  @OneToMany(
    () => EmployeeRelative,
    (employeeRelative) => employeeRelative.employee,
    {
      cascade: true,
    },
  )
  relatives: EmployeeRelative[];

  @OneToMany(
    () => EmployeeIdentification,
    (employeeIdentification) => employeeIdentification.employee,
    {
      cascade: true,
    },
  )
  identifications: EmployeeIdentification[];

  @OneToMany(
    () => EmployeeBankAccount,
    (employeeBankAccount) => employeeBankAccount.employee,
    {
      cascade: true,
    },
  )
  bank_accounts: EmployeeBankAccount[];

  @OneToMany(
    () => EmployeeDocument,
    (employeeDocument) => employeeDocument.employee,
    {
      cascade: true,
    },
  )
  documents: EmployeeDocument[];

  @OneToMany(
    () => EmployeeAcademicQualification,
    (academicQualification) => academicQualification.employee,
    {
      cascade: true,
    },
  )
  academic_qualifications: EmployeeAcademicQualification[];

  @OneToMany(
    () => EmployeeProfessionalQualification,
    (professionalQualification) => professionalQualification.employee,
    {
      cascade: true,
    },
  )
  professional_qualifications: EmployeeProfessionalQualification[];

  @OneToMany(
    () => EmployeeExperience,
    (experienceDetail) => experienceDetail.employee,
    {
      cascade: true,
    },
  )
  experience_details: EmployeeExperience[];
}
