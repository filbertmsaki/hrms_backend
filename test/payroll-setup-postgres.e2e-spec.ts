import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserPermission } from '../src/modules/companies/entities/company-user-permission.entity';
import { provisionPayroll } from '../src/modules/companies/templates/payroll';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

type Scheme = {
  id: number;
  code: string;
  isActive: boolean;
  version: number;
  versions: Array<{ id: number; status: string; version: number }>;
  current_version_id: number | null;
};
type Structure = { id: number; code: string; status: string; version: number };

/**
 * Payroll → Setup against real Postgres: the seeded company configuration,
 * approval of statutory versions and salary structures,
 * optimistic locking, and the setup status that gates employee enrollment.
 */
describe('Payroll setup (e2e, real Postgres)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let companyId: number;
  const userIds: number[] = [];
  const membershipIds = new Map<string, number>();
  const password = 'PayrollSetup!2026';
  let maker: string;
  let checker: string;
  let soloHr: string;
  let otherPreparer: string;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const company = await dataSource.getRepository(Company).save({
      name: `E2E Payroll Setup ${suffix}`,
      slug: `e2e-payroll-setup-${suffix}`,
      status: 'active',
    });
    companyId = company.id;
    await provisionPayroll(dataSource.manager, company, {
      mode: 'active',
      overrides: { payroll: { employerSector: 'PRIVATE' } },
      log: () => undefined,
    });

    const login = async (label: string, permissionNames: string[]) => {
      const email = `payroll.setup.${label}.${suffix}@example.com`;
      const user = await dataSource.getRepository(User).save({
        user_no: `E2E-PS-${label}-${suffix}`.slice(0, 20),
        first_name: 'Payroll',
        last_name: label,
        phone: `+2557${label.length}${suffix}`.slice(0, 20),
        email,
        password: await hashPassword(password),
        status: 'active',
        user_type: 'COMPANY_USER',
        is_email_verified: true,
        auth_token_version: 1,
      });
      userIds.push(user.id);
      const membership = await dataSource.getRepository(CompanyUser).save({
        company_id: companyId,
        user_id: user.id,
        status: 'active',
        is_default: true,
      });
      membershipIds.set(label, membership.id);
      const permissions = await dataSource
        .getRepository(Permission)
        .findBy(permissionNames.map((name) => ({ name })));
      expect(permissions).toHaveLength(permissionNames.length);
      await dataSource.getRepository(CompanyUserPermission).save(
        permissions.map((permission) => ({
          company_user_id: membership.id,
          permission_id: permission.id,
        })),
      );
      const response = await request(app.getHttpServer() as App)
        .post('/api/auth/login')
        .send({ email, password })
        .expect(201);
      return 'Bearer ' + (response.body.access_token as string);
    };
    maker = await login('maker', ['payroll:config', 'payroll:config-read']);
    checker = await login('checker', [
      'payroll:config-read',
      'payroll:statutory-approve',
      'payroll:structure-approve',
    ]);
    soloHr = await login('solohr', [
      'payroll:config',
      'payroll:config-read',
      'payroll:statutory-approve',
      'payroll:structure-approve',
    ]);
    otherPreparer = await login('otherprep', [
      'payroll:config',
      'payroll:config-read',
    ]);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized && companyId) {
      for (const table of [
        'payroll_approval_levels',
        'payroll_approval_workflows',
        'payroll_accounting_mappings',
        'payroll_gl_accounts',
        'payroll_policies',
        'salary_structure_lines',
        'salary_structures',
        'salary_grades',
        'salary_components',
        'statutory_tax_bands',
        'statutory_scheme_versions',
        'statutory_schemes',
        'payroll_periods',
        'payroll_calendars',
        'payroll_settings',
        'payroll_audit_logs',
      ])
        await dataSource.query(`DELETE FROM "${table}" WHERE company_id = $1`, [
          companyId,
        ]);
      await dataSource.query(
        'DELETE FROM company_user_permissions WHERE company_user_id IN (SELECT id FROM company_users WHERE company_id = $1)',
        [companyId],
      );
      await dataSource.query(
        'DELETE FROM company_users WHERE company_id = $1',
        [companyId],
      );
      if (userIds.length)
        await dataSource.query('DELETE FROM users WHERE id = ANY($1)', [
          userIds,
        ]);
      await dataSource.query('DELETE FROM companies WHERE id = $1', [
        companyId,
      ]);
    }
    await app?.close();
  });

  const api = (path: string) => '/api/payroll/setup' + path;
  const http = () => request(app.getHttpServer() as App);
  const step = (
    body: { steps: Array<{ key: string; complete: boolean }> },
    key: string,
  ) => body.steps.find((item) => item.key === key);

  const previousWeekday = (year: number, month: number, day: number) => {
    const date = new Date(Date.UTC(year, month - 1, day));
    while ([0, 6].includes(date.getUTCDay())) {
      date.setUTCDate(date.getUTCDate() - 1);
    }
    return date.toISOString().slice(0, 10);
  };

  it('seeds the Tanzania Mainland configuration with statutory items awaiting approval', async () => {
    const settings = await http()
      .get(api('/settings'))
      .set('Authorization', maker)
      .expect(200);
    expect(settings.body.configured).toBe(true);
    expect(settings.body.settings).toMatchObject({
      countryCode: 'TZ',
      jurisdictionCode: 'TZ_MAINLAND',
      currency: 'TZS',
      paymentDay: 25,
      cutoffDay: 20,
      prorationMethod: 'CALENDAR_DAYS',
      status: 'ACTIVE',
    });

    const calendars = await http()
      .get(api('/calendars'))
      .set('Authorization', maker)
      .expect(200);
    const calendar = (
      calendars.body as Array<{ id: number; startDate: string }>
    )[0];
    expect(calendar).toMatchObject({
      code: 'MONTHLY',
      status: 'ACTIVE',
      nonWorkingDayRule: 'PREVIOUS_WORKING_DAY',
    });
    const year = Number(calendar.startDate.slice(0, 4));
    expect(year).toBe(new Date().getFullYear());
    const periods = await http()
      .get(api(`/calendars/${calendar.id}/periods`))
      .set('Authorization', maker)
      .expect(200);
    expect(periods.body).toHaveLength(12);
    expect(periods.body[1]).toMatchObject({
      sequence: 2,
      cutoffDate: previousWeekday(year, 2, 20),
      paymentDate: previousWeekday(year, 2, 25),
      status: 'SCHEDULED',
    });

    const status = await http()
      .get(api('/status'))
      .set('Authorization', maker)
      .expect(200);
    expect(status.body.complete).toBe(false);
    expect(step(status.body, 'general')?.complete).toBe(true);
    expect(step(status.body, 'statutory')?.complete).toBe(false);
    expect(step(status.body, 'structures')?.complete).toBe(false);

    // The checker can read but not change configuration.
    await http()
      .put(api('/settings'))
      .set('Authorization', checker)
      .send({})
      .expect(403);
  });

  it('allows an authorized submitter to approve statutory versions after rate verification', async () => {
    const list = async () =>
      (
        await http()
          .get(api('/statutory/schemes'))
          .set('Authorization', maker)
          .expect(200)
      ).body as Scheme[];
    const schemes = await list();
    expect(schemes.map((scheme) => scheme.code).sort()).toEqual(
      ['HESLB', 'NHIF', 'NSSF', 'PAYE', 'PSSSF', 'SDL', 'WCF'].sort(),
    );
    const paye = schemes.find((scheme) => scheme.code === 'PAYE')!;
    const draft = paye.versions[0];
    expect(draft.status).toBe('DRAFT');

    // A scheme cannot be switched on before a version is approved.
    await http()
      .patch(api(`/statutory/schemes/${paye.id}`))
      .set('Authorization', maker)
      .send({ is_active: true })
      .expect(400);

    await http()
      .post(api(`/statutory/versions/${draft.id}/submit`))
      .set('Authorization', maker)
      .expect(201);
    // The maker cannot approve (no permission); the checker must verify rates.
    await http()
      .post(api(`/statutory/versions/${draft.id}/approve`))
      .set('Authorization', maker)
      .send({ rates_verified: true })
      .expect(403);
    await http()
      .post(api(`/statutory/versions/${draft.id}/approve`))
      .set('Authorization', checker)
      .send({ rates_verified: false })
      .expect(400);
    await http()
      .post(api(`/statutory/versions/${draft.id}/approve`))
      .set('Authorization', checker)
      .send({ rates_verified: true, note: 'Checked against TRA rates' })
      .expect(201);

    for (const scheme of schemes) {
      if (scheme.code !== 'PAYE') {
        const id = scheme.versions[0].id;
        const approver = scheme.code === 'NSSF' ? soloHr : checker;
        await http()
          .post(api(`/statutory/versions/${id}/submit`))
          .set('Authorization', scheme.code === 'NSSF' ? soloHr : maker)
          .expect(201);
        if (scheme.code === 'NSSF') {
          await http()
            .post(api(`/statutory/versions/${id}/approve`))
            .set('Authorization', soloHr)
            .send({ rates_verified: false })
            .expect(400);
        }
        await http()
          .post(api(`/statutory/versions/${id}/approve`))
          .set('Authorization', approver)
          .send({ rates_verified: true })
          .expect(201);
      }
      const current = (await list()).find((item) => item.id === scheme.id)!;
      await http()
        .patch(api(`/statutory/schemes/${scheme.id}`))
        .set('Authorization', maker)
        .send({ is_active: true, expected_version: current.version })
        .expect(200);
    }

    // A stale optimistic-lock version is refused.
    await http()
      .patch(api(`/statutory/schemes/${paye.id}`))
      .set('Authorization', maker)
      .send({ name: 'Pay As You Earn', expected_version: 0 })
      .expect(409);

    // 2.3M gross with NSSF: 230,000 pension first, PAYE on 2,070,000.
    const preview = await http()
      .post(api('/statutory/preview'))
      .set('Authorization', maker)
      .send({ gross: '2300000', basic: '2300000', memberships: ['NSSF'] })
      .expect(201);
    expect(preview.body.taxable_income).toBe('2070000.00');
    const lines = preview.body.lines as Array<{
      scheme_code: string;
      employee_amount: string;
    }>;
    expect(
      lines.find((line) => line.scheme_code === 'PAYE')?.employee_amount,
    ).toBe('449000.00');
    expect(
      lines.find((line) => line.scheme_code === 'NSSF')?.employee_amount,
    ).toBe('230000.00');
  });

  it('allows an authorized submitter to approve a salary structure', async () => {
    const structures = (
      await http()
        .get(api('/salary-structures'))
        .set('Authorization', maker)
        .expect(200)
    ).body as Structure[];
    expect(structures).toHaveLength(7);
    const str003 = structures.find((item) => item.code === 'STR003')!;
    expect(str003.status).toBe('DRAFT');

    const preview = await http()
      .get(api(`/salary-structures/${str003.id}/preview`))
      .query({ basic: '2000000' })
      .set('Authorization', maker)
      .expect(200);
    // Basic 2M + housing 20% + transport, meal, communication, responsibility.
    expect(preview.body.gross_pay).toBe('2800000.00');

    await http()
      .post(api(`/salary-structures/${str003.id}/submit`))
      .set('Authorization', maker)
      .expect(201);
    const ownPending = await http()
      .get(api(`/salary-structures/${str003.id}`))
      .set('Authorization', maker)
      .expect(200);
    expect(ownPending.body.can_approve).toBe(true);
    const otherPending = await http()
      .get(api(`/salary-structures/${str003.id}`))
      .set('Authorization', otherPreparer)
      .expect(200);
    expect(otherPending.body.can_approve).toBe(false);
    await http()
      .post(api(`/salary-structures/${str003.id}/approve`))
      .set('Authorization', otherPreparer)
      .expect(403);
    await http()
      .post(api(`/salary-structures/${str003.id}/approve`))
      .set('Authorization', maker)
      .expect(201);
    const approved = await http()
      .get(api(`/salary-structures/${str003.id}`))
      .set('Authorization', maker)
      .expect(200);
    expect(approved.body).toMatchObject({ code: 'STR003', status: 'ACTIVE' });

    // A new version copies the lines into a draft that starts later.
    const targetDate = approved.body.effectiveFrom as string;
    const midyear = `${targetDate.slice(0, 4)}-07-01`;
    const next = await http()
      .post(api(`/salary-structures/${str003.id}/versions`))
      .set('Authorization', maker)
      .send({ effective_from: midyear, change_reason: 'Mid-year review' })
      .expect(201);
    const draft = await http()
      .get(api(`/salary-structures/${next.body.id}`))
      .set('Authorization', maker)
      .expect(200);
    expect(draft.body).toMatchObject({
      code: 'STR003',
      versionNumber: 2,
      status: 'DRAFT',
      minimumBasic: '1500000.00',
    });
    expect(draft.body.lines).toHaveLength(approved.body.lines.length);

    const status = await http()
      .get(api('/status'))
      .query({ target_date: midyear })
      .set('Authorization', maker)
      .expect(200);
    expect(step(status.body, 'statutory')?.complete).toBe(true);
    expect(step(status.body, 'structures')?.complete).toBe(true);

    const audit = await http()
      .get(api('/audit'))
      .set('Authorization', maker)
      .expect(200);
    expect(audit.body.length).toBeGreaterThan(0);
  });

  it('requires setup to cover the selected date and appends periods without regenerating existing months', async () => {
    const calendars = await http()
      .get(api('/calendars'))
      .set('Authorization', maker)
      .expect(200);
    const calendar = calendars.body[0] as {
      id: number;
      endDate: string;
      version: number;
    };
    const year = Number(calendar.endDate.slice(0, 4)) + 1;
    const target_date = `${year}-01-01`;
    const periodsPath = api(`/calendars/${calendar.id}/periods`);
    const previous = await http()
      .get(periodsPath)
      .set('Authorization', maker)
      .expect(200);
    const status = () =>
      http()
        .get(api('/status'))
        .query({ target_date })
        .set('Authorization', maker)
        .expect(200);
    const initial = await status();
    expect(initial.body.target_date).toBe(target_date);
    expect(step(initial.body, 'calendars')?.complete).toBe(false);

    const extension = await http()
      .post(api(`/calendars/${calendar.id}/extend`))
      .set('Authorization', maker)
      .send({
        end_date: `${year}-12-31`,
        payment_day: 26,
        cutoff_day: 19,
        expected_version: calendar.version,
      })
      .expect(201);
    const extended = await http()
      .get(periodsPath)
      .set('Authorization', maker)
      .expect(200);
    expect(extended.body.slice(0, 12)).toEqual(previous.body);
    expect(extended.body).toHaveLength(24);
    expect(extended.body[12]).toMatchObject({
      sequence: 13,
      startDate: target_date,
      cutoffDate: previousWeekday(year, 1, 19),
      paymentDate: previousWeekday(year, 1, 26),
      status: 'SCHEDULED',
    });
    await http()
      .post(api(`/calendars/${calendar.id}/recalculate-dates`))
      .set('Authorization', maker)
      .send({ expected_version: extension.body.version })
      .expect(201, { updated: 0 });
    await http()
      .get(periodsPath)
      .set('Authorization', maker)
      .expect(200, extended.body);
    expect(step((await status()).body, 'calendars')?.complete).toBe(true);
    await http()
      .post(api(`/calendars/${calendar.id}/extend`))
      .set('Authorization', maker)
      .send({
        end_date: `${year + 1}-12-31`,
        expected_version: calendar.version,
      })
      .expect(409);
  });

  it('keeps manual dates and period IDs during date-only edits, then resets to the new defaults', async () => {
    const create = await http()
      .post(api('/calendars'))
      .set('Authorization', maker)
      .send({
        code: 'MANUAL-DATES',
        name: 'Date override calendar',
        frequency: 'MONTHLY',
        start_date: '2027-01-01',
        end_date: '2027-03-31',
        payment_day: 25,
        cutoff_day: 20,
        non_working_day_rule: 'NO_ADJUSTMENT',
      })
      .expect(201);
    const calendar = create.body as { id: number; version: number };
    const calendarPath = api(`/calendars/${calendar.id}`);
    const periods = () =>
      http()
        .get(`${calendarPath}/periods`)
        .set('Authorization', maker)
        .expect(200);
    const original = (await periods()).body as Array<{
      id: number;
      version: number;
    }>;
    const firstPath = `${calendarPath}/periods/${original[0].id}/dates`;
    const manual = {
      payment_date: '2027-01-26',
      cutoff_date: '2027-01-19',
      expected_version: original[0].version,
    };
    await http()
      .patch(firstPath)
      .set('Authorization', maker)
      .send({ ...manual, reason: '   ' })
      .expect(400);
    await http()
      .patch(firstPath)
      .set('Authorization', maker)
      .send({ ...manual, reason: 'Confirmed with Finance' })
      .expect(200);
    const edited = await http()
      .patch(calendarPath)
      .set('Authorization', maker)
      .send({
        expected_version: calendar.version,
        payment_day: 27,
        cutoff_day: 21,
      })
      .expect(200);
    const changed = (await periods()).body as Array<{
      id: number;
      version: number;
    }>;
    expect(changed.map(({ id }) => id)).toEqual(original.map(({ id }) => id));
    expect(changed[0]).toMatchObject({
      paymentDate: '2027-01-26',
      cutoffDate: '2027-01-19',
      datesOverridden: true,
      overrideReason: 'Confirmed with Finance',
    });
    expect(changed[1]).toMatchObject({
      paymentDate: '2027-02-27',
      cutoffDate: '2027-02-21',
      datesOverridden: false,
    });
    await http()
      .patch(calendarPath)
      .set('Authorization', maker)
      .send({ expected_version: edited.body.version, end_date: '2027-04-30' })
      .expect(400);
    const reset = await http()
      .patch(firstPath)
      .set('Authorization', maker)
      .send({ reset: true, expected_version: changed[0].version })
      .expect(200);
    expect(reset.body).toMatchObject({
      id: original[0].id,
      paymentDate: '2027-01-27',
      cutoffDate: '2027-01-21',
      datesOverridden: false,
      overrideReason: null,
    });
  });

  it('applies company schedule settings to inherited periods and preserves a manual date', async () => {
    const headers = { Authorization: maker };
    const created = await http()
      .post(api('/calendars'))
      .set(headers)
      .send({
        code: 'GENERAL-INHERITED',
        name: 'Inherited date rules',
        frequency: 'MONTHLY',
        start_date: '2028-01-01',
        end_date: '2028-02-29',
        payment_day: 30,
        cutoff_day: 28,
        non_working_day_rule: 'NO_ADJUSTMENT',
        inherit_company_days: true,
      })
      .expect(201);
    const periods = api(`/calendars/${created.body.id}/periods`);
    const before = (await http().get(periods).set(headers).expect(200)).body;
    await http()
      .patch(`${periods}/${before[0].id}/dates`)
      .set(headers)
      .send({
        expected_version: before[0].version,
        payment_date: '2028-01-26',
        cutoff_date: '2028-01-19',
        reason: 'Approved January payment schedule',
      })
      .expect(200);
    const current = (
      await http().get(api('/settings')).set(headers).expect(200)
    ).body.settings;
    await http()
      .put(api('/settings'))
      .set(headers)
      .send({
        expected_version: current.version,
        country_code: current.countryCode,
        jurisdiction_code: current.jurisdictionCode,
        currency: current.currency,
        payroll_frequency: 'MONTHLY',
        financial_year_start_month: 7,
        opening_period_start: '2028-02-01',
        run_reference_format: 'PAY-{period}-{run}',
        processing_lead_days: 2,
        payment_day: 27,
        cutoff_day: 21,
        proration_method: current.prorationMethod,
        decimal_precision: 1,
        rounding_mode: 'HALF_EVEN',
        payment_method: current.paymentMethod,
        negative_net_salary_policy: 'REVIEW',
        payroll_approval_required: current.payrollApprovalRequired,
        salary_structure_approval_required:
          current.salaryStructureApprovalRequired,
        automatic_employee_enrollment: current.automaticEmployeeEnrollment,
      })
      .expect(200);
    const after = (await http().get(periods).set(headers).expect(200)).body;
    expect(after[0]).toMatchObject({
      id: before[0].id,
      paymentDate: '2028-01-26',
      beforeOpeningPeriod: true,
    });
    expect(after[1]).toMatchObject({
      id: before[1].id,
      paymentDate: '2028-02-27',
      cutoffDate: '2028-02-21',
      processingDate: '2028-02-25',
      beforeOpeningPeriod: false,
      financialYear: { year: 2027 },
      taxYear: { year: 2028 },
    });
  });

  it('reports enrollment assignment conflicts without blocking unrelated payroll setup', async () => {
    const calendars = await http()
      .get(api('/calendars'))
      .set('Authorization', maker)
      .expect(200);
    const target_date = (calendars.body[0] as { startDate: string }).startDate;
    const level = {
      approver_type: 'USER',
      company_user_id: membershipIds.get('checker'),
    };
    const workflow = (levels: Array<typeof level & { name: string }>) =>
      http()
        .put(api('/approval-workflows/EMPLOYEE_ENROLLMENT'))
        .set('Authorization', maker)
        .send({
          name: 'Independent enrollment review',
          is_active: true,
          levels,
        })
        .expect(200);
    const status = () =>
      http()
        .get(api('/status'))
        .query({ target_date })
        .set('Authorization', maker)
        .expect(200);
    await workflow([
      { ...level, name: 'HR review' },
      { ...level, name: 'Finance review' },
    ]);
    expect(step((await status()).body, 'accounting')).toMatchObject({
      complete: true,
      warnings: expect.arrayContaining([
        'The enrollment approval chain needs a different person for each level.',
      ]),
    });
    await workflow([{ ...level, name: 'Final approval' }]);
    const ready = await status();
    expect(ready.body.complete).toBe(true);
    expect(ready.body.completed_steps).toBe(8);
  });

  it('deletes unused approved statutory versions and schemes while protecting linked schemes', async () => {
    const create = await http()
      .post(api('/statutory/schemes'))
      .set('Authorization', maker)
      .send({ code: 'E2E_DELETE', name: 'Delete test', scheme_type: 'PENSION' })
      .expect(201);
    const schemeId = create.body.id as number;
    const version = await http()
      .post(api(`/statutory/schemes/${schemeId}/versions`))
      .set('Authorization', maker)
      .send({
        effective_from: '2026-07-01',
        calculation_method: 'PERCENTAGE',
        calculation_base: 'BASIC',
        employee_rate: '1',
        contribution_frequency: 'MONTHLY',
        applicability: 'ALL_EMPLOYEES',
        deduct_before_paye: false,
        membership_number_required: false,
        generates_liability: true,
      })
      .expect(201);
    await http()
      .post(api(`/statutory/versions/${version.body.id}/submit`))
      .set('Authorization', maker)
      .expect(201);
    await http()
      .post(api(`/statutory/versions/${version.body.id}/approve`))
      .set('Authorization', checker)
      .send({ rates_verified: true })
      .expect(201);
    await http()
      .delete(api(`/statutory/versions/${version.body.id}`))
      .set('Authorization', maker)
      .expect(200);
    const schemes = (
      await http()
        .get(api('/statutory/schemes'))
        .set('Authorization', maker)
        .expect(200)
    ).body as Scheme[];
    expect(schemes.find((scheme) => scheme.id === schemeId)?.isActive).toBe(
      false,
    );
    const paye = schemes.find((scheme) => scheme.code === 'PAYE')!;
    await http()
      .delete(api(`/statutory/schemes/${paye.id}`))
      .set('Authorization', maker)
      .expect(400);
    await http()
      .delete(api(`/statutory/schemes/${schemeId}`))
      .set('Authorization', maker)
      .expect(200);
  });
});
