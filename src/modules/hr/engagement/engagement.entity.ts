import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

export const engagementKinds = ['RECOGNITION', 'AWARD', 'REWARD'] as const;
export type EngagementKind = (typeof engagementKinds)[number];
export const engagementActions = [
  'SUBMIT',
  'REVIEW',
  'APPROVE',
  'REJECT',
  'PUBLISH',
  'ACKNOWLEDGE',
  'DELIVER',
  'CANCEL',
] as const;
export type EngagementAction = (typeof engagementActions)[number];
export type EngagementState =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'REVIEWED'
  | 'APPROVED'
  | 'REJECTED'
  | 'PUBLISHED'
  | 'SCHEDULED'
  | 'DELIVERED'
  | 'CANCELLED';

@Entity('engagement_category_versions')
export class EngagementCategory {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ type: 'varchar', length: 12 }) kind: EngagementKind;
  @Column({ length: 60 }) code: string;
  @Column() revision: number;
  @Column({ length: 160 }) name: string;
  @Column({ type: 'text' }) description: string;
  @Column({ name: 'effective_from', type: 'date' }) effectiveFrom: string;
  @Column({ type: 'jsonb' }) policy: {
    minimumServiceYears?: number;
    minimumAwardScore?: number;
    currency?: string;
    rewardMode?: 'CASH' | 'NON_CASH';
    componentCode?: string;
    minimumValue?: string;
    maximumValue?: string;
    certificateText?: string;
    nonPayrollAuthority?: string;
    carryForwardDays?: number;
    automaticPayrollCalendarId?: number;
    automaticSchedulerMembershipId?: number;
  };
  @Column({ name: 'created_by' }) createdBy: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

@Entity('engagement_award_campaigns')
export class AwardCampaign {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ name: 'category_id' }) categoryId: number;
  @Column({ length: 160 }) title: string;
  @Column({ name: 'opens_on', type: 'date' }) opensOn: string;
  @Column({ name: 'closes_on', type: 'date' }) closesOn: string;
  @Column({ type: 'jsonb' }) criteria: Array<{ label: string; weight: number }>;
  @Column({ name: 'panel_ids', type: 'int', array: true }) panelIds: number[];
  @Column({ name: 'created_by' }) createdBy: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

@Entity('engagement_reward_budgets')
export class RewardBudget {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ length: 160 }) title: string;
  @Column({ name: 'starts_on', type: 'date' }) startsOn: string;
  @Column({ name: 'ends_on', type: 'date' }) endsOn: string;
  @Column({ length: 3 }) currency: string;
  @Column({ type: 'numeric', precision: 18, scale: 2 }) limit: string;
  @Column({ type: 'numeric', precision: 18, scale: 2 }) committed: string;
  @Column({ name: 'created_by' }) createdBy: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

@Entity('engagement_cases')
export class EngagementCase {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ type: 'varchar', length: 12 }) kind: EngagementKind;
  @Column({ name: 'category_id' }) categoryId: number;
  @Column({ name: 'campaign_id', type: 'int', nullable: true }) campaignId:
    | number
    | null;
  @Column({ name: 'budget_id', type: 'int', nullable: true }) budgetId:
    | number
    | null;
  @Column({ name: 'related_case_id', type: 'int', nullable: true })
  relatedCaseId: number | null;
  @Column({ name: 'evaluation_id', type: 'int', nullable: true }) evaluationId:
    | number
    | null;
  @Column({ length: 160 }) title: string;
  @Column({ type: 'text' }) reason: string;
  @Column({
    name: 'evidence_reference',
    length: 300,
    nullable: true,
    type: 'varchar',
  })
  evidenceReference: string | null;
  @Column({ name: 'effective_date', type: 'date' }) effectiveDate: string;
  @Column({ type: 'varchar', length: 14 }) visibility:
    | 'PRIVATE'
    | 'DEPARTMENT'
    | 'COMPANY';
  @Column({ type: 'varchar', length: 16 }) status: EngagementState;
  @Column({ name: 'requested_by' }) requestedBy: number;
  @Column({ name: 'reviewed_by', type: 'int', nullable: true }) reviewedBy:
    | number
    | null;
  @Column({ name: 'approved_by', type: 'int', nullable: true }) approvedBy:
    | number
    | null;
  @Column({ name: 'public_message', type: 'text', nullable: true })
  publicMessage: string | null;
  @Column({ name: 'announce_on', type: 'date', nullable: true })
  announceOn: string | null;
  @Column({ name: 'announcement_requested_by', type: 'int', nullable: true })
  announcementRequestedBy: number | null;
  @VersionColumn() version: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

@Entity('engagement_recipients')
export class EngagementRecipient {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ name: 'case_id' }) caseId: number;
  @Column({ name: 'employee_id' }) employeeId: number;
  @Column({ name: 'employee_name', length: 180 }) employeeName: string;
  @Column({ name: 'department_id', type: 'int', nullable: true }) departmentId:
    | number
    | null;
  @Column({ name: 'campaign_id', type: 'int', nullable: true }) campaignId:
    | number
    | null;
  @Column({ name: 'award_granted', default: false }) awardGranted: boolean;
  @Column({ type: 'numeric', precision: 18, scale: 2, nullable: true }) amount:
    | string
    | null;
  @Column({ name: 'payroll_input_id', type: 'int', nullable: true })
  payrollInputId: number | null;
  @Column({
    name: 'payment_reference',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  paymentReference: string | null;
  @Column({ name: 'acknowledged_at', type: 'timestamptz', nullable: true })
  acknowledgedAt: Date | null;
}

@Entity('engagement_case_events')
export class EngagementEvent {
  @PrimaryGeneratedColumn() id: number;
  @Column({ name: 'company_id' }) companyId: number;
  @Column({ name: 'case_id' }) caseId: number;
  @Column({ name: 'actor_id' }) actorId: number;
  @Column({ length: 35 }) action: string;
  @Column({ type: 'jsonb' }) details: Record<string, unknown>;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
