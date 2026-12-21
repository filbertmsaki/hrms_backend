import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum ExternalWorkerType {
  CONSULTANT = 'CONSULTANT',
  INDEPENDENT_CONTRACTOR = 'INDEPENDENT_CONTRACTOR',
  OUTSOURCED_WORKER = 'OUTSOURCED_WORKER',
  AGENCY_WORKER = 'AGENCY_WORKER',
  VOLUNTEER = 'VOLUNTEER',
  BOARD_MEMBER = 'BOARD_MEMBER',
}

@Entity('external_worker_engagements')
@Index('IDX_external_worker_company_dates', [
  'companyId',
  'startDate',
  'endDate',
])
export class ExternalWorkerEngagement {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'worker_type', type: 'varchar', length: 32 })
  workerType: ExternalWorkerType;

  @Column({ name: 'full_name', type: 'varchar', length: 200 })
  fullName: string;

  @Column({ type: 'varchar', length: 254, nullable: true })
  email: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  phone: string | null;

  @Column({ name: 'start_date', type: 'date' })
  startDate: string;

  @Column({ name: 'end_date', type: 'date', nullable: true })
  endDate: string | null;

  @Column({ name: 'branch_id', type: 'int', nullable: true })
  branchId: number | null;

  @Column({ name: 'department_id', type: 'int', nullable: true })
  departmentId: number | null;

  @Column({ name: 'supervisor_id', type: 'int', nullable: true })
  supervisorId: number | null;

  @Column({ name: 'relationship_basis', type: 'text' })
  relationshipBasis: string;

  @Column({ name: 'payment_terms', type: 'text', nullable: true })
  paymentTerms: string | null;

  @Column({ name: 'created_by_company_user_id', type: 'int', nullable: true })
  createdByCompanyUserId: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
