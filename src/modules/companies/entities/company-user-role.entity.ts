import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Role } from '../../roles/entities/role.entity';
import { CompanyUser } from './company-user.entity';

export const ROLE_ASSIGNMENT_SCOPE_TYPES = [
  'self',
  'direct_reports',
  'team',
  'department',
  'branch',
  'company',
] as const;
export type RoleAssignmentScopeType =
  (typeof ROLE_ASSIGNMENT_SCOPE_TYPES)[number];

@Entity('company_user_roles')
@Unique('UQ_company_user_roles_membership_role', ['company_user_id', 'role_id'])
export class CompanyUserRole {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  company_user_id: number;

  @Column()
  role_id: number;

  /**
   * Reach of this assignment. Null keeps the legacy behaviour: the role's own
   * `data_scope:*` permissions decide (see common/utils/access-grants.util.ts).
   */
  @Column({ type: 'varchar', length: 20, nullable: true })
  scope_type: RoleAssignmentScopeType | null;

  /**
   * Branch or department ids for a `branch` / `department` scope. Null uses the
   * membership's branch/department access rows and managed departments.
   */
  @Column({ type: 'int', array: true, nullable: true })
  scope_ids: number[] | null;

  /** Inclusive validity window (company-local dates). Null = open-ended. */
  @Column({ type: 'date', nullable: true })
  valid_from: string | null;

  @Column({ type: 'date', nullable: true })
  valid_to: string | null;

  @Column({ type: 'int', nullable: true })
  assigned_by_user_id: number | null;

  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @CreateDateColumn()
  created_at: Date;

  @ManyToOne(() => CompanyUser, (companyUser) => companyUser.role_assignments, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'company_user_id' })
  company_user: CompanyUser;

  @ManyToOne(() => Role, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'role_id' })
  role: Role;
}
