import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Employee } from './employee.entity';
import { EmployeeDocument } from './employee-document.entity';

@Entity('employee_relatives')
@Index('IDX_employee_relative_employee', ['employee_id'])
@Index('IDX_employee_relative_emergency', ['is_emergency_contact'])
@Index('UQ_employee_relative_primary_kin', ['employee_id'], {
  unique: true,
  where: 'archived_at IS NULL AND is_primary_next_of_kin',
})
@Index(
  'UQ_employee_relative_emergency_priority',
  ['employee_id', 'emergency_priority'],
  {
    unique: true,
    where: 'archived_at IS NULL AND emergency_priority IS NOT NULL',
  },
)
@Check(
  'CHK_employee_relative_primary_kin',
  'NOT is_primary_next_of_kin OR is_next_of_kin',
)
@Check(
  'CHK_employee_relative_priority',
  'emergency_priority IS NULL OR (is_emergency_contact AND emergency_priority > 0)',
)
export class EmployeeRelative {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  employee_id: number;

  @Column({ type: 'varchar', length: 150 })
  full_name: string;

  @Column({ type: 'varchar', length: 100 })
  relationship: string;

  @Column({ type: 'varchar', length: 30, nullable: true })
  phone: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  email: string | null;

  @Column({ type: 'text', nullable: true })
  address: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  occupation: string | null;

  @Column({ default: false })
  is_emergency_contact: boolean;

  @Column({ default: false })
  is_primary: boolean;

  @Column({ default: true })
  is_relative: boolean;

  @Column({ default: false })
  is_next_of_kin: boolean;

  @Column({ default: false })
  is_primary_next_of_kin: boolean;

  @Column({ type: 'int', nullable: true })
  emergency_priority: number | null;

  @Column({ type: 'timestamp', nullable: true })
  archived_at: Date | null;

  @Column({ default: false })
  review_required: boolean;

  @Column({ type: 'int', default: 1 })
  record_version: number;

  @Column({ type: 'varchar', length: 30, nullable: true })
  alternative_phone: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  gender: string | null;

  @Column({ type: 'date', nullable: true })
  date_of_birth: string | null;

  @Column({ type: 'text', nullable: true })
  national_id_ciphertext: string | null;

  @Column({ type: 'int', nullable: true })
  supporting_document_id: number | null;

  @ManyToOne(() => EmployeeDocument, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'supporting_document_id',
    foreignKeyConstraintName: 'FK_employee_relative_support_document',
  })
  supporting_document?: EmployeeDocument | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @ManyToOne(() => Employee, (employee) => employee.relatives, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'employee_id' })
  employee: Employee;
}
