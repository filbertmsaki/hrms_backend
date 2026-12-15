import { ChildEntity, Column } from 'typeorm';
import { WorkforceScheduleEntry } from '../../shared/workforce-schedule-entry.entity';

@ChildEntity('PUBLISHED_EMPLOYEE_SCHEDULE')
export class EmployeeWorkSchedule extends WorkforceScheduleEntry {
  @Column({ name: 'timetable_id', type: 'int', nullable: true }) timetableId:
    | number
    | null;
  @Column({
    name: 'timetable_day_shift_option_id',
    type: 'int',
    nullable: true,
  })
  timetableDayShiftOptionId: number | null;
  @Column({ type: 'varchar', length: 16, default: 'DRAFT' }) status:
    | 'DRAFT'
    | 'PUBLISHED';
  @Column({ type: 'varchar', length: 32, default: 'MANUAL' }) source: string;
  @Column({ name: 'published_by', type: 'int', nullable: true }) publishedBy:
    | number
    | null;
  @Column({ name: 'published_at', type: 'timestamptz', nullable: true })
  publishedAt: Date | null;
}
