import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

export const deliveryMethods = [
  'CLASSROOM',
  'ONLINE',
  'HYBRID',
  'ON_THE_JOB',
  'EXTERNAL',
] as const;
export type DeliveryMethod = (typeof deliveryMethods)[number];
export type TrainingSessionStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'SCHEDULED'
  | 'COMPLETED'
  | 'CANCELLED';
export type ParticipantStatus =
  | 'REQUESTED'
  | 'WAITLISTED'
  | 'CONFIRMED'
  | 'ATTENDED'
  | 'PARTIAL'
  | 'ABSENT'
  | 'FAILED'
  | 'COMPLETED'
  | 'PENDING_COMPLETION'
  | 'WITHDRAWN'
  | 'CANCELLED';

@Entity('training_providers')
export class TrainingProvider {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ length: 150 }) name: string;
  @Column({ type: 'varchar', length: 180, nullable: true }) email:
    | string
    | null;
  @Column({ type: 'varchar', length: 120, nullable: true }) reference:
    | string
    | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

@Entity('training_program_versions')
export class TrainingProgram {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ length: 60 }) code: string;
  @Column() revision: number;
  @Column({ length: 150 }) title: string;
  @Column({ length: 120 }) category: string;
  @Column({ type: 'text' }) objectives: string;
  @Column({ name: 'provider_id' }) providerId: number;
  @Column({ name: 'effective_from', type: 'date' }) effectiveFrom: string;
  @Column({ name: 'minimum_attendance', type: 'int' })
  minimumAttendance: number;
  @Column({ name: 'pass_mark', type: 'int', nullable: true }) passMark:
    | number
    | null;
  @Column({ name: 'requires_completion_approval', default: false })
  requiresCompletionApproval: boolean;
  @Column({ name: 'certificate_months', type: 'int', nullable: true })
  certificateMonths: number | null;
  @Column({
    name: 'qualification_required',
    type: 'varchar',
    length: 150,
    nullable: true,
  })
  qualificationRequired: string | null;
  @Column({ name: 'target_position_id', type: 'int', nullable: true })
  targetPositionId: number | null;
  @Column({ default: false }) mandatory: boolean;
  @Column({ name: 'gap_rules', type: 'jsonb', default: () => "'[]'::jsonb" })
  gapRules: Array<{
    type: 'KPI' | 'COMPETENCY';
    code: string;
    minimumPercent: number;
  }>;
  @Column({ name: 'created_by' }) createdBy: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

@Entity('training_budgets')
export class TrainingBudget {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ length: 160 }) title: string;
  @Column({ name: 'starts_on', type: 'date' }) startsOn: string;
  @Column({ name: 'ends_on', type: 'date' }) endsOn: string;
  @Column({ length: 3 }) currency: string;
  @Column({ type: 'numeric', precision: 18, scale: 2 }) limit: string;
  @Column({ type: 'numeric', precision: 18, scale: 2 }) committed: string;
  @Column({ type: 'numeric', precision: 18, scale: 2 }) spent: string;
}

@Entity('training_sessions')
export class TrainingSession {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ name: 'program_id' }) programId: number;
  @Column({ name: 'series_id', type: 'uuid', nullable: true }) seriesId:
    | string
    | null;
  @Column({ name: 'starts_at', type: 'timestamptz' }) startsAt: Date;
  @Column({ name: 'ends_at', type: 'timestamptz' }) endsAt: Date;
  @Column({
    name: 'registration_deadline',
    type: 'timestamptz',
    nullable: true,
  })
  registrationDeadline: Date | null;
  @Column({ type: 'varchar', length: 15 }) delivery: DeliveryMethod;
  @Column({ length: 200 }) venue: string;
  @Column({ length: 150 }) trainer: string;
  @Column({ name: 'meeting_url', type: 'varchar', length: 500, nullable: true })
  meetingUrl: string | null;
  @Column({
    name: 'material_reference',
    type: 'varchar',
    length: 300,
    nullable: true,
  })
  materialReference: string | null;
  @Column() capacity: number;
  @Column({ name: 'budget_id', type: 'int', nullable: true }) budgetId:
    | number
    | null;
  @Column({ name: 'estimated_cost', type: 'numeric', precision: 18, scale: 2 })
  estimatedCost: string;
  @Column({
    name: 'actual_cost',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
  })
  actualCost: string | null;
  @Column({ type: 'varchar', length: 20 }) status: TrainingSessionStatus;
  @Column({ name: 'requested_by' }) requestedBy: number;
  @Column({ name: 'approved_by', type: 'int', nullable: true }) approvedBy:
    | number
    | null;
  @VersionColumn() version: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

@Entity('training_participants')
export class TrainingParticipant {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ name: 'session_id' }) sessionId: number;
  @Column({ name: 'employee_id' }) employeeId: number;
  @Column({ name: 'employee_name', length: 180 }) employeeName: string;
  @Column({ name: 'department_id', type: 'int', nullable: true }) departmentId:
    | number
    | null;
  @Column({ type: 'varchar', length: 24 }) status: ParticipantStatus;
  @Column({ default: false }) mandatory: boolean;
  @Column({ name: 'requested_by' }) requestedBy: number;
  @Column({ name: 'verified_from', type: 'timestamptz', nullable: true })
  verifiedFrom: Date | null;
  @Column({ name: 'verified_to', type: 'timestamptz', nullable: true })
  verifiedTo: Date | null;
  @Column({
    name: 'assessment_score',
    type: 'numeric',
    precision: 5,
    scale: 2,
    nullable: true,
  })
  assessmentScore: string | null;
  @Column({ name: 'completion_at', type: 'timestamptz', nullable: true })
  completionAt: Date | null;
  @Column({ name: 'official_duty_id', type: 'int', nullable: true })
  officialDutyId: number | null;
  @Column({ name: 'learner_feedback', type: 'text', nullable: true })
  learnerFeedback: string | null;
  @Column({ name: 'manager_feedback', type: 'text', nullable: true })
  managerFeedback: string | null;
  @Column({ name: 'learner_satisfaction', type: 'smallint', nullable: true })
  learnerSatisfaction: number | null;
  @Column({
    name: 'baseline_score',
    type: 'numeric',
    precision: 5,
    scale: 2,
    nullable: true,
  })
  baselineScore: string | null;
  @Column({
    name: 'followup_score',
    type: 'numeric',
    precision: 5,
    scale: 2,
    nullable: true,
  })
  followupScore: string | null;
  @VersionColumn() version: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

@Entity('training_certificates')
export class TrainingCertificate {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ name: 'participant_id' }) participantId: number;
  @Column({ name: 'employee_id' }) employeeId: number;
  @Column({ name: 'qualification_id', type: 'int', nullable: true })
  qualificationId: number | null;
  @Column({ name: 'replaces_id', type: 'int', nullable: true }) replacesId:
    | number
    | null;
  @Column({ name: 'issued_on', type: 'date' }) issuedOn: string;
  @Column({ name: 'expires_on', type: 'date', nullable: true }) expiresOn:
    | string
    | null;
  @Column({ name: 'issued_by' }) issuedBy: number;
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;
  @Column({ name: 'revocation_reason', type: 'text', nullable: true })
  revocationReason: string | null;
}

@Entity('training_events')
export class TrainingEvent {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ name: 'session_id' }) sessionId: number;
  @Column({ name: 'participant_id', type: 'int', nullable: true })
  participantId: number | null;
  @Column({ name: 'actor_id' }) actorId: number;
  @Column({ length: 35 }) action: string;
  @Column({ type: 'jsonb' }) details: Record<string, unknown>;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
