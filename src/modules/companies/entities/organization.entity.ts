import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

@Entity('organizations')
@Unique('UQ_organizations_slug', ['slug'])
@Check('CHK_organizations_status', `"status" IN ('active', 'suspended')`)
export class Organization {
  @PrimaryGeneratedColumn('identity', {
    primaryKeyConstraintName: 'PK_organizations',
  })
  id: number;

  @Column({ length: 120 })
  name: string;

  @Column({ length: 120 })
  slug: string;

  @Column({ length: 20, default: 'active' })
  status: 'active' | 'suspended';

  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, unknown> | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
