import { EntityManager } from 'typeorm';
import { HolidayGroup } from '../../hr/attendance/holidays/entities/holiday-group.entity';
import { AttendanceHoliday } from '../../hr/attendance/holidays/entities/holiday.entity';
import { AttendanceHolidayTypeEnum } from '../../hr/attendance/holidays/enums/attendance-holiday-type.enum';
import { LeaveStatutoryRuleSet } from '../../hr/leave/entities/leave-statutory-rule-set.entity';
import { LeaveStatutoryRule } from '../../hr/leave/entities/leave-statutory-rule.entity';
import { LeaveType } from '../../hr/leave/entities/leave-type.entity';
import {
  PayrollCalculationMethodEnum,
  StatutorySchemeTypeEnum,
} from '../../hr/payroll/payroll.enums';
import { TemplateCompany, TemplateOptions } from './template-types';

/**
 * Tanzania jurisdiction pack: statutory payroll schemes, public holidays and
 * draft statutory leave rules. Statutory values are copied to each company and
 * must be verified by HR/legal/Finance before activation.
 */
export const TZ_TIMEZONE = 'Africa/Dar_es_Salaam';
export const TZ_CURRENCY = 'TZS';

/* Statutory payroll schemes (PAYE, NSSF, SDL, WCF). */
type StatutorySchemeSeed = {
  code: string;
  name: string;
  schemeType: StatutorySchemeTypeEnum;
  jurisdiction: string;
  rule: {
    calculationMethod: PayrollCalculationMethodEnum;
    employeeRate: string | null;
    employerRate: string | null;
    maximumBasis: string | null;
    minimumBasis: string | null;
    deductEmployeeBeforeTax: boolean;
    configuration?: Record<string, unknown> | null;
  };
  bands?: Array<{
    lowerLimit: string;
    upperLimit: string | null;
    baseTax: string;
    ratePercent: string;
    sortOrder: number;
  }>;
};

export const TZ_STATUTORY_SCHEME_SEEDS: StatutorySchemeSeed[] = [
  {
    code: 'PAYE',
    name: 'Pay As You Earn',
    schemeType: StatutorySchemeTypeEnum.PAYE,
    jurisdiction: 'TZ',
    rule: {
      calculationMethod: PayrollCalculationMethodEnum.PROGRESSIVE_BANDS,
      employeeRate: null,
      employerRate: null,
      maximumBasis: null,
      minimumBasis: null,
      deductEmployeeBeforeTax: false,
      configuration: {
        seeded: true,
        provisional: true,
        source: '038-payroll-baseline',
        source_reference:
          'Tanzania Income Tax Act, Cap. 332 R.E. 2023, First Schedule; Tanzania Finance Act 2026; resident employee monthly bands for FY 2026/27.',
      },
    },
    bands: [
      {
        lowerLimit: '0.00',
        upperLimit: '270000.00',
        baseTax: '0.00',
        ratePercent: '0.000000',
        sortOrder: 1,
      },
      {
        lowerLimit: '270000.00',
        upperLimit: '520000.00',
        baseTax: '0.00',
        ratePercent: '8.000000',
        sortOrder: 2,
      },
      {
        lowerLimit: '520000.00',
        upperLimit: '760000.00',
        baseTax: '20000.00',
        ratePercent: '20.000000',
        sortOrder: 3,
      },
      {
        lowerLimit: '760000.00',
        upperLimit: '1000000.00',
        baseTax: '68000.00',
        ratePercent: '25.000000',
        sortOrder: 4,
      },
      {
        lowerLimit: '1000000.00',
        upperLimit: null,
        baseTax: '128000.00',
        ratePercent: '30.000000',
        sortOrder: 5,
      },
    ],
  },
  {
    code: 'NSSF',
    name: 'Social Security Contribution',
    schemeType: StatutorySchemeTypeEnum.PENSION,
    jurisdiction: 'TZ',
    rule: {
      calculationMethod: PayrollCalculationMethodEnum.PERCENTAGE_OF_BASE,
      employeeRate: '10.000000',
      employerRate: '10.000000',
      maximumBasis: null,
      minimumBasis: null,
      deductEmployeeBeforeTax: true,
      configuration: {
        seeded: true,
        provisional: true,
        source: '038-payroll-baseline',
        source_reference:
          'NSSF Act, Cap. 50 R.E. 2023, First Schedule; NSSF official contribution guidance. Default split 10% employee / 10% employer.',
      },
    },
  },
  {
    code: 'SDL',
    name: 'Skills Development Levy',
    schemeType: StatutorySchemeTypeEnum.EMPLOYER_LEVY,
    jurisdiction: 'TZ',
    rule: {
      calculationMethod: PayrollCalculationMethodEnum.PERCENTAGE_OF_BASE,
      employeeRate: null,
      employerRate: '3.500000',
      maximumBasis: null,
      minimumBasis: null,
      deductEmployeeBeforeTax: false,
      configuration: {
        seeded: true,
        provisional: true,
        employerOnly: true,
        employerExempt: false,
        employeeCountThreshold: 10,
        basis: 'GROSS_EMOLUMENTS',
        source: '038-payroll-baseline',
        source_reference:
          'Vocational Education and Training Act, Cap. 82 R.E. 2023; Ministry of Finance, Medium Term Revenue Strategy 2025/26–2027/28, SDL section. Rate 3.5%; employers with fewer than 10 employees are exempt, subject to statutory exemptions.',
      },
    },
  },
  {
    code: 'WCF',
    name: 'Workers Compensation Fund Levy',
    schemeType: StatutorySchemeTypeEnum.EMPLOYER_LEVY,
    jurisdiction: 'TZ-MAINLAND',
    rule: {
      calculationMethod: PayrollCalculationMethodEnum.PERCENTAGE_OF_BASE,
      employeeRate: null,
      employerRate: '0.500000',
      maximumBasis: null,
      minimumBasis: null,
      deductEmployeeBeforeTax: false,
      configuration: {
        seeded: true,
        provisional: true,
        employerOnly: true,
        basis: 'BASIC_PLUS_REGULAR_FIXED_ALLOWANCES',
        source: '038-payroll-baseline',
        source_reference:
          'Workers Compensation (Payment of Tariff) (Amendment) Regulations, 2022, GN 478F; WCF official guidance. 0.5% of gross wage including basic salary and regular fixed allowances.',
      },
    },
  },
];

/* Public holidays, one entry per calendar year. */
const HOLIDAY_GROUP_NAME = 'Tanzania National Holidays 2026';

const HOLIDAY_GROUP_DESCRIPTION =
  'Official public and religious holidays observed in Tanzania for the 2026 calendar year.';

type HolidaySeed = {
  name: string;
  date: string;
  type: AttendanceHolidayTypeEnum;
  isPaid: boolean;
  affectsOvertime: boolean;
  countsAsWorkingDay: boolean;
  isRecurring: boolean;
};

// Tanzania public holiday calendar for 2026.
// Islamic holiday dates (Maulid, Eid al-Fitr, Eid al-Adha) follow the lunar
// calendar and are confirmed locally by moon sighting each year — the dates
// below are best-estimate projections and should be verified/adjusted once
// the government gazettes the official dates closer to the time.
const HOLIDAY_SEEDS: HolidaySeed[] = [
  {
    name: "New Year's Day",
    date: '2026-01-01',
    type: AttendanceHolidayTypeEnum.PUBLIC,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: true,
  },
  {
    name: 'Zanzibar Revolution Day',
    date: '2026-01-12',
    type: AttendanceHolidayTypeEnum.PUBLIC,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: true,
  },
  {
    name: 'Karume Day',
    date: '2026-04-07',
    type: AttendanceHolidayTypeEnum.PUBLIC,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: true,
  },
  {
    name: 'Good Friday',
    date: '2026-04-03',
    type: AttendanceHolidayTypeEnum.RELIGIOUS,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: false,
  },
  {
    name: 'Easter Monday',
    date: '2026-04-06',
    type: AttendanceHolidayTypeEnum.RELIGIOUS,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: false,
  },
  {
    name: 'Union Day',
    date: '2026-04-26',
    type: AttendanceHolidayTypeEnum.PUBLIC,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: true,
  },
  {
    name: 'International Workers Day (Labour Day)',
    date: '2026-05-01',
    type: AttendanceHolidayTypeEnum.PUBLIC,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: true,
  },
  {
    name: 'Eid al-Fitr (estimated)',
    date: '2026-03-20',
    type: AttendanceHolidayTypeEnum.RELIGIOUS,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: false,
  },
  {
    name: 'Eid al-Adha (estimated)',
    date: '2026-05-27',
    type: AttendanceHolidayTypeEnum.RELIGIOUS,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: false,
  },
  {
    name: 'Saba Saba (Industry Day)',
    date: '2026-07-07',
    type: AttendanceHolidayTypeEnum.PUBLIC,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: true,
  },
  {
    name: 'Nane Nane (Farmers Day)',
    date: '2026-08-08',
    type: AttendanceHolidayTypeEnum.PUBLIC,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: true,
  },
  {
    name: 'Maulid Day (estimated)',
    date: '2026-08-26',
    type: AttendanceHolidayTypeEnum.RELIGIOUS,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: false,
  },
  {
    name: 'Independence Day',
    date: '2026-12-09',
    type: AttendanceHolidayTypeEnum.PUBLIC,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: true,
  },
  {
    name: 'Christmas Day',
    date: '2026-12-25',
    type: AttendanceHolidayTypeEnum.RELIGIOUS,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: true,
  },
  {
    name: 'Boxing Day',
    date: '2026-12-26',
    type: AttendanceHolidayTypeEnum.PUBLIC,
    isPaid: true,
    affectsOvertime: false,
    countsAsWorkingDay: false,
    isRecurring: true,
  },
];

const TZ_HOLIDAY_CALENDARS = [
  {
    name: HOLIDAY_GROUP_NAME,
    description: HOLIDAY_GROUP_DESCRIPTION,
    holidays: HOLIDAY_SEEDS,
  },
];

export async function provisionTzHolidays(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const holidayGroupRepo = manager.getRepository(HolidayGroup);
  const holidayRepo = manager.getRepository(AttendanceHoliday);
  for (const calendar of TZ_HOLIDAY_CALENDARS) {
    let holidayGroup = await holidayGroupRepo.findOne({
      where: { companyId: company.id, name: calendar.name },
    });
    const groupAlreadyExisted = !!holidayGroup;
    if (!holidayGroup) {
      holidayGroup = await holidayGroupRepo.save(
        holidayGroupRepo.create({
          companyId: company.id,
          name: calendar.name,
          description: calendar.description,
        }),
      );
    }
    let createdCount = 0;
    for (const seed of calendar.holidays) {
      const holiday = await holidayRepo.findOne({
        where: {
          holidayGroupId: holidayGroup.id,
          name: seed.name,
          date: seed.date,
        },
      });
      if (holiday) continue;
      await holidayRepo.save(
        holidayRepo.create({
          companyId: company.id,
          holidayGroupId: holidayGroup.id,
          name: seed.name,
          date: seed.date,
          isRecurring: seed.isRecurring,
          type: seed.type,
          isPaid: seed.isPaid,
          affectsOvertime: seed.affectsOvertime,
          countsAsWorkingDay: seed.countsAsWorkingDay,
          branchId: null,
        }),
      );
      createdCount += 1;
    }
    options.log(
      'Holidays',
      `${groupAlreadyExisted ? `Holiday group "${holidayGroup.name}" already existed, left unchanged` : `Created holiday group "${holidayGroup.name}"`}; created ${createdCount} new holidays (${calendar.holidays.length - createdCount} already existed, left unchanged) for company "${company.name}"`,
    );
  }
}

/* Statutory leave rules (Employment and Labour Relations Act, 2004). */
type StatutoryLeaveRuleSeed = {
  rule_type: LeaveStatutoryRule['rule_type'];
  leave_type_code: string | null;
  settings: Record<string, unknown>;
  legal_reference: string;
};

const MAINLAND_REFERENCE =
  'Employment and Labour Relations Act, 2004 (Cap. 366 R.E. 2019), Part III Sub-Part E (Leave) — TO VERIFY';

const MAINLAND_RULES: StatutoryLeaveRuleSeed[] = [
  {
    rule_type: 'annual_leave',
    leave_type_code: 'ANNUAL',
    settings: {
      minimum_days_per_cycle: 28,
      cycle_months: 12,
      eligibility_months: 6,
      protected_unused_days: 0,
    },
    legal_reference: 'ELRA 2004 s.31 (annual leave) — TO VERIFY',
  },
  {
    rule_type: 'sick_leave',
    leave_type_code: 'SICK',
    settings: {
      reference_period_months: 36,
      stages: [
        { days: 63, pay_percent: 100 },
        { days: 63, pay_percent: 50 },
      ],
      certificate_required_after_days: 0,
      eligibility_months: 6,
    },
    legal_reference: 'ELRA 2004 s.32 (sick leave) — TO VERIFY',
  },
  {
    rule_type: 'maternity_leave',
    leave_type_code: 'MATERNITY',
    settings: {
      standard_days: 84,
      multiple_birth_days: 100,
      pay_percent: 100,
      eligibility_months: 6,
      max_occurrences: 4,
      period_months: 600,
    },
    legal_reference: 'ELRA 2004 s.33 (maternity leave) — TO VERIFY',
  },
  {
    rule_type: 'paternity_leave',
    leave_type_code: 'PATERNITY',
    settings: {
      days: 3,
      within_days_of_birth: 7,
      pay_percent: 100,
      eligibility_months: 6,
    },
    legal_reference: 'ELRA 2004 s.34 (paternity leave) — TO VERIFY',
  },
];

const STATUTORY_LEAVE_TEMPLATES = [
  {
    jurisdiction: 'TZ-MAINLAND',
    name: 'Tanzania Mainland statutory leave (template — verify)',
    authority: MAINLAND_REFERENCE,
    rules: MAINLAND_RULES,
    test: false,
  },
  {
    jurisdiction: 'TZ-ZANZIBAR',
    name: 'Zanzibar statutory leave (empty template — enter verified values)',
    authority:
      'Employment Act, 2005 (Zanzibar) — values to be entered after legal verification',
    rules: [] as StatutoryLeaveRuleSeed[],
    test: false,
  },
];

/**
 * Draft, unverified statutory leave rule sets for HR/legal to verify and
 * activate. With LEAVE_STATUTORY_TEST_ACTIVATE=true outside production, an
 * explicitly labelled TEST copy of the Mainland rules is activated so the
 * statutory engine can be exercised in development and test. Needs the
 * company's leave types.
 */
export async function provisionTzStatutoryLeaveDrafts(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const setRepository = manager.getRepository(LeaveStatutoryRuleSet);
  const ruleRepository = manager.getRepository(LeaveStatutoryRule);
  const production = [process.env.APP_ENV, process.env.NODE_ENV].some(
    (value) => value?.trim().toLowerCase() === 'production',
  );
  const templates = [...STATUTORY_LEAVE_TEMPLATES];
  if (process.env.LEAVE_STATUTORY_TEST_ACTIVATE === 'true' && !production) {
    templates.push({
      jurisdiction: 'TZ-TEST',
      name: 'TEST ONLY — Tanzania Mainland template values (not legal advice)',
      authority: `${MAINLAND_REFERENCE} [TEST CONFIGURATION]`,
      rules: MAINLAND_RULES,
      test: true,
    });
  }
  const types = new Map(
    (
      await manager.getRepository(LeaveType).find({
        where: { company_id: company.id },
        select: ['id', 'code'],
      })
    ).map((type) => [type.code.toUpperCase(), type.id]),
  );

  let createdSets = 0;
  for (const template of templates) {
    const existing = await setRepository.findOne({
      where: {
        company_id: company.id,
        jurisdiction_code: template.jurisdiction,
        name: template.name,
      },
    });
    if (existing) continue;
    const { max } = (await setRepository
      .createQueryBuilder('set')
      .select('MAX(set.version_no)', 'max')
      .where('set.company_id = :companyId', { companyId: company.id })
      .andWhere('set.jurisdiction_code = :jurisdiction', {
        jurisdiction: template.jurisdiction,
      })
      .getRawOne<{ max: string | number | null }>()) ?? { max: null };
    const set = await setRepository.save(
      setRepository.create({
        company_id: company.id,
        jurisdiction_code: template.jurisdiction,
        name: template.name,
        version_no: Number(max ?? 0) + 1,
        status: template.test ? 'active' : 'draft',
        effective_from: template.test ? '2000-01-01' : null,
        legal_authority: template.authority,
        legal_references: [
          {
            title: template.authority,
            citation:
              'Template — verify against the current Act and amendments',
          },
        ],
        verification_status: 'unverified',
        is_test_configuration: template.test,
        change_reason: template.test
          ? 'TEST configuration for development/test environments only'
          : 'Draft template: values require legal verification before activation',
      }),
    );
    const usable = template.rules.filter(
      (rule) => !rule.leave_type_code || types.has(rule.leave_type_code),
    );
    await ruleRepository.save(
      usable.map((rule) =>
        ruleRepository.create({
          rule_set_id: set.id,
          rule_type: rule.rule_type,
          leave_type_id: rule.leave_type_code
            ? (types.get(rule.leave_type_code) ?? null)
            : null,
          settings: rule.settings,
          legal_reference: rule.legal_reference,
        }),
      ),
    );
    createdSets += 1;
  }
  options.log(
    'StatutoryLeave',
    `Created ${createdSets} draft statutory leave rule set(s) (${templates.length - createdSets} already existed, left unchanged) for company "${company.name}"`,
  );
}
