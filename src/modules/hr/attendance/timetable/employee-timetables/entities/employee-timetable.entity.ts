import { ChildEntity, Column, JoinColumn, ManyToOne } from 'typeorm';
import { Timetable } from '../../timetables/entities/timetable.entity';
import { EmployeeTimetableStatusEnum } from '../enums/employee-timetable-status.enum';
import { WorkforceAssignmentRow } from '../../../shared/workforce-assignment-row.entity';

@ChildEntity('EMPLOYEE_TIMETABLE')
export class EmployeeTimetable extends WorkforceAssignmentRow {
  declare status: EmployeeTimetableStatusEnum;

  @Column({ name: 'timetable_id', type: 'int' })
  timetableId: number;

  @ManyToOne(() => Timetable, (timetable) => timetable.employeeTimetables, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'timetable_id' })
  timetable: Timetable;
}
