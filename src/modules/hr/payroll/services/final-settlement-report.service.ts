import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { Company } from '../../../companies/entities/company.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import type { PayrollRunResult } from '../entities/payroll-run.entity';
import { FinalSettlementService } from './final-settlement.service';
import type {
  FinalSettlement,
  FinalSettlementSourceLine,
} from './final-settlement-source';
import { PayrollAuditService } from './payroll-audit.service';
import { PayrollMoney as Money } from './payroll-money.util';
import { excelPayrollAmount } from './payroll-run-report-schedules';
import { payrollBusinessDate } from './payroll-setup.helpers';

type ReportFilters = Record<string, string>;
type RegisterRow = {
  id: number;
  case_id: number;
  reference: string;
  employee_no: string;
  employee_name: string;
  reason: string;
  period: string;
  branch_id: number | null;
  department_id: number | null;
  route: string;
  status: string;
  exit_date: string;
  due_date: string;
  timing_status:
    | 'OVERDUE'
    | 'DUE_SOON'
    | 'PAID_LATE'
    | 'PAID_ON_TIME'
    | 'SCHEDULED'
    | 'CLOSED';
  currency: string;
  gross: string;
  deductions: string;
  net_amount: string;
  paid: string;
  prior_cash_paid: string | null;
  wages_transferred: string | null;
  source_lines: FinalSettlementSourceLine[];
  office_lines: { name: string; deductionId: number; amount: string }[];
  deferred_recovery: { source: string; amount: string }[];
  journal: PayrollRunResult['journal'];
  statutory: NonNullable<PayrollRunResult['report']>['statutory'];
};

@Injectable()
export class FinalSettlementReportService {
  constructor(
    private readonly database: DataSource,
    private readonly access: HrAccessService,
    private readonly settlements: FinalSettlementService,
    private readonly audit: PayrollAuditService,
  ) {}

  async cases(actor: AuthenticatedUser, search?: string) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const scope = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:exit-settlement-read']),
    );
    return this.database.query<Array<Record<string, unknown>>>(
      `SELECT c.id, c.offboarding_code AS reference, c.offboarding_type AS type,
              c.last_working_date::text, c.status,
              concat_ws(' ',e.first_name,e.last_name) AS employee_name, e.employee_no
         FROM offboarding_requests c JOIN employees e ON e.id = c.employee_id AND e.company_id = c.company_id
        WHERE c.company_id = $1 AND ($2::int[] IS NULL OR e.id = ANY($2))
          AND c.status IN ('approved','in_progress','ready_for_termination','termination_scheduled',
                          'terminating_access','access_termination_failed','ready_for_finalization')
          AND concat_ws(' ',c.offboarding_code,e.employee_no,e.first_name,e.last_name) ILIKE $3
        ORDER BY c.last_working_date DESC, c.id DESC LIMIT 100`,
      [
        companyId,
        scope,
        `%${typeof search === 'string' ? search.trim().slice(0, 100) : ''}%`,
      ],
    );
  }

  async register(
    actor: AuthenticatedUser,
    filters: ReportFilters,
    limit = 100,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const scope = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:exit-settlement-read']),
    );
    const date = (name: string) => {
      const value = filters[name];
      if (!value) return null;
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        new Date(value).toJSON()?.slice(0, 10) !== value
      ) {
        throw new BadRequestException('Use valid settlement report dates.');
      }
      return value;
    };
    const identifier = (name: string) => {
      const value = filters[name];
      if (!value) return null;
      if (
        !/^\d+$/.test(value) ||
        Number(value) < 1 ||
        Number(value) > 2_147_483_647
      ) {
        throw new BadRequestException('Use valid report filters.');
      }
      return Number(value);
    };
    const page = Math.min(identifier('page') ?? 1, 10000);
    return this.database.query<RegisterRow[]>(
      `SELECT s.id, s.case_id, s.reference, e.employee_no,
              concat_ws(' ', e.first_name, e.last_name) AS employee_name,
              s.inputs #>> '{decision,form,reason}' AS reason, c.branch_id, c.department_id, p.name AS period,
              s.route, s.status, s.exit_date::text, s.due_date::text, s.currency,
              timing.status AS timing_status,
              s.calculation ->> 'grossSalary' AS gross, s.calculation ->> 'totalDeductions' AS deductions,
              s.net_amount::text, coalesce(pr.paid, sr.paid, 0)::text AS paid,
              coalesce(s.inputs #>> '{decision,prior_payroll,cash_paid}', s.inputs #>> '{decision,prior_payroll,net}') AS prior_cash_paid,
              s.inputs #>> '{decision,prior_payroll,transferred}' AS wages_transferred,
              s.inputs -> 'lines' AS source_lines,
              coalesce(s.calculation -> 'journal', '[]'::jsonb) AS journal,
              coalesce(s.calculation #> '{report,statutory}', '[]'::jsonb) AS statutory,
              coalesce(s.calculation -> 'employeeDeductions', '[]'::jsonb) AS office_lines,
              coalesce(s.inputs #> '{decision,deferred_recovery}', '[]'::jsonb) AS deferred_recovery
         FROM payroll_exit_settlements s
         JOIN offboarding_requests c ON c.id = s.case_id AND c.company_id = s.company_id
         JOIN employees e ON e.id = s.employee_id AND e.company_id = s.company_id
         JOIN payroll_periods p ON p.id = s.period_id AND p.company_id = s.company_id
         LEFT JOIN LATERAL (
           SELECT sum(x.amount) AS paid, max(x.settlement_date) FILTER (WHERE x.kind='SETTLEMENT'
             AND NOT EXISTS (SELECT 1 FROM payroll_settlement_entries reversal WHERE reversal.company_id=x.company_id
               AND reversal.reverses_id=x.id AND reversal.kind='REVERSAL')) AS latest_payment
           FROM payroll_settlement_entries x
            WHERE x.company_id = s.company_id AND x.run_id = s.run_id AND x.target = ('salary:' || s.employee_id)
         ) pr ON s.route = 'REGULAR'
         LEFT JOIN LATERAL (
           SELECT sum(CASE WHEN x.kind = 'REVERSAL' THEN -x.amount ELSE x.amount END) AS paid,
             max(x.paid_on) FILTER (WHERE x.kind='PAYMENT' AND NOT EXISTS (
               SELECT 1 FROM payroll_exit_settlement_payments reversal WHERE reversal.company_id=x.company_id
                 AND reversal.reverses_id=x.id AND reversal.kind='REVERSAL')) AS latest_payment
             FROM payroll_exit_settlement_payments x WHERE x.company_id = s.company_id AND x.settlement_id = s.id
         ) sr ON s.route <> 'REGULAR'
         CROSS JOIN LATERAL (SELECT CASE
           WHEN s.status='PAID' AND COALESCE(pr.latest_payment,sr.latest_payment)>s.due_date THEN 'PAID_LATE'
           WHEN s.status='PAID' THEN 'PAID_ON_TIME'
           WHEN s.status IN ('VOID','REJECTED') THEN 'CLOSED'
           WHEN s.due_date<$14::date THEN 'OVERDUE'
           WHEN s.due_date<=$14::date+3 THEN 'DUE_SOON'
           ELSE 'SCHEDULED' END AS status) timing
        WHERE s.company_id = $1 AND ($2::integer[] IS NULL OR s.employee_id = ANY($2))
          AND ($3::date IS NULL OR s.exit_date >= $3) AND ($4::date IS NULL OR s.exit_date <= $4)
          AND ($5::int IS NULL OR c.branch_id = $5) AND ($6::int IS NULL OR c.department_id = $6)
          AND ($7::text IS NULL OR s.status = $7)
          AND ($8::text IS NULL OR (s.inputs #>> '{decision,form,reason}') = $8)
          AND ($9::int IS NULL OR s.employee_id = $9)
          AND ($12::text IS NULL OR (($12 = 'retirement') = (c.offboarding_type = 'retirement')))
          AND ($13::int IS NULL OR s.period_id = $13)
          AND ($15::text IS NULL OR timing.status=$15)
        ORDER BY s.exit_date DESC, s.id DESC LIMIT $10 OFFSET $11`,
      [
        companyId,
        scope,
        date('from'),
        date('to'),
        identifier('branch'),
        identifier('department'),
        filters.status || null,
        filters.reason || null,
        identifier('employee'),
        limit,
        (page - 1) * limit,
        ['retirement', 'termination'].includes(filters.family)
          ? filters.family
          : null,
        identifier('period'),
        payrollBusinessDate(),
        filters.timing || null,
      ],
    );
  }

  async filterOptions(actor: AuthenticatedUser) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const employeeIds = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:exit-settlement-read']),
    );
    const rows = await this.database.query<
      {
        branch_id: number | null;
        branch: string | null;
        department_id: number | null;
        department: string | null;
        period_id: number;
        period: string;
      }[]
    >(
      `SELECT DISTINCT b.id AS branch_id, b.name AS branch, d.id AS department_id, d.name AS department,
               p.id AS period_id, concat_ws(' · ', cal.name, p.name) AS period
         FROM payroll_exit_settlements s
         JOIN offboarding_requests c ON c.id = s.case_id AND c.company_id = s.company_id
         JOIN payroll_periods p ON p.id = s.period_id AND p.company_id = s.company_id
         JOIN payroll_calendars cal ON cal.company_id = p.company_id AND cal.id = p.calendar_id
         LEFT JOIN branches b ON b.id = c.branch_id AND b.company_id = s.company_id
         LEFT JOIN departments d ON d.id = c.department_id AND d.company_id = s.company_id
        WHERE s.company_id = $1 AND ($2::int[] IS NULL OR s.employee_id = ANY($2))`,
      [companyId, employeeIds],
    );
    const options = (pairs: [number | null, string | null][]) =>
      [...new Map(pairs)]
        .flatMap(([id, label]) => (id && label ? [{ id, label }] : []))
        .sort((left, right) => left.label.localeCompare(right.label));
    return {
      branches: options(rows.map((row) => [row.branch_id, row.branch])),
      departments: options(
        rows.map((row) => [row.department_id, row.department]),
      ),
      periods: options(rows.map((row) => [row.period_id, row.period])),
    };
  }

  async workbook(actor: AuthenticatedUser, filters: ReportFilters) {
    const exportScope = narrowActorToPermissions(
      actor,
      ['payroll:exit-settlement-read', 'payroll:runs-export'],
      true,
    );
    const rows = await this.register(
      exportScope,
      { ...filters, page: '1' },
      10_001,
    );
    if (rows.length > 10_000)
      throw new BadRequestException(
        'Narrow the report to 10,000 entries or fewer.',
      );
    const workbook = new ExcelJS.Workbook();
    const sets = [
      ['Separations', rows],
      [
        'Termination',
        rows.filter((row) => !row.reason?.startsWith('RETIREMENT_')),
      ],
      [
        'Retirement',
        rows.filter((row) => row.reason?.startsWith('RETIREMENT_')),
      ],
      [
        'Unpaid',
        rows.filter((row) => ['APPROVED', 'IN_PAYMENT'].includes(row.status)),
      ],
      ['Payment confirmed', rows.filter((row) => row.status === 'PAID')],
    ] as const;
    for (const [name, records] of sets) {
      const sheet = workbook.addWorksheet(name, {
        views: [{ state: 'frozen', ySplit: 1 }],
      });
      sheet.columns = [
        { header: 'Reference', width: 19 },
        { header: 'Employee No.', width: 18 },
        { header: 'Employee', width: 34 },
        { header: 'Last Working Day', width: 19 },
        { header: 'Payment Due', width: 17 },
        { header: 'Reason', width: 24 },
        { header: 'Branch ID', width: 11 },
        { header: 'Department ID', width: 15 },
        { header: 'Payroll Period', width: 19 },
        { header: 'Route', width: 15 },
        { header: 'Status', width: 17 },
        { header: 'Currency', width: 11 },
        ...[
          'Gross',
          'Deductions',
          'Original payroll cash paid',
          'Unpaid wages transferred',
          'Net',
          'Confirmed',
          'Outstanding',
        ].map((header) => ({
          header,
          width: 17,
          style: { numFmt: '#,##0.00' },
        })),
      ];
      sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      sheet.getRow(1).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF183C60' },
      };
      sheet.getColumn(20).header = 'Payment timing';
      sheet.getColumn(20).width = 21;
      sheet.autoFilter = 'A1:T1';
      for (const row of records) {
        sheet.addRow([
          row.reference,
          row.employee_no,
          row.employee_name,
          row.exit_date,
          row.due_date,
          row.reason,
          row.branch_id,
          row.department_id,
          row.period,
          row.route,
          row.status,
          row.currency,
          ...[
            row.gross,
            row.deductions,
            row.prior_cash_paid,
            row.wages_transferred,
            row.net_amount,
            row.paid,
            Money.fromCents(
              Money.toCents(row.net_amount) - Money.toCents(row.paid),
            ),
          ].map((value) => excelPayrollAmount(Money.toCents(value))),
          row.timing_status.replaceAll('_', ' '),
        ]);
      }
    }
    const groups = [
      ['Leave encashment', ['LEAVE']],
      ['Severance', ['SEVERANCE']],
      ['Employer retirement benefits', ['EMPLOYER_BENEFIT', 'GRATUITY']],
      ['Staff finance', ['LOAN', 'ADVANCE']],
      ['Office and notice deductions', ['NOTICE_RECOVERY']],
    ] as const;
    for (const [name, kinds] of groups) {
      const sheet = workbook.addWorksheet(name, {
        views: [{ state: 'frozen', ySplit: 1 }],
      });
      sheet.columns = [
        { header: 'Settlement', width: 20 },
        { header: 'Employee', width: 32 },
        { header: 'Status', width: 18 },
        { header: 'Item', width: 34 },
        { header: 'Source', width: 22 },
        { header: 'Currency', width: 10 },
        { header: 'Amount', width: 18, style: { numFmt: '#,##0.00' } },
      ];
      sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      sheet.getRow(1).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF183C60' },
      };
      sheet.autoFilter = 'A1:G1';
      for (const row of rows) {
        const entries = row.source_lines.filter((line) =>
          (kinds as readonly string[]).includes(line.kind),
        );
        if (name === 'Office and notice deductions')
          entries.push(
            ...row.office_lines.map((line) => ({
              kind: 'NOTICE_RECOVERY' as const,
              title: line.name,
              reference: `DEDUCTION-${line.deductionId}`,
              amount: line.amount,
              componentCode: '',
            })),
          );
        if (name === 'Staff finance')
          entries.push(
            ...row.deferred_recovery.map((line) => ({
              kind: 'LOAN' as const,
              title: 'Remaining balance',
              reference: line.source,
              amount: line.amount,
              componentCode: '',
            })),
          );
        for (const entry of entries)
          sheet.addRow([
            row.reference,
            row.employee_name,
            row.status,
            entry.title,
            entry.reference,
            row.currency,
            excelPayrollAmount(Money.toCents(entry.amount)),
          ]);
      }
    }
    const journal = workbook.addWorksheet('Settlement journal', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    journal.addRow([
      'Settlement',
      'Status',
      'Route',
      'Currency',
      'Component',
      'Debit account ID',
      'Credit account ID',
      'Amount',
    ]);
    const statutory = workbook.addWorksheet('Statutory components', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    statutory.addRow([
      'Settlement',
      'Status',
      'Route',
      'Currency',
      'Scheme',
      'Scheme version',
      'Base',
      'Employee',
      'Employer',
    ]);
    for (const sheet of [journal, statutory]) {
      sheet.columns.forEach((column) => {
        column.width = 21;
      });
      sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      sheet.getRow(1).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF183C60' },
      };
    }
    for (const row of rows) {
      const identity = [row.reference, row.status, row.route, row.currency];
      for (const line of row.journal)
        journal.addRow([
          ...identity,
          line.componentCode,
          line.debitAccountId,
          line.creditAccountId,
          excelPayrollAmount(Money.toCents(line.amount)),
        ]);
      for (const line of row.statutory)
        statutory.addRow([
          ...identity,
          line.scheme_code,
          line.version_number,
          ...[line.base_amount, line.employee_amount, line.employer_amount].map(
            (amount) => excelPayrollAmount(Money.toCents(amount)),
          ),
        ]);
    }
    for (const index of [7, 8, 9])
      statutory.getColumn(index).numFmt = '#,##0.00';
    journal.getColumn(8).numFmt = '#,##0.00';
    await this.audit.log({
      actor,
      entityType: 'EXIT_SETTLEMENT_EXPORT',
      entityId: 'register',
      action: 'final_settlement.register_exported',
      summary: { rows: rows.length, filters },
    });
    return workbook;
  }

  async statement(actor: AuthenticatedUser, caseId: number, id: number) {
    const workspace = await this.settlements.workspace(actor, caseId);
    const row = workspace.versions.find((version) => version.id === id);
    if (!row) throw new NotFoundException('Final settlement not found.');
    return this.renderStatement(actor, row);
  }

  async selfStatements(actor: AuthenticatedUser) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const memberId = this.access.ensureActorMembershipId(actor);
    return this.database.query<
      Pick<
        FinalSettlement,
        'id' | 'reference' | 'exit_date' | 'currency' | 'net_amount'
      >[]
    >(
      `SELECT s.id, s.reference, s.exit_date::text, s.currency, s.net_amount::text
         FROM payroll_exit_settlements s JOIN employees e ON e.company_id = s.company_id AND e.id = s.employee_id
        WHERE s.company_id = $1 AND e.company_user_id = $2 AND s.status = 'PAID' ORDER BY s.id DESC`,
      [companyId, memberId],
    );
  }

  async selfStatement(actor: AuthenticatedUser, id: number) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const memberId = this.access.ensureActorMembershipId(actor);
    const [row] = await this.database.query<FinalSettlement[]>(
      `SELECT s.*, s.exit_date::text, s.due_date::text
         FROM payroll_exit_settlements s JOIN employees e ON e.company_id = s.company_id AND e.id = s.employee_id
        WHERE s.company_id = $1 AND e.company_user_id = $2 AND s.status = 'PAID' AND s.id = $3`,
      [companyId, memberId, id],
    );
    if (!row) throw new NotFoundException('Final settlement not found.');
    return this.renderStatement(actor, row);
  }

  private async renderStatement(
    actor: AuthenticatedUser,
    row: FinalSettlement,
  ) {
    const [company, employee] = await Promise.all([
      this.database
        .getRepository(Company)
        .findOneByOrFail({ id: row.company_id }),
      this.database
        .getRepository(Employee)
        .findOneByOrFail({ company_id: row.company_id, id: row.employee_id }),
    ]);
    const totals = row.calculation;
    const doc = new PDFDocument({
      size: 'A4',
      margin: 42,
      info: { Title: `Final settlement ${row.reference}` },
    });
    const result = new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    doc.font('Helvetica-Bold').fontSize(19).text(company.name);
    doc.fontSize(15).text('Employee final settlement statement');
    doc.moveDown().font('Helvetica').fontSize(10);
    doc.text(
      `${employee.first_name} ${employee.last_name} (${employee.employee_no})`,
    );
    doc.text(
      `${row.reference} · Revision ${row.revision} · ${row.status.replaceAll('_', ' ')}`,
    );
    doc.text(
      `Last working day ${row.exit_date} · Due ${row.due_date} · ${row.route.replaceAll('_', ' ')}`,
    );
    doc.moveDown();
    for (const line of totals.lines) {
      doc.text(
        `${line.label} | ${line.category.replaceAll('_', ' ')} | ${row.currency} ${line.amount}`,
      );
    }
    doc.moveDown().font('Helvetica-Bold');
    doc.text(`Gross earnings ${row.currency} ${totals.grossSalary}`);
    doc.text(`Total deductions ${row.currency} ${totals.totalDeductions}`);
    const priorPayroll = row.inputs.decision.prior_payroll;
    if (priorPayroll) {
      doc.text(`Original payroll ${priorPayroll.reference}`);
      doc.text(
        `Previously paid ${row.currency} ${priorPayroll.cash_paid ?? priorPayroll.net}`,
      );
      doc.text(
        `Unpaid wages transferred ${row.currency} ${priorPayroll.transferred ?? '0.00'}`,
      );
      if (priorPayroll.held_wages)
        doc.text(
          `Wages remaining in the original hold ledger ${row.currency} ${priorPayroll.held_wages}`,
        );
    }
    doc.text(`Net amount ${row.currency} ${row.net_amount}`);
    doc.end();
    await this.audit.log({
      actor,
      entityType: 'EXIT_SETTLEMENT',
      entityId: row.id,
      action: 'final_settlement.statement_exported',
    });
    return result;
  }
}
