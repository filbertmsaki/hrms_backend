import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { Role } from '../../roles/entities/role.entity';
import { CompanyUser } from './company-user.entity';
import { Organization } from './organization.entity';

@Entity('companies')
@Index('IDX_companies_organization_status', ['organization_id', 'status'])
@Unique('UQ_companies_organization_company', ['organization_id', 'id'])
export class Company {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ length: 120 })
  name: string;

  @Column({ unique: true, length: 120 })
  slug: string;

  @Column({ default: 'active', length: 20 })
  status: string;

  @Column({ type: 'json', nullable: true })
  metadata: Record<string, unknown> | null;

  @Column({ type: 'integer', nullable: true })
  organization_id: number | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @ManyToOne(() => Organization, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'organization_id',
    foreignKeyConstraintName: 'FK_companies_organization',
  })
  organization?: Organization | null;

  @OneToMany(() => CompanyUser, (membership) => membership.company)
  memberships: CompanyUser[];

  @OneToMany(() => Role, (role) => role.company)
  roles: Role[];
}
