import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

@Entity('sms_global_settings')
@Unique('UQ_sms_global_setting_key', ['key'])
export class SmsGlobalSetting {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 80 })
  key: string;

  @Column({ name: 'is_enabled', default: false })
  isEnabled: boolean;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'jsonb', nullable: true, select: false })
  gateway: {
    endpoint: string;
    username: string;
    shortcode: string;
    channel: string;
    passwordCiphertext: string | null;
    tariff?: { currency: string; per_segment: string } | null;
  } | null;

  @Column({ name: 'updated_by_company_user_id', type: 'int', nullable: true })
  updatedByCompanyUserId: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
