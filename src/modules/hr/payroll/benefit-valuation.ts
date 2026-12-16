import { BadRequestException } from '@nestjs/common';
import Decimal from 'decimal.js';

export const benefitValuationKinds = [
  'HOUSING',
  'VEHICLE',
  'CONCESSIONAL_LOAN',
  'EMPLOYER_COST',
  'MARKET_VALUE',
] as const;
export type BenefitValuationKind = (typeof benefitValuationKinds)[number];
export type BenefitValuationEvidence = Record<string, string>;

const evidenceFields = {
  HOUSING: [
    'market_rent',
    'income_excluding_housing',
    'verified_annual_income_excluding_housing',
    'deductible_cost',
    'employee_rent',
  ],
  VEHICLE: ['annual_schedule_value', 'engine_cc', 'older_vehicle_band'],
  CONCESSIONAL_LOAN: [
    'loan_term_months',
    'peak_aggregate_outstanding',
    'statutory_interest',
    'interest_paid',
  ],
  EMPLOYER_COST: ['monthly_employer_cost', 'employee_payment'],
  MARKET_VALUE: ['monthly_market_value', 'employee_payment'],
} satisfies Record<BenefitValuationKind, string[]>;

/** Monthly withholding values use verified, consistently apportioned inputs. */
export function quantifyMonthlyBenefit(
  kind: BenefitValuationKind,
  evidence: BenefitValuationEvidence,
  monthlyBasic: string,
) {
  if (
    Object.keys(evidence).some((key) => !evidenceFields[kind].includes(key))
  ) {
    throw new BadRequestException(
      'The benefit contains evidence fields for a different valuation.',
    );
  }
  const read = (key: string) => {
    const value = evidence[key];
    if (typeof value !== 'string' || !/^\d{1,16}(?:\.\d{1,2})?$/.test(value)) {
      throw new BadRequestException(
        `Enter a verified non-negative amount for ${key.replaceAll('_', ' ')}.`,
      );
    }
    return new Decimal(value);
  };
  const zero = new Decimal(0);
  let value: Decimal;
  switch (kind) {
    case 'EMPLOYER_COST':
      value = read('monthly_employer_cost').minus(read('employee_payment'));
      break;
    case 'MARKET_VALUE':
      value = read('monthly_market_value').minus(read('employee_payment'));
      break;
    case 'HOUSING':
      if (
        evidence.income_excluding_housing != null &&
        evidence.verified_annual_income_excluding_housing != null
      ) {
        throw new BadRequestException(
          'Use one verified income basis for the housing assignment.',
        );
      }
      value = Decimal.min(
        read('market_rent'),
        Decimal.max(
          (evidence.verified_annual_income_excluding_housing != null
            ? read('verified_annual_income_excluding_housing').div(12)
            : read('income_excluding_housing')
          ).times('0.15'),
          read('deductible_cost'),
        ),
      ).minus(read('employee_rent'));
      break;
    case 'VEHICLE':
      if (evidence.engine_cc == null && evidence.older_vehicle_band == null) {
        value = read('annual_schedule_value').div(12);
      } else {
        if (evidence.annual_schedule_value != null) {
          throw new BadRequestException(
            'Use either the vehicle details or the verified annual amount.',
          );
        }
        const cc = read('engine_cc');
        const older = read('older_vehicle_band');
        if (cc.lte(0) || !cc.isInteger() || (!older.eq(0) && !older.eq(1))) {
          throw new BadRequestException(
            'Enter engine capacity in whole cc and select the applicable statutory age band.',
          );
        }
        // Income Tax Act, Cap. 332, Fifth Schedule. Values are annual TZS amounts.
        const annual = cc.lte(1000)
          ? 250000
          : cc.lte(2000)
            ? 500000
            : cc.lte(3000)
              ? 1000000
              : 1500000;
        value = new Decimal(annual).div(older.eq(1) ? 24 : 12);
      }
      break;
    case 'CONCESSIONAL_LOAN': {
      const months = read('loan_term_months');
      if (!months.isInteger() || months.lt(1))
        throw new BadRequestException('Enter the loan term in whole months.');
      const peak = read('peak_aggregate_outstanding');
      const interest = read('statutory_interest').minus(read('interest_paid'));
      value =
        months.lt(12) && peak.lte(new Decimal(monthlyBasic).times(3))
          ? zero
          : interest;
      break;
    }
  }
  return Decimal.max(value, zero).toFixed(2, Decimal.ROUND_HALF_UP);
}
