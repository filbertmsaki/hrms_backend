import { ChildEntity, Column, JoinColumn, ManyToOne } from 'typeorm';
import { Company } from '../../../../../companies/entities/company.entity';
import { CompanyUser } from '../../../../../companies/entities/company-user.entity';
import { Employee } from '../../../../employees/entities/employee.entity';
import { Shift } from '../../shifts/entities/shift.entity';
import { AttendanceHoliday } from '../../../holidays/entities/holiday.entity';
import { WorkforceScheduleEntry } from '../../../shared/workforce-schedule-entry.entity';

@ChildEntity('SHIFT_SCHEDULE')
export class ShiftSchedule extends WorkforceScheduleEntry {
  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom: string;

  @Column({ name: 'effective_to', type: 'date', nullable: true })
  effectiveTo: string | null;

  @Column({ name: 'generated_from_rotation', type: 'boolean', default: false })
  generatedFromRotation: boolean;

  @Column({ name: 'override_shift_id', type: 'int', nullable: true })
  overrideShiftId: number | null;

  @Column({ name: 'holiday_id', type: 'int', nullable: true })
  holidayId: number | null;

  @ManyToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'company_id' })
  company: Company;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee: Employee;

  @ManyToOne(() => Shift, (shift) => shift.schedules, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'shift_id' })
  shift: Shift | null;

  @ManyToOne(() => Shift, (shift) => shift.overrideSchedules, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'override_shift_id' })
  overrideShift: Shift | null;

  @ManyToOne(() => AttendanceHoliday, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'holiday_id' })
  holiday: AttendanceHoliday | null;

  @ManyToOne(() => CompanyUser, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'assigned_by' })
  assignedByUser: CompanyUser | null;
}
