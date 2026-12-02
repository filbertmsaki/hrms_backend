import { ApiProperty } from '@nestjs/swagger';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  JoinTable,
  ManyToMany,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Company } from '../../companies/entities/company.entity';
import { Permission } from '../../permissions/entities/permission.entity';
import { User } from '../../users/entities/user.entity';

@Entity('roles')
@Index('IDX_role_company', ['company_id'])
@Index('UQ_role_scope_name', ['company_scope_key', 'name'], { unique: true })
export class Role {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ length: 50 })
  name: string;

  @Column({ length: 100 })
  display_name: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @ApiProperty({
    description: 'Owning company for company-scoped roles. Null means global.',
    nullable: true,
    required: false,
  })
  @Column({ type: 'int', nullable: true })
  company_id: number | null;

  @Column({
    type: 'int',
    asExpression: 'COALESCE("company_id", 0)',
    generatedType: 'STORED',
    select: false,
    insert: false,
    update: false,
  })
  company_scope_key: number;

  @ApiProperty({
    description:
      'Whether this role is provisioned by the system and read-only through the role administration API',
    default: false,
  })
  @Column({ default: false })
  is_system_generated: boolean;

  @ApiProperty({
    description:
      'Default data reach of the role (self, team, department, branch, company). An assignment scope overrides it.',
    nullable: true,
    required: false,
  })
  @Column({ type: 'varchar', length: 20, nullable: true })
  default_scope_type: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  // createForeignKeyConstraints is enabled — NULL company_id is valid in MariaDB FK
  // (global roles are not scoped to any company). FK enforcement prevents orphaned
  // company-scoped roles when a company is deleted; global roles are unaffected.
  @ManyToOne(() => Company, (company) => company.roles, {
    nullable: true,
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'company_id' })
  company: Company | null;

  @ManyToMany(() => User, (user) => user.roles)
  users: User[];

  @ManyToMany(() => Permission, (permission) => permission.roles)
  @JoinTable({ name: 'permission_role' })
  permissions: Permission[];
}
