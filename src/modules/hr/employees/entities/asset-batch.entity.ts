import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('asset_batches')
@Index('UQ_asset_batch_company_number', ['company_id', 'batch_number'], {
  unique: true,
})
export class AssetBatch {
  @PrimaryGeneratedColumn() id: number;
  @Column() company_id: number;
  @Column({ type: 'varchar', length: 80 }) batch_number: string;
  @Column({ type: 'varchar', length: 500, nullable: true }) description:
    | string
    | null;
  @CreateDateColumn() created_at: Date;
  @UpdateDateColumn() updated_at: Date;
}
