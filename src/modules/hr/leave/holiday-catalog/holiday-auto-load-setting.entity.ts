import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Company } from '../../../companies/entities/company.entity';

/**
 * Per-company switch for the automatic public-holiday load: on 1 January the
 * year's holidays are added, and every week estimated (moon-based) dates are
 * updated from Google's holiday calendar.
 */
@Entity('holiday_auto_load_settings')
export class HolidayAutoLoadSetting {
  @PrimaryColumn({ name: 'company_id', type: 'int' })
  companyId: number;

  @Column({ name: 'enabled', type: 'boolean', default: false })
  enabled: boolean;

  @Column({ name: 'country_code', type: 'varchar', length: 2 })
  countryCode: string;

  /** Last year the yearly load ran for; the next run is for the year after. */
  @Column({ name: 'last_loaded_year', type: 'int', nullable: true })
  lastLoadedYear: number | null;

  @Column({ name: 'last_loaded_at', type: 'timestamptz', nullable: true })
  lastLoadedAt: Date | null;

  @Column({ name: 'last_checked_at', type: 'timestamptz', nullable: true })
  lastCheckedAt: Date | null;

  /** Summary of the latest yearly load and weekly check, shown to HR. */
  @Column({ name: 'last_result', type: 'jsonb', nullable: true })
  lastResult: Record<string, unknown> | null;

  @Column({ name: 'updated_by_company_user_id', type: 'int', nullable: true })
  updatedByCompanyUserId: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'company_id' })
  company: Company;
}
