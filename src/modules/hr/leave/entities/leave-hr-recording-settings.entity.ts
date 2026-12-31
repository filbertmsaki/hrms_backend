import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Company } from '../../../companies/entities/company.entity';

/** Per-company rules for HR-recorded leave. No row means the defaults. */
@Entity('leave_hr_recording_settings')
export class LeaveHrRecordingSettings {
  @PrimaryColumn({ type: 'int' })
  company_id: number;

  /**
   * HR may record, activate, edit and cancel their own leave, without the
   * approval workflow. Meant for companies with a single HR person.
   */
  @Column({ type: 'boolean', default: false })
  allow_own_leave: boolean;

  @Column({ type: 'int', nullable: true })
  updated_by_company_user_id: number | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;

  @ManyToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'company_id' })
  company: Company;
}
