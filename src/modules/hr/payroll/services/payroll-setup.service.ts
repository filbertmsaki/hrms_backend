import { ConflictException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import { PayrollAuditLog, PayrollRun } from '../entities/payroll-run.entities';
import { PayrollRunStatusEnum, PayrollRunTypeEnum } from '../payroll.enums';

export interface SetupProgress {
  current_step: number;
  requires_activation: boolean;
  activated_run_id: number | null;
  activated_at: Date | null;
  activated_hash: string | null;
}

@Injectable()
export class PayrollSetupService {
  constructor(
    private readonly db: DataSource,
    private readonly access: HrAccessService,
  ) {}

  private async progress(manager: EntityManager, companyId: number) {
    const [row]: SetupProgress[] = await manager.query(
      'SELECT current_step, requires_activation, activated_run_id, activated_at, activated_hash FROM payroll_setup_progress WHERE company_id=$1',
      [companyId],
    );
    return row ?? null;
  }

  async assertOperational(companyId: number) {
    const progress = await this.progress(this.db.manager, companyId);
    if (progress?.requires_activation && !progress.activated_at)
      throw new ConflictException(
        'Complete payroll setup and activate the parallel test before processing live payroll.',
      );
  }

  async inspect(actor: AuthenticatedUser) {
    const companyId = this.access.ensureActorCompanyId(actor);
    return this.db.transaction('REPEATABLE READ', async (manager) => ({
      progress: await this.progress(manager, companyId),
      ...(await this.checks(manager, companyId)),
    }));
  }

  private async checks(manager: EntityManager, companyId: number) {
    const rehearsal = await manager.getRepository(PayrollRun).findOne({
      where: {
        companyId,
        runType: PayrollRunTypeEnum.PARALLEL_TEST,
        payrollGroupId: IsNull(),
      },
      order: { id: 'DESC' },
    });
    const [counts]: Record<string, number>[] = await manager.query(
      `SELECT
      (SELECT count(*)::int FROM payroll_calendars WHERE company_id=$1 AND status='ACTIVE') calendars,
      (SELECT count(*)::int FROM payroll_periods WHERE company_id=$1) periods,
      (SELECT count(*)::int FROM statutory_rule_versions v JOIN statutory_schemes s ON s.id=v.scheme_id AND s.company_id=v.company_id
        WHERE v.company_id=$1 AND v.status='APPROVED' AND s.status='ACTIVE'
        AND COALESCE((SELECT end_date FROM payroll_periods WHERE company_id=$1 AND id=$2), CURRENT_DATE)
        BETWEEN v.effective_from AND COALESCE(v.effective_to,'infinity'::date)) rules,
      (SELECT count(*)::int FROM payroll_components WHERE company_id=$1 AND status='ACTIVE') components,
      (SELECT count(*)::int FROM salary_structures WHERE company_id=$1 AND status='ACTIVE') structures,
      (SELECT count(*)::int FROM payroll_leave_rules WHERE company_id=$1 AND status='ACTIVE') leave_rules,
      (SELECT count(*)::int FROM payroll_bonus_schemes WHERE company_id=$1 AND status='ACTIVE') bonuses,
      (SELECT count(*)::int FROM payroll_approval_workflows WHERE company_id=$1) workflows,
      (SELECT count(*)::int FROM payroll_accounting_mappings WHERE company_id=$1) mappings,
      (SELECT count(*)::int FROM employee_payroll_profiles WHERE company_id=$1 AND payroll_enabled AND NOT payroll_hold) profiles,
      (SELECT count(*)::int FROM employee_payroll_results r JOIN employee_payroll_profiles p ON p.employee_id=r.employee_id AND p.company_id=r.company_id
        WHERE r.company_id=$1 AND r.payroll_run_id=$3 AND p.payment_method='BANK_TRANSFER' AND COALESCE(r.bank_account_snapshot->>'verification_status','') <> 'VERIFIED') missing_banks`,
      [companyId, rehearsal?.payrollPeriodId ?? null, rehearsal?.id ?? null],
    );
    const passed =
      rehearsal?.status === PayrollRunStatusEnum.CALCULATED &&
      rehearsal.employeeCount > 0 &&
      !!rehearsal.calculationHash;
    const checks = [
      {
        title: 'Company settings',
        ok: counts.calendars > 0,
        detail: counts.calendars + ' active payroll calendars',
      },
      {
        title: 'Calendar and periods',
        ok: counts.periods > 0,
        detail: counts.periods + ' generated periods',
      },
      {
        title: 'Statutory rules',
        ok: counts.rules > 0,
        detail:
          counts.rules + ' approved rules effective for the rehearsal period',
      },
      {
        title: 'Salary components',
        ok: counts.components > 0,
        detail: counts.components + ' active components',
      },
      {
        title: 'Salary structures',
        ok: counts.structures > 0,
        detail: counts.structures + ' active structures',
      },
      {
        title: 'Attendance and leave',
        ok: true,
        detail:
          counts.leave_rules +
          ' payroll leave rules. Approved leave and attendance policies apply.',
      },
      {
        title: 'Loans and benefits',
        ok: true,
        detail:
          counts.bonuses +
          ' active bonus schemes. Approved Staff Finance installments are included when due.',
      },
      {
        title: 'Approval workflow',
        ok: true,
        detail: counts.workflows
          ? counts.workflows + ' configured workflows'
          : 'Default HR, Finance and Management stages',
      },
      {
        title: 'Payment setup',
        ok: !!passed && counts.missing_banks === 0,
        detail: passed
          ? counts.missing_banks +
            ' bank-transfer employees without a verified account in the rehearsal'
          : 'Calculate a company-wide parallel test to check payment details',
      },
      {
        title: 'Accounting mappings',
        ok: counts.mappings > 0,
        detail: counts.mappings + ' configured mappings',
      },
      {
        title: 'Employee readiness',
        ok: counts.profiles > 0 && !!passed,
        detail:
          counts.profiles +
          ' enabled profiles. Eligibility is checked during the rehearsal.',
      },
      {
        title: 'Test and activate',
        ok: !!passed,
        detail: rehearsal
          ? rehearsal.runNo + ' · ' + rehearsal.status
          : 'Create and process a company-wide parallel test run',
      },
    ];
    return {
      checks,
      rehearsal: rehearsal
        ? {
            id: rehearsal.id,
            run_no: rehearsal.runNo,
            calculation_hash: rehearsal.calculationHash,
          }
        : null,
    };
  }

  async save(actor: AuthenticatedUser, step: number) {
    const companyId = this.access.ensureActorCompanyId(actor);
    return this.db.transaction(async (manager) => {
      await manager.query(
        `INSERT INTO payroll_setup_progress (company_id,current_step,requires_activation)
        VALUES ($1,$2,NOT EXISTS (SELECT 1 FROM payroll_runs WHERE company_id=$1 AND run_type <> 'PARALLEL_TEST' AND calculated_at IS NOT NULL))
        ON CONFLICT (company_id) DO UPDATE SET current_step=EXCLUDED.current_step`,
        [companyId, step],
      );
      return this.progress(manager, companyId);
    });
  }

  async activate(actor: AuthenticatedUser, runId: number, hash: string) {
    const companyId = this.access.ensureActorCompanyId(actor);
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const [row] = await manager.query<
        { activated_run_id: number | null; activated_hash: string | null }[]
      >(
        'SELECT activated_run_id,activated_hash FROM payroll_setup_progress WHERE company_id=$1 FOR UPDATE',
        [companyId],
      );
      if (!row) throw new ConflictException('Start company setup first.');
      if (row.activated_run_id === runId && row.activated_hash === hash)
        return this.progress(manager, companyId);
      const { checks, rehearsal } = await this.checks(manager, companyId);
      if (
        rehearsal?.id !== runId ||
        rehearsal.calculation_hash !== hash ||
        checks.some((item) => !item.ok)
      )
        throw new ConflictException({
          message:
            'Review setup and the current parallel test before activation.',
          checks,
        });
      await manager.query(
        `UPDATE payroll_setup_progress SET current_step=12, activated_at=now(), activated_by=$2,
        activated_run_id=$3, activated_hash=$4 WHERE company_id=$1`,
        [companyId, actor.companyMembershipId ?? actor.id, runId, hash],
      );
      await manager.getRepository(PayrollAuditLog).save({
        companyId,
        actorCompanyUserId: actor.companyMembershipId,
        action: 'payroll.setup.activated',
        entityType: 'PAYROLL_RUN',
        entityId: String(runId),
        summary: { calculation_hash: hash },
      });
      return this.progress(manager, companyId);
    });
  }
}
