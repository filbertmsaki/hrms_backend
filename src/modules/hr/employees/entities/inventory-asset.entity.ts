import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum InventoryAssetStatus {
  AVAILABLE = 'AVAILABLE',
  ISSUED = 'ISSUED',
  MISSING = 'MISSING',
  RETIRED = 'RETIRED',
}

@Entity('asset_inventory')
@Index('UQ_asset_inventory_company_tag', ['company_id', 'tag'], {
  unique: true,
})
@Index('IDX_asset_inventory_company_status', ['company_id', 'status'])
export class InventoryAsset {
  @PrimaryGeneratedColumn() id: number;
  @Column() company_id: number;
  @Column({ type: 'varchar', length: 40 }) asset_type: string;
  @Column({ type: 'varchar', length: 180 }) name: string;
  @Column({ type: 'varchar', length: 120 }) tag: string;
  @Column({ type: 'int', nullable: true }) category_id: number | null;
  @Column({ type: 'int', nullable: true }) batch_id: number | null;
  @Column({ type: 'varchar', length: 500, nullable: true }) description:
    | string
    | null;
  @Column({ type: 'varchar', length: 50, nullable: true }) condition:
    | string
    | null;
  @Column({ type: 'date', nullable: true }) purchase_date: string | null;
  @Column({ type: 'numeric', precision: 14, scale: 2, nullable: true })
  purchase_cost: string | null;
  @Column({ type: 'date', nullable: true }) warranty_expiry: string | null;
  @Column({
    type: 'varchar',
    length: 20,
    default: InventoryAssetStatus.AVAILABLE,
  })
  status: InventoryAssetStatus;
  @CreateDateColumn() created_at: Date;
  @UpdateDateColumn() updated_at: Date;
}
