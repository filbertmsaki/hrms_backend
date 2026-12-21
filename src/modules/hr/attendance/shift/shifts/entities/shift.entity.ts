import {
  Check,
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { Company } from '../../../../../companies/entities/company.entity';
import { CompanyUser } from '../../../../../companies/entities/company-user.entity';
import { Branch } from '../../../../branches/entities/branch.entity';
import { Department } from '../../../../departments/entities/department.entity';
import { ShiftTypeEnum } from '../enums/shift-type.enum';
import { ShiftStatusEnum } from '../enums/shift-status.enum';
import { ShiftBreak } from '../../shift-breaks/entities/shift-break.entity';
import { ShiftAssignment } from '../../shift-assignments/entities/shift-assignment.entity';
import { ShiftRotationRule } from '../../shift-rotation-rules/entities/shift-rotation-rule.entity';
import { ShiftSchedule } from '../../shift-schedules/entities/shift-schedule.entity';
import { ShiftWorkingInterval } from '../shift-working-intervals';

@Entity('shifts')
@Check(
  'valid_shift_working_interval_configuration',
  'valid_shift_working_intervals(working_intervals)',
)
@Unique('shift_company_identity', ['companyId', 'id'])
@Index('IDX_shifts_company_id', ['companyId'])
@Index('IDX_shifts_branch_id', ['branchId'])
@Index('IDX_shifts_department_id', ['departmentId'])
@Index('IDX_shifts_status', ['status'])
@Index('UQ_shifts_company_code', ['companyId', 'code'], {
  unique: true,
  where: '"deleted_at" IS NULL',
})
@Index('UQ_shifts_company_name', ['companyId', 'name'], {
  unique: true,
  where: '"deleted_at" IS NULL',
})
export class Shift {
  @PrimaryGeneratedColumn({ name: 'id' })
  id: number;

  @Column({ name: 'company_id', type: 'int' })
  companyId: number;

  @Column({ name: 'branch_id', type: 'int', nullable: true })
  branchId: number | null;

  @Column({ name: 'department_id', type: 'int', nullable: true })
  departmentId: number | null;

  @Column({ name: 'name', type: 'varchar', length: 150 })
  name: string;

  @Column({ name: 'code', type: 'varchar', length: 50 })
  code: string;

  @Column({ name: 'description', type: 'text', nullable: true })
  description: string | null;

  @Column({ name: 'shift_type', type: 'enum', enum: ShiftTypeEnum })
  shiftType: ShiftTypeEnum;

  @Column({ name: 'start_time', type: 'time' })
  startTime: string;

  @Column({ name: 'end_time', type: 'time' })
  endTime: string;

  @Column({ name: 'working_intervals', type: 'jsonb', nullable: true })
  workingIntervals: ShiftWorkingInterval[] | null;

  @Column({ name: 'expected_work_minutes', type: 'int', default: 0 })
  expectedWorkMinutes: number;

  @Column({ name: 'minimum_work_minutes', type: 'int', default: 0 })
  minimumWorkMinutes: number;

  @Column({ name: 'half_day_minutes', type: 'int', default: 0 })
  halfDayMinutes: number;

  @Column({ name: 'check_in_before_minutes', type: 'int', nullable: true })
  checkInBeforeMinutes: number | null;

  @Column({ name: 'check_in_after_minutes', type: 'int', nullable: true })
  checkInAfterMinutes: number | null;

  @Column({ name: 'check_out_before_minutes', type: 'int', nullable: true })
  checkOutBeforeMinutes: number | null;

  @Column({ name: 'check_out_after_minutes', type: 'int', nullable: true })
  checkOutAfterMinutes: number | null;

  // Empty attendance rules use the attendance policy; a value overrides it.
  @Column({ name: 'grace_in_minutes', type: 'int', nullable: true })
  graceInMinutes: number | null;

  @Column({ name: 'grace_out_minutes', type: 'int', default: 0 })
  graceOutMinutes: number;

  @Column({ name: 'late_after_minutes', type: 'int', nullable: true })
  lateAfterMinutes: number | null;

  @Column({ name: 'half_day_after_minutes', type: 'int', nullable: true })
  halfDayAfterMinutes: number | null;

  @Column({ name: 'absent_after_minutes', type: 'int', nullable: true })
  absentAfterMinutes: number | null;

  @Column({ name: 'early_leave_after_minutes', type: 'int', default: 0 })
  earlyLeaveAfterMinutes: number;

  @Column({ name: 'is_night_shift', type: 'boolean', default: false })
  isNightShift: boolean;

  @Column({ name: 'crosses_midnight', type: 'boolean', default: false })
  crossesMidnight: boolean;

  @Column({ name: 'allow_overtime', type: 'boolean', nullable: true })
  allowOvertime: boolean | null;

  @Column({ name: 'max_overtime_minutes', type: 'int', nullable: true })
  maxOvertimeMinutes: number | null;

  @Column({ name: 'overtime_start_after_minutes', type: 'int', nullable: true })
  overtimeStartAfterMinutes: number | null;

  @Column({
    name: 'overtime_rate_multiplier',
    type: 'decimal',
    precision: 5,
    scale: 2,
    default: 1,
  })
  overtimeRateMultiplier: string;

  @Column({
    name: 'weekend_multiplier',
    type: 'decimal',
    precision: 5,
    scale: 2,
    default: 1,
  })
  weekendMultiplier: string;

  @Column({
    name: 'holiday_multiplier',
    type: 'decimal',
    precision: 5,
    scale: 2,
    default: 1,
  })
  holidayMultiplier: string;

  @Column({
    name: 'overtime_requires_approval',
    type: 'boolean',
    default: false,
  })
  overtimeRequiresApproval: boolean;

  @Column({ name: 'overtime_auto_calculate', type: 'boolean', default: true })
  overtimeAutoCalculate: boolean;

  @Column({ name: 'requires_checkout', type: 'boolean', default: true })
  requiresCheckout: boolean;

  @Column({ name: 'allow_early_checkin', type: 'boolean', nullable: true })
  allowEarlyCheckin: boolean | null;

  @Column({ name: 'allow_late_checkout', type: 'boolean', nullable: true })
  allowLateCheckout: boolean | null;

  @Column({ name: 'allow_multiple_checkin', type: 'boolean', default: false })
  allowMultipleCheckin: boolean;

  @Column({ name: 'auto_mark_absent', type: 'boolean', nullable: true })
  autoMarkAbsent: boolean | null;

  @Column({ name: 'allow_mobile_attendance', type: 'boolean', default: true })
  allowMobileAttendance: boolean;

  @Column({ name: 'allow_remote_attendance', type: 'boolean', default: false })
  allowRemoteAttendance: boolean;

  @Column({ name: 'require_geofence', type: 'boolean', default: false })
  requireGeofence: boolean;

  @Column({ name: 'require_biometric', type: 'boolean', default: false })
  requireBiometric: boolean;

  @Column({
    name: 'status',
    type: 'enum',
    enum: ShiftStatusEnum,
    default: ShiftStatusEnum.ACTIVE,
  })
  status: ShiftStatusEnum;

  @Column({ name: 'created_by', type: 'int', nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;

  @DeleteDateColumn({ name: 'deleted_at' })
  deletedAt: Date | null;

  @ManyToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'company_id' })
  company: Company;

  @ManyToOne(() => Branch, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'branch_id' })
  branch: Branch | null;

  @ManyToOne(() => Department, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'department_id' })
  department: Department | null;

  @ManyToOne(() => CompanyUser, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'created_by' })
  creator: CompanyUser | null;

  @OneToMany(() => ShiftBreak, (shiftBreak) => shiftBreak.shift)
  breaks: ShiftBreak[];

  @OneToMany(() => ShiftAssignment, (assignment) => assignment.shift)
  assignments: ShiftAssignment[];

  @OneToMany(() => ShiftRotationRule, (rotationRule) => rotationRule.shift)
  rotationRules: ShiftRotationRule[];

  @OneToMany(() => ShiftSchedule, (schedule) => schedule.shift)
  schedules: ShiftSchedule[];

  @OneToMany(() => ShiftSchedule, (schedule) => schedule.overrideShift)
  overrideSchedules: ShiftSchedule[];
}
