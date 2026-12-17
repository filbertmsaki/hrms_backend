import {
  Check,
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
  VersionColumn,
} from 'typeorm';
import {
  ContributionFrequencyEnum,
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
  StatutoryVersionStatusEnum,
} from '../payroll.enums';

/**
 * Payroll → Setup → Statutory Configuration. A scheme is the stable identity
 * (PAYE, NSSF…); its rates live in effective-dated, approved versions so HR
 * never enters contribution rates per employee.
 */
@Entity('statutory_schemes')
@Unique('UQ_statutory_scheme_code', ['companyId', 'code'])
export class StatutoryScheme {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ type: 'varchar', length: 30 })
  code: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ name: 'scheme_type', type: 'varchar', length: 40 })
  schemeType: StatutorySchemeTypeEnum;

  @Column({ name: 'jurisdiction_code', type: 'varchar', length: 40 })
  jurisdictionCode: string;

  /** Salary component that carries the employee share (e.g. NSSF_EE). */
  @Column({
    name: 'employee_component_code',
    type: 'varchar',
    length: 40,
    nullable: true,
  })
  employeeComponentCode: string | null;

  /** Salary component that carries the employer share (e.g. NSSF_ER). */
  @Column({
    name: 'employer_component_code',
    type: 'varchar',
    length: 40,
    nullable: true,
  })
  employerComponentCode: string | null;

  @Column({ name: 'is_active', default: false })
  isActive: boolean;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ name: 'created_by_company_user_id', type: 'int', nullable: true })
  createdByCompanyUserId: number | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @OneToMany(() => StatutorySchemeVersion, (version) => version.scheme)
  versions: StatutorySchemeVersion[];
}

/** Eligibility rules checked during enrollment and calculation. */
export type StatutoryEligibilityRules = {
  employer_exemption_reference?: string | null;
  /** Employer obligation applies only at or above this headcount (SDL). */
  minimum_employer_headcount?: number | null;
  /** Restrict to these employment types (e.g. PERMANENT, CONTRACT). */
  employment_types?: string[] | null;
  /** Public-sector or private-sector schemes. */
  sector?: 'PUBLIC' | 'PRIVATE' | null;
  /** Employees in these tax residency codes only. */
  tax_residency_codes?: string[] | null;
  employment_tax_categories?: string[] | null;
};

export const PAYE_EARNING_SOURCES = [
  'BONUS',
  'ARREARS',
  'FINAL_SETTLEMENT',
] as const;
export type PayeEarningSource = (typeof PAYE_EARNING_SOURCES)[number];
export const PAYE_EARNING_METHODS = [
  'ORDINARY',
  'SEPARATE_RATE',
  'ORIGINAL_PERIOD',
] as const;

export type PayeEarningTreatment = {
  source: PayeEarningSource;
  componentCode: string | null;
  taxablePercent: string;
  authorityReference: string;
  method?: (typeof PAYE_EARNING_METHODS)[number];
  withholdingRate?: string | null;
};

@Entity('statutory_scheme_versions')
@Unique('UQ_statutory_scheme_version_number', ['schemeId', 'versionNumber'])
@Index('IDX_statutory_scheme_version_effective', [
  'companyId',
  'schemeId',
  'effectiveFrom',
])
@Check(
  'CHK_statutory_version_dates',
  '"effective_to" IS NULL OR "effective_to" >= "effective_from"',
)
@Check(
  'CHK_statutory_version_rates',
  '("employee_rate" IS NULL OR "employee_rate" BETWEEN 0 AND 100) AND ("employer_rate" IS NULL OR "employer_rate" BETWEEN 0 AND 100)',
)
export class StatutorySchemeVersion {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'scheme_id' })
  schemeId: number;

  @Column({ name: 'version_number', type: 'int' })
  versionNumber: number;

  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom: string;

  @Column({ name: 'effective_to', type: 'date', nullable: true })
  effectiveTo: string | null;

  @Column({
    type: 'varchar',
    length: 20,
    default: StatutoryVersionStatusEnum.DRAFT,
  })
  status: StatutoryVersionStatusEnum;

  @Column({ name: 'calculation_method', type: 'varchar', length: 20 })
  calculationMethod: StatutoryCalculationMethodEnum;

  @Column({ name: 'calculation_base', type: 'varchar', length: 30 })
  calculationBase: StatutoryCalculationBaseEnum;

  /** Percent; null when the scheme has no employee share or is banded. */
  @Column({
    name: 'employee_rate',
    type: 'numeric',
    precision: 7,
    scale: 4,
    nullable: true,
  })
  employeeRate: string | null;

  @Column({
    name: 'employer_rate',
    type: 'numeric',
    precision: 7,
    scale: 4,
    nullable: true,
  })
  employerRate: string | null;

  /** Optional ceiling on the calculation base. */
  @Column({
    name: 'base_ceiling',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
  })
  baseCeiling: string | null;

  @Column({ name: 'pay_cycle_rules', type: 'jsonb', default: () => "'[]'" })
  payCycleRules: import('../services/statutory-calculator').StatutoryPayCycleRule[];

  @Column({
    name: 'paye_earning_treatments',
    type: 'jsonb',
    default: () => "'[]'",
  })
  payeEarningTreatments: PayeEarningTreatment[];

  @Column({
    name: 'contribution_frequency',
    type: 'varchar',
    length: 20,
    default: ContributionFrequencyEnum.MONTHLY,
  })
  contributionFrequency: ContributionFrequencyEnum;

  @Column({ type: 'varchar', length: 30 })
  applicability: StatutoryApplicabilityEnum;

  @Column({ name: 'eligibility_rules', type: 'jsonb', nullable: true })
  eligibilityRules: StatutoryEligibilityRules | null;

  /** Employee contribution is deducted from income before PAYE. */
  @Column({ name: 'deduct_before_paye', default: false })
  deductBeforePaye: boolean;

  /** Enrollment requires the employee's membership number. */
  @Column({ name: 'membership_number_required', default: false })
  membershipNumberRequired: boolean;

  /** Payroll records a liability to the authority for remittance. */
  @Column({ name: 'generates_liability', default: true })
  generatesLiability: boolean;

  @Column({ name: 'remittance_due_rule', type: 'jsonb', nullable: true })
  remittanceDueRule: {
    basis: 'PERIOD_END' | 'PAYMENT_DATE';
    type: 'DAYS_AFTER' | 'NEXT_MONTH_END' | 'NEXT_MONTH_DAY';
    days?: number;
  } | null;

  /** Law, notice or circular the rates come from. */
  @Column({
    name: 'legal_reference',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  legalReference: string | null;

  @Column({ name: 'change_reason', type: 'text', nullable: true })
  changeReason: string | null;

  /** Seeded example rates; must be verified before approval. */
  @Column({ name: 'requires_verification', default: false })
  requiresVerification: boolean;

  @Column({ name: 'created_by_company_user_id', type: 'int', nullable: true })
  createdByCompanyUserId: number | null;

  @Column({
    name: 'submitted_by_company_user_id',
    type: 'int',
    nullable: true,
  })
  submittedByCompanyUserId: number | null;

  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt: Date | null;

  @Column({
    name: 'approved_by_company_user_id',
    type: 'int',
    nullable: true,
  })
  approvedByCompanyUserId: number | null;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt: Date | null;

  @Column({ name: 'rejection_reason', type: 'text', nullable: true })
  rejectionReason: string | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => StatutoryScheme, (scheme) => scheme.versions, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'scheme_id' })
  scheme: StatutoryScheme;

  @OneToMany(() => StatutoryTaxBand, (band) => band.schemeVersion)
  taxBands: StatutoryTaxBand[];
}

/**
 * One band of a progressive table: tax = fixed_amount + rate% × (income −
 * lower_bound) for income above lower_bound and up to upper_bound.
 */
@Entity('statutory_tax_bands')
@Unique('UQ_statutory_tax_band_sequence', ['schemeVersionId', 'sequence'])
@Check(
  'CHK_statutory_tax_band_bounds',
  '"upper_bound" IS NULL OR "upper_bound" > "lower_bound"',
)
export class StatutoryTaxBand {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'scheme_version_id' })
  schemeVersionId: number;

  @Column({ type: 'smallint' })
  sequence: number;

  @Column({ name: 'lower_bound', type: 'numeric', precision: 18, scale: 2 })
  lowerBound: string;

  @Column({
    name: 'upper_bound',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
  })
  upperBound: string | null;

  @Column({ name: 'fixed_amount', type: 'numeric', precision: 18, scale: 2 })
  fixedAmount: string;

  @Column({ type: 'numeric', precision: 7, scale: 4 })
  rate: string;

  @ManyToOne(() => StatutorySchemeVersion, (version) => version.taxBands, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'scheme_version_id' })
  schemeVersion: StatutorySchemeVersion;
}
