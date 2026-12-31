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
import { User } from '../../users/entities/user.entity';
import { CompanyUser } from './company-user.entity';

@Entity('company_user_permission_denies')
@Unique('UQ_member_permission_deny', ['company_user_id', 'permission_id'])
export class CompanyUserPermissionDeny {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  company_user_id: number;

  @Column()
  permission_id: number;

  @Column({ type: 'text' })
  reason: string;

  @Column()
  denied_by: number;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @Column({ type: 'timestamptz', nullable: true })
  expires_at: Date | null;

  @ManyToOne(() => CompanyUser, (member) => member.permission_denies, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'company_user_id',
    foreignKeyConstraintName: 'FK_permission_deny_member',
  })
  company_user: CompanyUser;

  @ManyToOne(() => Permission, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'permission_id',
    foreignKeyConstraintName: 'FK_permission_deny_permission',
  })
  permission: Permission;

  @ManyToOne(() => User, { createForeignKeyConstraints: false })
  @JoinColumn({ name: 'denied_by' })
  denier: User | null;
}
