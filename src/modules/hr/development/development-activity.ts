import type { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import type { EngagementService } from '../engagement/engagement.service';
import { PayrollMoney } from '../payroll/services/payroll-money.util';
import { payrollBusinessDate } from '../payroll/services/payroll-setup.helpers';
import type { TrainingService } from '../training/training.service';
import type { DevelopmentOverviewDto } from './development-overview.dto';
import { measurements, rate, reportSection } from './development-performance';

const nominations = ['SUBMITTED', 'REVIEWED'];
const approvedRewards = ['APPROVED', 'SCHEDULED', 'DELIVERED'];
const money = (amount: string | null | undefined) =>
  PayrollMoney.toCents(amount ?? '0');
const display = (amount: bigint) => PayrollMoney.fromCents(amount);

type Recipient = {
  employeeName: string;
  employeeId?: number;
  departmentId?: number | null;
  amount?: string | null;
  paymentStatus?: string;
  awardGranted?: boolean;
};

async function filteredRecipients(
  db: DataSource,
  companyId: number,
  records: Array<{ recipients: Recipient[] }>,
  filters: DevelopmentOverviewDto,
) {
  const ids = [
    ...new Set(
      records.flatMap((record) =>
        record.recipients.flatMap((row) => row.employeeId ?? []),
      ),
    ),
  ];
  const employees = await db.query<Array<{ id: number }>>(
    `SELECT id FROM employees WHERE company_id = $1 AND id = ANY($2::int[])
    AND ($3::int IS NULL OR primary_branch_id = $3)`,
    [companyId, ids, filters.branchId ?? null],
  );
  const allowed = new Set(employees.map((row) => row.id));
  return (person: Recipient) =>
    Boolean(person.employeeId && allowed.has(person.employeeId)) &&
    (!filters.employeeId || filters.employeeId === person.employeeId) &&
    (!filters.departmentId || filters.departmentId === person.departmentId);
}

export async function recognitionOverview(
  db: DataSource,
  engagement: EngagementService,
  actor: AuthenticatedUser,
  filters: DevelopmentOverviewDto,
) {
  const [recognition, awards, categories] = await Promise.all([
    engagement.list(actor, true, 'RECOGNITION', 'engagement:read', 0, filters),
    engagement.list(actor, true, 'AWARD', 'engagement:read', 0, filters),
    db.query<Array<{ id: number; name: string }>>(
      'SELECT id, name FROM engagement_category_versions WHERE company_id = $1',
      [actor.companyId],
    ),
  ]);
  const names = new Map(categories.map((row) => [row.id, row.name]));
  const cases = [...recognition.rows, ...awards.rows].flatMap((row) =>
    'categoryId' in row ? [row] : [],
  );
  const relevant = await filteredRecipients(
    db,
    actor.companyId!,
    cases,
    filters,
  );
  const departmentIds = cases.flatMap((row) =>
    (row.recipients as Recipient[])
      .filter(relevant)
      .flatMap((person) => person.departmentId ?? []),
  );
  const departments = await engagement.departmentTitles(actor, departmentIds);
  const group = new Map<
    string,
    { Category: string; Type: string; Status: string; Cases: number }
  >();
  const monthly = new Map<
    string,
    { Month: string; Type: string; Status: string; Cases: number }
  >();
  const departmentRows = new Map<
    string,
    { Department: string; Recognitions: number; Awards: number }
  >();
  let recognized = 0,
    granted = 0,
    pending = 0;
  for (const row of cases) {
    const recipients = (row.recipients as Recipient[]).filter(relevant);
    const category =
      typeof row.categoryId === 'number'
        ? (names.get(row.categoryId) ?? row.kind)
        : row.kind;
    const month = row.effectiveDate.slice(0, 7);
    const byCategory = JSON.stringify([category, row.kind, row.status]);
    const byMonth = JSON.stringify([month, row.kind, row.status]);
    const type = row.kind === 'AWARD' ? 'Award' : 'Recognition';
    const categoryGroup = group.get(byCategory) ?? {
      Category: category,
      Type: type,
      Status: row.status,
      Cases: 0,
    };
    categoryGroup.Cases++;
    group.set(byCategory, categoryGroup);
    const trend = monthly.get(byMonth) ?? {
      Month: month,
      Type: type,
      Status: row.status,
      Cases: 0,
    };
    trend.Cases++;
    monthly.set(byMonth, trend);
    if (nominations.includes(row.status)) pending++;
    if (
      row.kind === 'RECOGNITION' &&
      ['APPROVED', 'PUBLISHED'].includes(row.status)
    ) {
      recognized++;
      for (const id of new Set(
        recipients.map((person) => person.departmentId),
      )) {
        const department = departments.get(id ?? 0) ?? 'Unassigned';
        const total = departmentRows.get(department) ?? {
          Department: department,
          Recognitions: 0,
          Awards: 0,
        };
        total.Recognitions++;
        departmentRows.set(department, total);
      }
    }
    if (row.kind === 'AWARD')
      for (const recipient of recipients.filter(
        (person) => person.awardGranted,
      )) {
        granted++;
        const department =
          departments.get(recipient.departmentId ?? 0) ?? 'Unassigned';
        const total = departmentRows.get(department) ?? {
          Department: department,
          Recognitions: 0,
          Awards: 0,
        };
        total.Awards++;
        departmentRows.set(department, total);
      }
  }
  return [
    measurements('Recognition and awards overview', {
      Recognitions: recognized,
      'Awards granted': granted,
      'Pending nominations': pending,
    }),
    reportSection(
      'Recognition and award categories',
      ['Category', 'Type', 'Status', 'Cases'],
      [...group.values()],
    ),
    reportSection(
      'Recognition and awards by department',
      ['Department', 'Recognitions', 'Awards'],
      [...departmentRows.values()],
    ),
    reportSection(
      'Recognition and award trends',
      ['Month', 'Type', 'Status', 'Cases'],
      [...monthly.values()].sort((a, b) => a.Month.localeCompare(b.Month)),
    ),
  ];
}

export async function rewardsOverview(
  db: DataSource,
  engagement: EngagementService,
  actor: AuthenticatedUser,
  filters: DevelopmentOverviewDto,
  companyFinance: boolean,
) {
  const [register, categories, budgets] = await Promise.all([
    engagement.list(actor, true, 'REWARD', 'engagement:finance', 0, filters),
    db.query<
      Array<{ id: number; policy: { currency?: string; rewardMode?: string } }>
    >(
      `SELECT id, policy
      FROM engagement_category_versions WHERE company_id = $1 AND kind = 'REWARD'`,
      [actor.companyId],
    ),
    companyFinance
      ? db.query<
          Array<{
            title: string;
            currency: string;
            limit: string;
            committed: string;
          }>
        >(
          `SELECT title, currency, "limit", committed
      FROM engagement_reward_budgets WHERE company_id = $1 AND starts_on <= $3::date AND ends_on >= $2::date ORDER BY title`,
          [actor.companyId, filters.from, filters.to],
        )
      : Promise.resolve([]),
  ]);
  const policies = new Map(categories.map((row) => [row.id, row.policy]));
  const relevant = await filteredRecipients(
    db,
    actor.companyId!,
    register.rows,
    filters,
  );
  const departments = await engagement.departmentTitles(
    actor,
    register.rows.flatMap((row) =>
      (row.recipients as Recipient[])
        .filter(relevant)
        .flatMap((person) => person.departmentId ?? []),
    ),
  );
  const amounts = new Map<
    string,
    { Department: string; Currency: string; approved: bigint; paid: bigint }
  >();
  const companyTotals = new Map<
    string,
    { Department: string; Currency: string; approved: bigint; paid: bigint }
  >();
  let pending = 0,
    noncash = 0,
    outstanding = 0;
  for (const reward of register.rows) {
    if (nominations.includes(reward.status)) pending++;
    if (!('categoryId' in reward) || !approvedRewards.includes(reward.status))
      continue;
    const policy = policies.get(reward.categoryId);
    for (const person of (reward.recipients as Recipient[]).filter(relevant)) {
      if (policy?.rewardMode === 'NON_CASH') {
        noncash++;
        continue;
      }
      if (!policy?.currency || person.amount == null) continue;
      const Department =
        departments.get(person.departmentId ?? 0) ?? 'Unassigned';
      const Currency = policy.currency;
      const key = JSON.stringify([Department, Currency]);
      const regional = amounts.get(key) ?? {
        Department,
        Currency,
        approved: 0n,
        paid: 0n,
      };
      const company = companyTotals.get(Currency) ?? {
        Department: 'Company total',
        Currency,
        approved: 0n,
        paid: 0n,
      };
      const amount = money(person.amount);
      regional.approved += amount;
      company.approved += amount;
      if (person.paymentStatus === 'PAID') {
        regional.paid += amount;
        company.paid += amount;
      } else outstanding++;
      amounts.set(key, regional);
      companyTotals.set(Currency, company);
    }
  }
  const sections = [
    measurements('Reward overview', {
      'Pending reward approvals': pending,
      'Outstanding cash payments': outstanding,
      'Approved noncash grants': noncash,
    }),
    reportSection(
      'Reward expenditure',
      [
        'Department',
        'Currency',
        'Approved cash',
        'Confirmed paid',
        'Outstanding',
      ],
      [...companyTotals.values(), ...amounts.values()].map(
        ({ Department, Currency, approved, paid }) => ({
          Department,
          Currency,
          'Approved cash': display(approved),
          'Confirmed paid': display(paid),
          Outstanding: display(approved - paid),
        }),
      ),
      'The date range is applied to the reward effective date.',
    ),
  ];
  if (
    companyFinance &&
    !filters.branchId &&
    !filters.departmentId &&
    !filters.employeeId &&
    !filters.status
  )
    sections.push(
      reportSection(
        'Reward budget utilization',
        ['Budget', 'Currency', 'Limit', 'Committed', 'Utilization %'],
        budgets.map((row) => ({
          Budget: row.title,
          Currency: row.currency,
          Limit: row.limit,
          Committed: row.committed,
          'Utilization %': rate(Number(row.committed), Number(row.limit)),
        })),
      ),
    );
  return sections;
}

export async function trainingOverview(
  db: DataSource,
  training: TrainingService,
  actor: AuthenticatedUser,
  filters: DevelopmentOverviewDto,
  allowed: number[] | null,
  roster: boolean,
  finance: boolean,
  includeEmployeeHours: boolean,
) {
  const today = payrollBusinessDate();
  const companyId = actor.companyId!;
  const canReviewNeeds = actor.permissions.includes('training:manage');
  const organizationFiltered = Boolean(
    filters.branchId || filters.departmentId || filters.employeeId,
  );
  if (!roster && organizationFiltered) return [];
  const [rows, compliance, needs, programs, budgets, expiring] =
    await Promise.all([
      training.calendar(actor, true, filters.from, filters.to, filters),
      roster &&
      (canReviewNeeds || actor.permissions.includes('training:export'))
        ? training.mandatoryCompliance(
            actor,
            { ...filters, to: filters.to < today ? filters.to : today },
            canReviewNeeds ? 'training:manage' : 'training:export',
          )
        : [],
      roster && canReviewNeeds ? training.needs(actor, false, filters) : [],
      !organizationFiltered && !filters.status && allowed === null
        ? db.query<Array<{ total: number }>>(
            `SELECT COUNT(DISTINCT code)::int AS total
      FROM training_program_versions WHERE company_id = $1 AND effective_from <= $2`,
            [companyId, filters.to],
          )
        : [],
      finance && !organizationFiltered && !filters.status
        ? db.query<
            Array<{
              title: string;
              currency: string;
              limit: string;
              committed: string;
              spent: string;
            }>
          >(
            `
      SELECT title, currency, "limit", committed, spent FROM training_budgets WHERE company_id = $1
        AND starts_on <= $3::date AND ends_on >= $2::date ORDER BY title`,
            [companyId, filters.from, filters.to],
          )
        : [],
      roster
        ? db.query<Array<{ total: number }>>(
            `SELECT COUNT(*)::int AS total FROM training_certificates cert
      JOIN employees employee ON employee.company_id = cert.company_id AND employee.id = cert.employee_id
      WHERE cert.company_id = $1 AND cert.revoked_at IS NULL AND cert.expires_on BETWEEN $2::date AND $2::date + 30
        AND ($3::int[] IS NULL OR cert.employee_id = ANY($3)) AND ($4::int IS NULL OR employee.primary_branch_id = $4)
        AND ($5::int IS NULL OR employee.primary_department_id = $5) AND ($6::int IS NULL OR cert.employee_id = $6)
        AND NOT EXISTS (SELECT 1 FROM training_certificates renewal WHERE renewal.company_id = cert.company_id
          AND renewal.replaces_id = cert.id AND renewal.revoked_at IS NULL)`,
            [
              companyId,
              today,
              allowed,
              filters.branchId ?? null,
              filters.departmentId ?? null,
              filters.employeeId ?? null,
            ],
          )
        : [],
    ]);
  const sessions = rows.map((row) => row.id);
  const sessionStates = new Map(rows.map((row) => [row.id, row]));
  const rosterRows = roster
    ? await db.query<
        Array<{
          employee_id: number;
          name: string;
          status: string;
          session_id: number;
          hours: string;
        }>
      >(
        `
    SELECT person.employee_id, person.employee_name AS name, person.status, person.session_id,
      COALESCE(GREATEST(0, EXTRACT(epoch FROM person.verified_to - person.verified_from)) / 3600, 0)::text AS hours
    FROM training_participants person JOIN employees employee ON employee.company_id = person.company_id AND employee.id = person.employee_id
    WHERE person.company_id = $1 AND person.session_id = ANY($2::int[]) AND ($3::int[] IS NULL OR person.employee_id = ANY($3))
      AND ($4::int IS NULL OR employee.primary_branch_id = $4) AND ($5::int IS NULL OR person.department_id = $5)
      AND ($6::int IS NULL OR person.employee_id = $6)`,
        [
          companyId,
          sessions,
          allowed,
          filters.branchId ?? null,
          filters.departmentId ?? null,
          filters.employeeId ?? null,
        ],
      )
    : [];
  const enrollmentStates = new Set([
    'CONFIRMED',
    'ATTENDED',
    'PARTIAL',
    'ABSENT',
    'FAILED',
    'COMPLETED',
  ]);
  const assigned = rosterRows.filter(
    (row) =>
      enrollmentStates.has(row.status) &&
      sessionStates.get(row.session_id)?.status !== 'CANCELLED',
  );
  const completed = assigned.filter((row) => row.status === 'COMPLETED').length;
  const instant = new Date();
  const attending = assigned.filter((row) => {
    const session = sessionStates.get(row.session_id)!;
    return (
      session.status === 'SCHEDULED' &&
      session.startsAt <= instant &&
      instant < session.endsAt &&
      row.status !== 'ABSENT'
    );
  });
  const hours = new Map<number, { Employee: string; Hours: number }>();
  for (const row of rosterRows) {
    if (Number(row.hours) <= 0) continue;
    const employee = hours.get(row.employee_id) ?? {
      Employee: row.name,
      Hours: 0,
    };
    employee.Hours += Number(row.hours);
    hours.set(row.employee_id, employee);
  }
  const qualified = (compliance as Array<{ status: string }>).filter(
    (row) => row.status === 'COMPLIANT',
  ).length;
  const sections = [
    measurements(
      'Training overview',
      {
        'Training programs':
          programs[0]?.total ?? new Set(rows.map((row) => row.programId)).size,
        'Upcoming sessions': rows.filter(
          (row) => row.status === 'SCHEDULED' && row.startsAt > instant,
        ).length,
        ...(roster
          ? {
              'Employees assigned': new Set(
                assigned.map((row) => row.employee_id),
              ).size,
              'Employees currently attending': new Set(
                attending.map((row) => row.employee_id),
              ).size,
              Completions: completed,
              'Completion rate %': rate(completed, assigned.length),
              'Certifications expiring within 30 days': expiring[0]?.total ?? 0,
              'Verified hours': Number(
                [...hours.values()]
                  .reduce((sum, row) => sum + row.Hours, 0)
                  .toFixed(2),
              ),
            }
          : {}),
        ...(roster &&
        (canReviewNeeds || actor.permissions.includes('training:export'))
          ? {
              'Mandatory requirements': compliance.length,
              'Mandatory training compliance %': rate(
                qualified,
                compliance.length,
              ),
            }
          : {}),
        ...(roster && canReviewNeeds
          ? { 'Current outstanding training needs': needs.length }
          : {}),
      },
      'Upcoming and current activity is evaluated at the time of the report. Mandatory training compliance is measured at the end of the reporting range or today, whichever is earlier.',
    ),
  ];
  if (includeEmployeeHours && roster)
    sections.push(
      reportSection(
        'Training hours per employee',
        ['Employee', 'Hours'],
        [...hours.values()]
          .sort((a, b) => a.Employee.localeCompare(b.Employee))
          .map((row) => ({ ...row, Hours: Number(row.Hours.toFixed(2)) })),
      ),
    );
  if (finance && !organizationFiltered) {
    const spent = await db.query<Array<{ currency: string; spent: string }>>(
      `SELECT COALESCE(budget.currency,'TZS') AS currency,
      SUM(session.actual_cost)::text AS spent FROM training_sessions session
      LEFT JOIN training_budgets budget ON budget.company_id = session.company_id AND budget.id = session.budget_id
      WHERE session.company_id = $1 AND session.id = ANY($2::int[]) AND session.status = 'COMPLETED' AND session.actual_cost IS NOT NULL
      GROUP BY COALESCE(budget.currency,'TZS')`,
      [companyId, sessions],
    );
    sections.push(
      reportSection(
        'Training expenditure',
        ['Currency', 'Actual cost'],
        spent.map((row) => ({
          Currency: row.currency,
          'Actual cost': row.spent,
        })),
      ),
    );
  }
  if (finance && !organizationFiltered && !filters.status)
    sections.push(
      reportSection(
        'Training budget utilization',
        ['Budget', 'Currency', 'Limit', 'Committed', 'Spent', 'Utilization %'],
        budgets.map((row) => ({
          Budget: row.title,
          Currency: row.currency,
          Limit: row.limit,
          Committed: row.committed,
          Spent: row.spent,
          'Utilization %': rate(Number(row.spent), Number(row.limit)),
        })),
      ),
    );
  return sections;
}
