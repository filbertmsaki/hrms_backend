import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import ExcelJS from 'exceljs';
import { DataSource, EntityManager } from 'typeorm';
import { hashPassword } from '../../../../common/utils/hash.util';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { AuditRequestContext } from '../../../../common/interfaces/audit-request-context.interface';
import { SecurityEventsService } from '../../../security/security-events.service';
import { SecurityEventType } from '../../../security/enums/security-event-type.enum';
import { SecurityEventOutcome } from '../../../security/enums/security-event-outcome.enum';
import {
  EMAIL_VERIFICATION_EXEMPT_EMPLOYEE_IMPORT,
  generateTemporaryPassword,
} from '../../../users/email-verification-exemption';
import { EMPLOYEE_IMPORT_PLACEHOLDER_EMAIL_DOMAIN } from '../../../users/employee-import-placeholder-email.util';
import { HrAccessService } from '../../shared/hr-access.service';
import { EmployeeImportBatch } from './entities/employee-import-batch.entity';

type EligibleAccount = {
  user_id: number;
  email: string;
  first_name: string;
  last_name: string;
  employee_id: number | null;
  employee_no: string | null;
  row_number: number;
};

export type SignInSheetIssue = {
  issued_at: string;
  issued_by_user_id: number;
  issued_by_company_user_id: number | null;
  account_count: number;
};

export type SignInSheetStatus = {
  batch_id: string;
  /** Accounts that would get a new temporary password if HR downloads now. */
  eligible_count: number;
  issues: SignInSheetIssue[];
  last_issue: SignInSheetIssue | null;
};

const MAX_STORED_ISSUES = 20;
const BCRYPT_PARALLELISM = 4;

/**
 * The sign-in sheet of an employee import: a workbook with each new
 * employee's sign-in email and a temporary password.
 *
 * Temporary passwords are generated when HR downloads the sheet. They exist
 * in plain text only in that response, are stored only as bcrypt hashes and
 * are never logged. Each download replaces the temporary passwords of the
 * batch's accounts that still qualify, so an earlier sheet stops working
 * for them.
 *
 * An account qualifies when this batch created it, it has never signed in
 * (no last login and no session ever), it is active, it has a real email,
 * and it still has to change its temporary password. Accounts already in
 * use, or whose holder set their own password, are never touched.
 */
@Injectable()
export class EmployeeImportSignInSheetService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly hrAccessService: HrAccessService,
    private readonly securityEventsService: SecurityEventsService,
    private readonly configService: ConfigService,
  ) {}

  async getStatus(
    companyId: number,
    batchId: string,
    actor: AuthenticatedUser,
  ): Promise<SignInSheetStatus> {
    const batch = await this.findBatch(
      this.dataSource.manager,
      companyId,
      batchId,
    );
    const eligible = await this.findEligibleAccounts(
      this.dataSource.manager,
      companyId,
      batch.id,
      actor,
      false,
    );
    const issues = this.readIssues(batch);
    return {
      batch_id: batch.batchId,
      eligible_count: eligible.length,
      issues,
      last_issue: issues[issues.length - 1] ?? null,
    };
  }

  async issue(
    companyId: number,
    batchId: string,
    actor: AuthenticatedUser,
    context?: AuditRequestContext | null,
  ): Promise<{ buffer: Buffer; fileName: string; accountCount: number }> {
    const issued = await this.dataSource.transaction(async (manager) => {
      // One download at a time per batch, so two HR users cannot hand out
      // sheets whose passwords overwrite each other unnoticed.
      const batch = await this.findBatch(manager, companyId, batchId, true);
      const accounts = await this.findEligibleAccounts(
        manager,
        companyId,
        batch.id,
        actor,
        true,
      );
      if (accounts.length === 0) {
        throw new BadRequestException(
          'No employee in this import is waiting for a temporary password. Employees who have signed in, or set their own password, are not included.',
        );
      }

      const credentials = await this.hashInBatches(accounts);
      const now = new Date();
      for (const credential of credentials) {
        // These accounts never had a session; bumping the token version
        // still voids any token from before. (auth_token_invalid_before is
        // not used: its one-second precision would also reject a sign-in in
        // the same second as the download.)
        await manager.query(
          `UPDATE users
              SET password = $2,
                  must_set_password = true,
                  email_verification_exempt_reason = $3,
                  auth_token_version = auth_token_version + 1,
                  updated_at = now()
            WHERE id = $1`,
          [
            credential.account.user_id,
            credential.hash,
            EMAIL_VERIFICATION_EXEMPT_EMPLOYEE_IMPORT,
          ],
        );
      }

      const issue: SignInSheetIssue = {
        issued_at: now.toISOString(),
        issued_by_user_id: actor.id,
        issued_by_company_user_id: actor.companyMembershipId ?? null,
        account_count: credentials.length,
      };
      const issues = [...this.readIssues(batch), issue].slice(
        -MAX_STORED_ISSUES,
      );
      await manager.query(
        `UPDATE employee_import_batches SET metadata = $2::json WHERE id = $1`,
        [
          batch.id,
          JSON.stringify({ ...(batch.metadata ?? {}), sign_in_sheets: issues }),
        ],
      );

      return { batch, credentials, issue };
    });

    await this.securityEventsService.logBestEffort({
      eventType: SecurityEventType.EMPLOYEE_IMPORT_SIGN_IN_SHEET_ISSUED,
      outcome: SecurityEventOutcome.SUCCESS,
      actor,
      companyId,
      resourceType: 'employee_import_batch',
      resourceId: issued.batch.batchId,
      reason: 'Temporary passwords issued for imported employees',
      // User ids only: never the passwords.
      metadata: {
        account_count: issued.issue.account_count,
        user_ids: issued.credentials.map(
          (credential) => credential.account.user_id,
        ),
      },
      context: context ?? null,
    });

    return {
      buffer: await this.buildWorkbook(
        issued.batch,
        issued.credentials.map((credential) => ({
          ...credential.account,
          password: credential.password,
        })),
        issued.issue,
      ),
      fileName: `${issued.batch.batchId}-sign-in-sheet.xlsx`,
      accountCount: issued.issue.account_count,
    };
  }

  private async findBatch(
    manager: EntityManager,
    companyId: number,
    batchId: string,
    lock = false,
  ): Promise<EmployeeImportBatch> {
    const query = manager
      .getRepository(EmployeeImportBatch)
      .createQueryBuilder('batch')
      .where('batch.companyId = :companyId', { companyId })
      .andWhere('batch.batchId = :batchId', { batchId });
    if (lock) {
      query.setLock('pessimistic_write');
    }
    const batch = await query.getOne();
    if (!batch) {
      throw new NotFoundException('Employee import batch not found');
    }
    return batch;
  }

  private async findEligibleAccounts(
    manager: EntityManager,
    companyId: number,
    batchDatabaseId: number,
    actor: AuthenticatedUser,
    lock: boolean,
  ): Promise<EligibleAccount[]> {
    const rows = await manager.query<EligibleAccount[]>(
      `SELECT u.id AS user_id, u.email, u.first_name, u.last_name,
              e.id AS employee_id, e.employee_no, r.row_number
         FROM employee_import_rows r
         JOIN users u ON u.id = r.created_user_id
         JOIN company_users cu
           ON cu.user_id = u.id AND cu.company_id = $2 AND cu.status = 'active'
         LEFT JOIN employees e
           ON e.id = r.created_employee_id AND e.company_id = $2
        WHERE r.batch_id = $1
          AND u.user_type = 'COMPANY_USER'
          AND u.status = 'active'
          AND u.must_set_password = true
          AND u.last_login_at IS NULL
          AND lower(u.email) NOT LIKE $3
          AND NOT EXISTS (SELECT 1 FROM auth_sessions s WHERE s.user_id = u.id)
        ORDER BY r.row_number
        ${lock ? 'FOR UPDATE OF u' : ''}`,
      [
        batchDatabaseId,
        companyId,
        `%@${EMPLOYEE_IMPORT_PLACEHOLDER_EMAIL_DOMAIN}`,
      ],
    );

    // HR scoped to some branches or departments only gets their own staff.
    const accessible =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (accessible === null) {
      return rows;
    }
    const allowed = new Set(accessible);
    return rows.filter(
      (row) => row.employee_id !== null && allowed.has(Number(row.employee_id)),
    );
  }

  private async hashInBatches(accounts: EligibleAccount[]) {
    const results: Array<{
      account: EligibleAccount;
      password: string;
      hash: string;
    }> = [];
    for (let start = 0; start < accounts.length; start += BCRYPT_PARALLELISM) {
      const chunk = accounts.slice(start, start + BCRYPT_PARALLELISM);
      results.push(
        ...(await Promise.all(
          chunk.map(async (account) => {
            const password = generateTemporaryPassword();
            return { account, password, hash: await hashPassword(password) };
          }),
        )),
      );
    }
    return results;
  }

  private readIssues(batch: EmployeeImportBatch): SignInSheetIssue[] {
    const raw = batch.metadata?.sign_in_sheets;
    return Array.isArray(raw) ? (raw as SignInSheetIssue[]) : [];
  }

  private async buildWorkbook(
    batch: EmployeeImportBatch,
    accounts: Array<EligibleAccount & { password: string }>,
    issue: SignInSheetIssue,
  ): Promise<Buffer> {
    const frontendUrl = (
      this.configService.get<string>('APP_FRONTEND_URL') ?? ''
    ).replace(/\/+$/, '');
    const signInUrl = frontendUrl ? `${frontendUrl}/login` : '';

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Sign-in sheet');
    sheet.columns = [
      { header: 'Employee Number', key: 'employee_no', width: 18 },
      { header: 'Employee Name', key: 'name', width: 32 },
      { header: 'Sign-in Email', key: 'email', width: 36 },
      { header: 'Temporary Password', key: 'password', width: 22 },
      { header: 'Import Row', key: 'row_number', width: 12 },
    ];
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    for (const account of accounts) {
      sheet.addRow({
        employee_no: account.employee_no ?? '',
        name: `${account.first_name} ${account.last_name}`.trim(),
        email: account.email,
        password: account.password,
        row_number: account.row_number,
      });
    }
    // Passwords as text, so Excel never reformats them.
    sheet.getColumn('password').numFmt = '@';
    sheet.getColumn('password').font = { name: 'Consolas' };

    const notes = workbook.addWorksheet('Instructions');
    notes.columns = [{ width: 110 }];
    for (const line of [
      'Give each employee only their own row. Treat this file as confidential and delete it once the passwords are handed out.',
      signInUrl
        ? `Employees sign in at ${signInUrl} with their email and the temporary password.`
        : 'Employees sign in to HRMS with their email and the temporary password.',
      'At first sign-in they must set a new password before they can use anything else. No verification email is needed.',
      'Downloading the sign-in sheet again gives new temporary passwords to everyone who has not signed in yet; earlier sheets then stop working for them.',
      `Import ${batch.batchId}. Issued ${issue.issued_at} to ${issue.account_count} employee(s).`,
    ]) {
      notes.addRow([line]);
    }

    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
}
