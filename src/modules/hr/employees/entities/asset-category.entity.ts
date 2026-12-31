import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('asset_categories')
@Index('UQ_asset_category_company_name', ['company_id', 'name'], {
  unique: true,
})
export class AssetCategory {
  @PrimaryGeneratedColumn() id: number;
  @Column() company_id: number;
  @Column({ type: 'varchar', length: 120 }) name: string;
  @Column({ type: 'varchar', length: 500, nullable: true }) description:
    | string
    | null;
  @CreateDateColumn() created_at: Date;
  @UpdateDateColumn() updated_at: Date;
}
