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

export const BUSINESS_TRIP_ACTIVITY_TYPE = 'BUSINESS_TRIP';
export const OfficialDutyType = {
  BUSINESS_TRIP: BUSINESS_TRIP_ACTIVITY_TYPE,
  FIELD_VISIT: 'FIELD_VISIT',
  TRAINING: 'TRAINING',
  CONFERENCE: 'CONFERENCE',
} as const;
export type OfficialDutyType =
  (typeof OfficialDutyType)[keyof typeof OfficialDutyType];

// Keep the existing table and IDs for older clients and field visit references.
@Entity('attendance_business_trips')
@Index('IDX_attendance_business_trips_company_id', ['companyId'])
@Index('IDX_attendance_business_trips_employee_id', ['employeeId'])
@Index('IDX_attendance_business_trips_status', ['status'])
@Index('IDX_attendance_business_trips_date_range', ['startDate', 'endDate'])
export class OfficialDutyAssignment {
  @PrimaryGeneratedColumn({ name: 'id' })
  id: number;

  @Column({ name: 'company_id', type: 'int' })
  companyId: number;

  @Column({ name: 'employee_id', type: 'int' })
  employeeId: number;

  @Column({
    name: 'activity_type',
    type: 'varchar',
    length: 50,
    default: BUSINESS_TRIP_ACTIVITY_TYPE,
  })
  activityType: string;

  @Column({ type: 'varchar', length: 250, nullable: true })
  location: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  organizer: string | null;

  @Column({ name: 'field_start_at', type: 'timestamptz', nullable: true })
  fieldStartAt: Date | null;

  @Column({ name: 'field_end_at', type: 'timestamptz', nullable: true })
  fieldEndAt: Date | null;

  @Column({ name: 'field_managed', type: 'boolean', default: false })
  fieldManaged: boolean;

  fieldPlan?: { id: number; status: string };

  @Column({ name: 'start_date', type: 'date' })
  startDate: string;

  @Column({ name: 'end_date', type: 'date' })
  endDate: string;

  @Column({ name: 'reason', type: 'text', nullable: true })
  reason: string | null;

  @Column({ name: 'status', type: 'varchar', length: 30, default: 'approved' })
  status: string;

  @Column({ name: 'approved_by_company_user_id', type: 'int', nullable: true })
  approvedByCompanyUserId: number | null;

  @Column({ name: 'metadata', type: 'json', nullable: true })
  metadata: Record<string, unknown> | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;

  @ManyToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'company_id' })
  company: Company;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee: Employee;

  @ManyToOne(() => CompanyUser, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'approved_by_company_user_id' })
  approvedByCompanyUser: CompanyUser | null;
}
