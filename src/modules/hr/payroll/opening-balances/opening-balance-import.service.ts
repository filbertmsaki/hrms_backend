import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { lockPayrollLifecycle } from '../services/payroll-change-window';
import { payrollBusinessDate } from '../services/payroll-setup.helpers';
import {
  type Batch,
  failIssues,
  obPrepare,
  OpeningBalanceService,
} from './opening-balance.service';
import {
  previousDay,
  validationIssue,
  type Input,
  type Issue,
} from './opening-balance-validation';
import {
  generateOpeningWorkbook,
  openingWorkbookErrorReport,
  parseOpeningWorkbook,
  readOpeningWorkbook,
  type ParsedWorkbook,
} from './opening-balance-workbook';

const maxFileBytes = 8 * 1024 * 1024;
const fatalCodes = new Set([
  'HEADERS',
  'TEMPLATE_VERSION',
  'TOO_MANY_ROWS',
  'CUTOFF_DATE',
  'EARLIER_PAYROLL',
  'WORKBOOK_READ',
  'WORKBOOK_PERIOD',
]);
const modes = ['REPLACE', 'ADD_NEW', 'VALIDATE_ONLY'];
export type Summary = {
  read: number;
  valid: number;
  warnings: number;
  errors: number;
};
type JobResult = ParsedWorkbook & { summary: Summary; saved?: number };
type Job = {
  id: string;
  company_id: number;
  batch_id: number;
  filename: string;
  progress: number;
  status: 'QUEUED' | 'VALIDATING' | 'READY' | 'FAILED' | 'APPLIED';
  original_file?: Buffer;
  result: JobResult | null;
  claim_token?: string;
};
export type OpeningBalanceUpload = {
  originalname: string;
  size: number;
  buffer: Buffer;
};

@Injectable()
export class OpeningBalanceImportService {
  constructor(private readonly opening: OpeningBalanceService) {}

  async upload(
    actor: AuthenticatedUser,
    batchId: number,
    file?: OpeningBalanceUpload,
  ) {
    const { companyId, membershipId } = this.opening.scope(actor, [obPrepare]);
    if (
      !file?.buffer?.length ||
      file.size > maxFileBytes ||
      !file.originalname.toLowerCase().endsWith('.xlsx')
    )
      throw new BadRequestException(
        'Select a payroll opening balances .xlsx file up to 8 MB.',
      );
    const hash = createHash('sha256').update(file.buffer).digest('hex');
    return this.opening.db.transaction(async (manager) => {
      const batch = await this.opening.batch(manager, companyId, batchId, true);
      this.opening.editable(batch);
      const [job] = await manager.query<
        { id: string; status: Job['status'] }[]
      >(
        `
        INSERT INTO ob_import_jobs(id,company_id,batch_id,filename,file_hash,original_file,created_by,updated_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$7)
        ON CONFLICT (company_id,batch_id,file_hash) DO UPDATE SET file_hash=EXCLUDED.file_hash
        RETURNING id,status`,
        [
          randomUUID(),
          companyId,
          batchId,
          file.originalname.slice(0, 255),
          hash,
          file.buffer,
          membershipId,
        ],
      );
      return { jobId: job.id, status: job.status };
    });
  }

  private publicResult(job: Job) {
    const result = job.result;
    return {
      id: job.id,
      batchId: job.batch_id,
      filename: job.filename,
      status: job.status,
      progress: job.progress,
      ...(result && {
        sheets: result.sheets,
        templateVersion: result.templateVersion,
        settings: result.settings,
        issues: result.issues,
        summary: result.summary,
        saved: result.saved,
      }),
      preview:
        job.result?.rows.slice(0, 50).map(({ employeeNo, ytd }) => ({
          employeeNo,
          basic: ytd?.basic,
          paye: ytd?.paye,
          months: ytd?.months_covered,
        })) ?? [],
    };
  }

  async status(actor: AuthenticatedUser, id: string) {
    const { companyId } = this.opening.scope(actor);
    const [job] = await this.opening.db.query<Job[]>(
      'SELECT id,batch_id,filename,status,progress,result FROM ob_import_jobs WHERE (company_id,id)=($1,$2)',
      [companyId, id],
    );
    if (!job) throw new NotFoundException('Import job was not found.');
    return this.publicResult(job);
  }

  @Interval(2500)
  async processQueue() {
    const [job] = await this.opening.db.query<Job[]>(`
      WITH next AS (
        SELECT id,company_id FROM ob_import_jobs
        WHERE status='QUEUED' OR (status='VALIDATING' AND updated_at<now()-interval '15 minutes')
        ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED
      ), claimed AS (
        UPDATE ob_import_jobs job SET status='VALIDATING',progress=10,updated_at=clock_timestamp()
        FROM next WHERE (job.company_id,job.id)=(next.company_id,next.id)
        RETURNING job.id,job.company_id,job.batch_id,job.original_file,job.updated_at::text AS claim_token
      )
      SELECT * FROM claimed`);
    if (!job?.original_file) return;
    try {
      let parsed: ParsedWorkbook;
      try {
        parsed = parseOpeningWorkbook(
          await readOpeningWorkbook(job.original_file),
        );
      } catch {
        parsed = {
          rows: [],
          sheets: [],
          templateVersion: 'Unknown',
          issues: [
            validationIssue(
              'ERROR',
              'Settings',
              'template',
              'WORKBOOK_READ',
              'The workbook could not be read.',
              'Open the workbook in Excel and save a fresh copy of the current template.',
            ),
          ],
        };
      }
      if (
        parsed.rows.length > 10000 ||
        parsed.sheets.reduce((total, sheet) => total + sheet.rows, 0) > 25000
      )
        parsed = {
          ...parsed,
          rows: [],
          issues: [
            ...parsed.issues,
            validationIssue(
              'ERROR',
              'Settings',
              'template',
              'TOO_MANY_ROWS',
              'The workbook exceeds the maximum row count.',
              'Split the workbook into files of at most 10,000 employee rows and 25,000 total data rows.',
            ),
          ],
        };
      const claimed = await this.opening.db.query<Job[]>(
        `
        WITH claimed AS (
          UPDATE ob_import_jobs SET progress=50
          WHERE (company_id,id)=($1,$2) AND status='VALIDATING' AND updated_at=$3::timestamptz
          RETURNING id
        )
        SELECT id FROM claimed`,
        [job.company_id, job.id, job.claim_token],
      );
      if (!claimed.length) return;
      const batch = await this.opening.batch(
        this.opening.db.manager,
        job.company_id,
        job.batch_id,
      );
      const check = await this.preview(batch, parsed);
      await this.opening.db.query(
        `
        UPDATE ob_import_jobs SET status='READY',progress=100,result=$3,updated_at=now()
        WHERE (company_id,id)=($1,$2) AND status='VALIDATING' AND updated_at=$4`,
        [job.company_id, job.id, JSON.stringify(check), job.claim_token],
      );
    } catch {
      const failure: JobResult = {
        rows: [],
        sheets: [],
        templateVersion: 'Unknown',
        summary: { read: 0, valid: 0, warnings: 0, errors: 1 },
        issues: [
          validationIssue(
            'ERROR',
            'Settings',
            'import',
            'IMPORT_FAILED',
            'The import could not finish validation.',
            'Retry this upload or ask the payroll administrator to check the batch.',
          ),
        ],
      };
      await this.opening.db.query(
        `
        UPDATE ob_import_jobs SET status='FAILED',progress=100,result=$3,updated_at=now()
        WHERE (company_id,id)=($1,$2) AND status='VALIDATING' AND updated_at=$4`,
        [job.company_id, job.id, JSON.stringify(failure), job.claim_token],
      );
    }
  }

  private async preview(batch: Batch, parsed: ParsedWorkbook) {
    const [checked, cutoff] = await Promise.all([
      this.opening.checkRows(this.opening.db.manager, batch, parsed.rows),
      this.opening.cutoffIssues(
        this.opening.db.manager,
        batch.company_id,
        batch.cutoff_date,
        batch.go_live_on,
      ),
    ]);
    const issues = [
      ...parsed.issues,
      ...this.periodIssues(batch, parsed),
      ...cutoff,
      ...checked.flatMap((row) => row.issues),
    ];
    const errors = new Set(
      issues
        .filter(({ level }) => level === 'ERROR')
        .map(({ employeeNo }) => employeeNo),
    );
    const warnings = new Set(
      issues
        .filter(
          ({ level, employeeNo }) =>
            level === 'WARN' && !errors.has(employeeNo),
        )
        .map(({ employeeNo }) => employeeNo),
    );
    const summary = {
      read: parsed.sheets.reduce((total, sheet) => total + sheet.rows, 0),
      valid: checked.filter(
        (row) =>
          !errors.has(row.input.employeeNo) &&
          !warnings.has(row.input.employeeNo),
      ).length,
      warnings: [...warnings].filter((employee) => !errors.has(employee))
        .length,
      errors: errors.size,
    };
    return { ...parsed, summary, issues };
  }

  private periodIssues(batch: Batch, parsed: ParsedWorkbook): Issue[] {
    if (
      !parsed.settings ||
      (parsed.settings.year === batch.payroll_year &&
        parsed.settings.cutoff === batch.cutoff_date)
    )
      return [];
    return [
      validationIssue(
        'ERROR',
        'Settings',
        'cutoff_date',
        'WORKBOOK_PERIOD',
        'The workbook payroll year or cutoff differs from this batch.',
        'Check the Settings sheet and use the period covered by the signed payroll register.',
        null,
        7,
      ),
    ];
  }

  async apply(actor: AuthenticatedUser, id: string, input: Input) {
    const { companyId, membershipId } = this.opening.scope(actor, [obPrepare]);
    const { mode } = input;
    if (typeof mode !== 'string' || !modes.includes(mode))
      throw new BadRequestException('Choose an import mode.');
    if (mode === 'VALIDATE_ONLY') return this.status(actor, id);
    return this.opening.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [job] = await manager.query<Job[]>(
        'SELECT id,batch_id,status,filename,progress,result,original_file FROM ob_import_jobs WHERE (company_id,id)=($1,$2) FOR UPDATE',
        [companyId, id],
      );
      if (!job) throw new NotFoundException('Import job was not found.');
      if (job.status === 'APPLIED') return this.publicResult(job);
      if (job.status !== 'READY' || !job.result || !job.original_file)
        throw new ConflictException(
          'Wait for validation to finish before saving.',
        );
      const batch = await this.opening.batch(
        manager,
        companyId,
        job.batch_id,
        true,
      );
      this.opening.editable(batch);
      const parsed = parseOpeningWorkbook(
        await readOpeningWorkbook(job.original_file),
      );
      const previous = await this.opening.storedInputs(manager, batch);
      const existing = new Set(previous.map(({ employeeNo }) => employeeNo));
      const checked = await this.opening.checkRows(
        manager,
        batch,
        parsed.rows.filter(
          ({ employeeNo }) => mode === 'REPLACE' || !existing.has(employeeNo),
        ),
      );
      const issues = [
        ...parsed.issues,
        ...this.periodIssues(batch, parsed),
        ...(await this.opening.cutoffIssues(
          manager,
          companyId,
          batch.cutoff_date,
          batch.go_live_on,
        )),
        ...checked.flatMap((row) => row.issues),
      ];
      const errors = issues.filter(({ level }) => level === 'ERROR');
      if (
        errors.some(({ code }) => fatalCodes.has(code)) ||
        (errors.length && input.skipErrors !== true)
      )
        failIssues(errors);
      const blocked = new Set(errors.map(({ employeeNo }) => employeeNo));
      const eligible = checked.filter(
        ({ input: row }) => !blocked.has(row.employeeNo),
      );
      const reason =
        typeof input.reason === 'string' ? input.reason.trim() : '';
      if (
        (eligible.some(({ input: row }) => existing.has(row.employeeNo)) &&
          !reason) ||
        reason.length > 2000
      )
        throw new BadRequestException(
          'Enter a reason to replace previously saved values.',
        );
      if (eligible.length)
        await this.opening.writeRows(
          manager,
          batch,
          membershipId,
          eligible,
          reason || 'Imported from the opening balance workbook.',
          previous,
        );
      const result = { ...job.result, saved: eligible.length };
      await manager.query(
        `
        UPDATE ob_import_jobs SET status='APPLIED',result=$3,updated_by=$4,updated_at=now()
        WHERE (company_id,id)=($1,$2)`,
        [companyId, id, JSON.stringify(result), membershipId],
      );
      return this.publicResult({ ...job, status: 'APPLIED', result });
    });
  }

  async errors(actor: AuthenticatedUser, id: string) {
    const { companyId } = this.opening.scope(actor);
    const [job] = await this.opening.db.query<Job[]>(
      'SELECT original_file,result FROM ob_import_jobs WHERE (company_id,id)=($1,$2)',
      [companyId, id],
    );
    if (!job?.original_file || !job.result)
      throw new NotFoundException('An error workbook is not available.');
    return openingWorkbookErrorReport(job.original_file, job.result.issues);
  }

  async template(
    actor: AuthenticatedUser,
    prefill: boolean,
    batchId?: number,
    exportBatch = false,
  ) {
    const { companyId, membershipId } = this.opening.scope(actor);
    const manager = this.opening.db.manager;
    if (exportBatch && !batchId)
      throw new BadRequestException('Choose a batch to export.');
    const today = payrollBusinessDate();
    const [company] = await manager.query<
      { name: string; opening_period_start: string | null }[]
    >(
      `
      SELECT c.name,s.opening_period_start::text FROM companies c
      LEFT JOIN payroll_settings s ON s.company_id=c.id WHERE c.id=$1`,
      [companyId],
    );
    const defaultGoLive = company.opening_period_start ?? today;
    const defaultCutoff = previousDay(defaultGoLive);
    const batch = batchId
      ? await this.opening.batch(manager, companyId, batchId)
      : ({
          id: 0,
          company_id: companyId,
          payroll_year: Number(defaultCutoff.slice(0, 4)),
          reference: '',
          go_live_on: defaultGoLive,
          cutoff_date: defaultCutoff,
          go_live_period_id: null,
          currency: 'TZS',
          source: 'IMPORT',
          status: 'DRAFT',
          prepared_by: membershipId,
          submitted_at: null,
        } satisfies Batch);
    const [lookups, data, reconciliation] = await Promise.all([
      this.opening.lookups(manager, batch),
      exportBatch ? this.opening.storedInputs(manager, batch) : undefined,
      exportBatch ? this.opening.reconciliationData(manager, batch) : undefined,
    ]);
    const employees = exportBatch
      ? await this.opening.employees(
          manager,
          batch,
          data?.flatMap(({ employeeId }) => (employeeId ? [employeeId] : [])),
        )
      : prefill
        ? await this.opening.employees(manager, batch)
        : undefined;
    return generateOpeningWorkbook({
      employees,
      data,
      company: company.name,
      year: batch.payroll_year,
      cutoff: batch.cutoff_date,
      goLive: batch.go_live_on,
      leave: lookups.leave,
      tolerance: lookups.rates.tolerance,
      filings: Object.fromEntries(
        (reconciliation?.rows ?? []).flatMap((row) =>
          row.filed_amount == null ? [] : [[row.field, row.filed_amount]],
        ),
      ),
    });
  }
}
