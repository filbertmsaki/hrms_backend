import {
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
import { Employee } from '../../employees/entities/employee.entity';
import { LeaveDurationTypeEnum } from '../enums/leave-duration-type.enum';
import { LeaveHalfDaySessionEnum } from '../enums/leave-half-day-session.enum';
import { LeaveStatusEnum } from '../enums/leave-status.enum';
import { LeaveAuditLog } from './leave-audit-log.entity';
import { LeaveDocument } from './leave-document.entity';
import { LeaveMedicalDetail } from './leave-medical-detail.entity';
import { LeaveRequestApproval } from './leave-request-approval.entity';
import { LeaveType } from './leave-type.entity';

export type LeaveEntryMode = 'employee' | 'hr_recorded';

@Entity('leave_requests')
@Unique('UQ_leave_request_company_no', ['company_id', 'leave_no'])
@Index('IDX_leave_request_company', ['company_id'])
@Index('IDX_leave_request_employee', ['employee_id'])
@Index('IDX_leave_request_type', ['leave_type_id'])
@Index('IDX_leave_request_status', ['status'])
@Index('IDX_leave_request_period', ['start_date', 'end_date'])
@Index('IDX_leave_request_policy_usage', { synchronize: false })
export class LeaveRequest {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  company_id: number;

  @Column()
  employee_id: number;

  @Column()
  leave_type_id: number;

  @Column({ length: 50 })
  leave_no: string;

  @Column({ type: 'date' })
  start_date: string;

  @Column({ type: 'date' })
  end_date: string;

  @Column({ type: 'date', nullable: true })
  expected_return_date: string | null;

  @Column({ type: 'date', nullable: true })
  actual_return_date: string | null;

  @Column({ type: 'text', nullable: true })
  return_confirmation_reference: string | null;

  @Column({ type: 'int', nullable: true })
  extends_request_id: number | null;

  @Column({ type: 'int', nullable: true })
  return_superseded_by_id: number | null;

  @Column({ type: 'text', nullable: true })
  closure_disposition: 'withdrawn' | 'expired' | 'cancelled' | null;

  @Column({
    type: 'enum',
    enum: LeaveDurationTypeEnum,
    default: LeaveDurationTypeEnum.FULL_DAY,
  })
  duration_type: LeaveDurationTypeEnum;

  @Column({
    type: 'enum',
    enum: LeaveHalfDaySessionEnum,
    nullable: true,
  })
  half_day_session: LeaveHalfDaySessionEnum | null;

  @Column({ type: 'time', nullable: true })
  start_time: string | null;

  @Column({ type: 'time', nullable: true })
  end_time: string | null;

  @Column({ type: 'int', nullable: true })
  requested_minutes: number | null;

  @Column({ type: 'decimal', precision: 8, scale: 2 })
  total_days: string;

  @Column({ type: 'jsonb', nullable: true })
  calculation_snapshot: Record<string, unknown> | null;

  @Column({ type: 'varchar', length: 128, nullable: true })
  calculation_hash: string | null;

  @Column({ type: 'int', default: 1 })
  calculation_version: number;

  @Column({ type: 'text' })
  reason: string;

  @Column({ type: 'int', default: 0 })
  current_approval_level: number;

  @Column({
    type: 'enum',
    enum: LeaveStatusEnum,
    default: LeaveStatusEnum.DRAFT,
  })
  status: LeaveStatusEnum;

  // Null identifies historical requests with no evidence snapshot.
  @Column({ type: 'boolean', nullable: true })
  evidence_required: boolean | null;

  @Column({ type: 'timestamptz', nullable: true })
  evidence_due_at: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  evidence_received_at: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  evidence_last_reminder_at: Date | null;

  @Column({ default: false })
  routing_required: boolean;

  @Column({ type: 'text', nullable: true })
  rejection_reason: string | null;

  /** Set when HR filed future leave inside the policy notice period. */
  @Column({ type: 'text', nullable: true })
  notice_override_reason: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  notice_overridden_at: Date | null;

  @Column({ type: 'integer', nullable: true })
  notice_overridden_by_company_user_id: number | null;

  /**
   * employee: filed through the normal flow (self-service or HR submitting
   * into the approval workflow). hr_recorded: HR recorded it on the
   * employee's behalf; it is saved as a draft or activated directly.
   */
  @Column({ type: 'varchar', length: 20, default: 'employee' })
  entry_mode: LeaveEntryMode;

  /** When HR activated the leave directly, skipping the approval workflow. */
  @Column({ type: 'timestamptz', nullable: true })
  activated_at: Date | null;

  @Column({ type: 'integer', nullable: true })
  activated_by_company_user_id: number | null;

  /** Why HR let this leave take the balance below zero. */
  @Column({ type: 'text', nullable: true })
  balance_override_reason: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  balance_override_at: Date | null;

  @Column({ type: 'integer', nullable: true })
  balance_override_by_company_user_id: number | null;

  /** HR confirmed the leave despite clock-ins on some of its dates. */
  @Column({ type: 'timestamptz', nullable: true })
  clock_in_conflicts_confirmed_at: Date | null;

  /** Life event the leave relates to (e.g. date of birth for paternity). */
  @Column({ type: 'date', nullable: true })
  event_date: string | null;

  /** Statutory pay applied per day band (e.g. sick leave full/half pay). */
  @Column({ type: 'jsonb', nullable: true })
  pay_breakdown: {
    rule_set_id: number;
    rule_type: string;
    bands: Array<{ days: number; pay_percent: number }>;
    calculated_at: string;
  } | null;

  @Column({ type: 'int', default: 1 })
  approval_cycle: number;

  @Column({ type: 'int', nullable: true })
  workflow_version: number | null;

  @Column({ type: 'jsonb', nullable: true })
  workflow_snapshot: Record<string, unknown> | null;

  /** When the request entered its current approval stage. */
  @Column({ type: 'timestamp', nullable: true })
  stage_entered_at: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  stage_reminded_at: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  stage_escalated_at: Date | null;

  /** Escalations performed at the current stage. */
  @Column({ type: 'int', default: 0 })
  stage_escalation_count: number;

  /** Set once HR was told the stage is still stuck after the last escalation. */
  @Column({ type: 'timestamp', nullable: true })
  stage_overdue_flagged_at: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  returned_at: Date | null;

  @Column({ type: 'text', nullable: true })
  return_reason: string | null;

  @Column({ type: 'timestamp', nullable: true })
  applied_at: Date | null;

  @Column({ type: 'int' })
  created_by_company_user_id: number;

  @Column({ type: 'timestamp', nullable: true })
  approved_at: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  cancelled_at: Date | null;

  /**
   * Random, non-guessable token printed in the leave PDF's QR code. Anyone
   * holding it can see the public verification summary (never the reason,
   * comments or attachments). Issued on first PDF download.
   */
  @Index('UQ_leave_request_verification_token', { unique: true })
  @Column({ type: 'varchar', length: 64, nullable: true, select: false })
  verification_token: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @VersionColumn()
  version: number;

  @ManyToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'company_id' })
  company: Company;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee: Employee;

  @ManyToOne(() => LeaveType, (leaveType) => leaveType.leave_requests, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'leave_type_id' })
  leave_type: LeaveType;

  @ManyToOne(() => CompanyUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'created_by_company_user_id' })
  created_by_company_user: CompanyUser;

  @OneToMany(
    () => LeaveRequestApproval,
    (leaveRequestApproval) => leaveRequestApproval.leave_request,
    {
      cascade: true,
    },
  )
  approvals: LeaveRequestApproval[];

  @OneToOne(
    () => LeaveMedicalDetail,
    (leaveMedicalDetail) => leaveMedicalDetail.leave_request,
    {
      cascade: true,
    },
  )
  medical_detail: LeaveMedicalDetail | null;

  @OneToMany(
    () => LeaveDocument,
    (leaveDocument) => leaveDocument.leave_request,
    {
      cascade: true,
    },
  )
  documents: LeaveDocument[];

  @OneToMany(
    () => LeaveAuditLog,
    (leaveAuditLog) => leaveAuditLog.leave_request,
  )
  audit_logs: LeaveAuditLog[];
}
