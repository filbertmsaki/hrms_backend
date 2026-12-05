import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { Role } from '../../../roles/entities/role.entity';
import {
  PayrollApprovalWorkflowTypeEnum,
  PayrollApproverTypeEnum,
} from '../payroll.enums';

/**
 * Configurable approval chain, e.g. salary enrollment:
 * HR Officer → HR Manager → Finance Manager → Final approver.
 */
@Entity('payroll_approval_workflows')
@Unique('UQ_payroll_approval_workflow_type', ['companyId', 'workflowType'])
export class PayrollApprovalWorkflow {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'workflow_type', type: 'varchar', length: 40 })
  workflowType: PayrollApprovalWorkflowTypeEnum;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ name: 'is_active', default: false })
  isActive: boolean;

  @Column({ name: 'updated_by_company_user_id', type: 'int', nullable: true })
  updatedByCompanyUserId: number | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @OneToMany(() => PayrollApprovalLevel, (level) => level.workflow)
  levels: PayrollApprovalLevel[];
}

@Entity('payroll_approval_levels')
@Unique('UQ_payroll_approval_level_order', ['workflowId', 'levelOrder'])
@Check(
  'CHK_payroll_approval_level_approver',
  `("approver_type" = 'ROLE' AND "role_id" IS NOT NULL AND "company_user_id" IS NULL) OR ("approver_type" = 'USER' AND "company_user_id" IS NOT NULL AND "role_id" IS NULL)`,
)
export class PayrollApprovalLevel {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'workflow_id' })
  workflowId: number;

  /** 1 = first stage (preparer). */
  @Column({ name: 'level_order', type: 'smallint' })
  levelOrder: number;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  /** What this stage checks, e.g. "Review contract and compensation". */
  @Column({ type: 'varchar', length: 255, nullable: true })
  responsibility: string | null;

  @Column({ name: 'approver_type', type: 'varchar', length: 10 })
  approverType: PayrollApproverTypeEnum;

  @Column({ name: 'role_id', type: 'int', nullable: true })
  roleId: number | null;

  @Column({ name: 'company_user_id', type: 'int', nullable: true })
  companyUserId: number | null;

  @ManyToOne(() => PayrollApprovalWorkflow, (workflow) => workflow.levels, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'workflow_id' })
  workflow: PayrollApprovalWorkflow;

  @ManyToOne(() => Role, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'role_id' })
  role: Role | null;

  @ManyToOne(() => CompanyUser, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'company_user_id' })
  companyUser: CompanyUser | null;
}
