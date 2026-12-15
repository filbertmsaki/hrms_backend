import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  TableInheritance,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'workforce_schedule_entries', synchronize: false })
@TableInheritance({ column: { name: 'entry_kind', type: 'text' } })
export abstract class WorkforceScheduleEntry {
  // Historic IDs can be shared by different entry kinds. Use child repositories.
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id', type: 'int' }) companyId: number;
  @Column({ name: 'employee_id', type: 'int' }) employeeId: number;
  @Column({ name: 'schedule_date', type: 'date' }) scheduleDate: string;
  @Column({ name: 'shift_id', type: 'int', nullable: true }) shiftId:
    | number
    | null;
  @Column({ name: 'is_off_day', type: 'boolean', default: false })
  isOffDay: boolean;
  @Column({ name: 'assigned_by', type: 'int', nullable: true }) assignedBy:
    | number
    | null;
  @Column({ type: 'text', nullable: true }) remarks: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
