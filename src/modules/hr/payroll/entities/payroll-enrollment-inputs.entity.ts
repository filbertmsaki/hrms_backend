import { Column, Entity, JoinColumn, OneToOne, PrimaryColumn } from 'typeorm';
import { encryptedColumnTransformer } from '../../../../common/crypto/field-encryption';
import { EmployeePayrollEnrollment } from './employee-payroll-enrollment.entities';

export type EnrollmentInputProfile = {
  payrollNumber: string;
  taxpayerIdentificationNumber: string | null;
  taxResidencyCode: string;
  employmentTaxCategory: string;
};

export type EnrollmentInputMembership = {
  schemeCode: string;
  membershipNumber: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  verificationReference: string | null;
  exceptionReference: string | null;
};

export type EnrollmentInputDeduction = {
  componentCode: string;
  amount: string;
  authorizationReference: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  maximumAmount: string | null;
};

export type EnrollmentInputs = {
  profile: EnrollmentInputProfile;
  memberships: EnrollmentInputMembership[];
  payrollGroup: string | null;
  expenseAllocations: { costCenter: string; percentage: string }[];
  deductions: EnrollmentInputDeduction[];
};

const encryption = encryptedColumnTransformer(
  'payroll_enrollment_inputs.payload',
);

/** Material employee inputs for one enrollment, isolated from the active profile. */
@Entity('payroll_enrollment_inputs')
export class PayrollEnrollmentInputs {
  @PrimaryColumn({
    name: 'enrollment_id',
    primaryKeyConstraintName: 'PK_payroll_enrollment_inputs',
  })
  enrollmentId: number;

  @Column({
    type: 'text',
    transformer: {
      to: (value: EnrollmentInputs) => encryption.to(JSON.stringify(value)),
      from: (value: string) =>
        JSON.parse(encryption.from(value)!) as EnrollmentInputs,
    },
  })
  payload: EnrollmentInputs;

  @OneToOne(() => EmployeePayrollEnrollment, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'enrollment_id',
    foreignKeyConstraintName: 'FK_payroll_enrollment_inputs_enrollment',
  })
  enrollment: EmployeePayrollEnrollment;
}
