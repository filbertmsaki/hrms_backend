import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  TableInheritance,
  UpdateDateColumn,
} from 'typeorm';
import { Company } from '../../../companies/entities/company.entity';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { Employee } from '../../employees/entities/employee.entity';
import type { ShiftAssignmentStatusEnum } from '../shift/shift-assignments/enums/shift-assignment-status.enum';
import type { EmployeeTimetableStatusEnum } from '../timetable/employee-timetables/enums/employee-timetable-status.enum';

@Entity({ name: 'workforce_assignments', synchronize: false })
@TableInheritance({ column: { name: 'origin', type: 'text' } })
export abstract class WorkforceAssignmentRow {
  // IDs are unique inside each subtype. Use a child repository so TypeORM
  // includes the discriminator when it reads or mutates an existing ID.
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id', type: 'int' }) companyId: number;
  @Column({ name: 'scope_id', type: 'int' }) employeeId: number;
  @Column({ name: 'effective_from', type: 'date' }) effectiveFrom: string;
  @Column({ name: 'effective_to', type: 'date', nullable: true }) effectiveTo:
    | string
    | null;
  @Column({ type: 'varchar', length: 16, default: 'ACTIVE' }) status:
    | ShiftAssignmentStatusEnum
    | EmployeeTimetableStatusEnum;
  @Column({ name: 'assigned_by', type: 'int', nullable: true }) assignedBy:
    | number
    | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => Company)
  @JoinColumn({ name: 'company_id' })
  company: Company;

  @ManyToOne(() => Employee)
  @JoinColumn({ name: 'scope_id' })
  employee: Employee;

  @ManyToOne(() => CompanyUser, { nullable: true })
  @JoinColumn({ name: 'assigned_by' })
  assignedByUser: CompanyUser | null;
}
