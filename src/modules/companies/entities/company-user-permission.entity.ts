import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Permission } from '../../permissions/entities/permission.entity';
import { CompanyUser } from './company-user.entity';
import type { RoleAssignmentScopeType } from './company-user-role.entity';

@Entity('company_user_permissions')
@Unique('UQ_company_user_permissions_membership_permission', [
  'company_user_id',
  'permission_id',
])
export class CompanyUserPermission {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  company_user_id: number;

  @Column()
  permission_id: number;

  @Column({ type: 'varchar', length: 20, nullable: true })
  scope_type: RoleAssignmentScopeType | null;

  @Column({ type: 'int', array: true, nullable: true })
  scope_ids: number[] | null;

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

  @ManyToOne(
    () => CompanyUser,
    (companyUser) => companyUser.permission_assignments,
    {
      onDelete: 'CASCADE',
    },
  )
  @JoinColumn({ name: 'company_user_id' })
  company_user: CompanyUser;

  @ManyToOne(() => Permission, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'permission_id' })
  permission: Permission;
}
