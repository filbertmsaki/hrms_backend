import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { DataSource, type EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { Employee } from '../../employees/entities/employee.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  loadStatutoryFilingSource,
  statutoryFilingPeriod,
  statutoryFilingSnapshot,
} from '../../../analytics/services/statutory-filing-report';
import type {
  DecidePayeCertificateDto,
  PayeCertificatePeriodDto,
  PreparePayeCertificateDto,
  ServePayeCertificateDto,
} from '../dto/paye-certificate.dto';
import { PayrollAuditService } from './payroll-audit.service';
import { getYtd, openingBalanceV2 } from '../opening-balances/payroll-ytd';
import { lockPayrollLifecycle } from './payroll-change-window';
import { PayrollMoney } from './payroll-money.util';
import { payrollBusinessDate } from './payroll-setup.helpers';

const fields = `id, employee_id, tax_year, through::text AS through, reference, authority_reference,
  evidence, created_at, issued_at, superseded_at, rejected_at, served_at::text AS served_at,
  delivery_reference, prepared_by, issued_by`;

type Certificate = {
  id: number;
  employee_id: number;
  tax_year: number;
  through: string;
  prepared_by: number;
  issued_at: Date | null;
  superseded_at: Date | null;
  rejected_at: Date | null;
  source_hash: string;
  served_at: string | null;
};
type CertificateSummary = Omit<Certificate, 'source_hash'> & {
  reference: string;
  authority_reference: string;
  evidence: unknown;
  created_at: Date;
  delivery_reference: string | null;
  issued_by: number | null;
};

@Injectable()
export class PayeCertificatesService {
  constructor(
    private readonly db: DataSource,
    private readonly access: HrAccessService,
    private readonly audit: PayrollAuditService,
  ) {}

  private async employee(
    manager: EntityManager,
    actor: AuthenticatedUser,
    id: number,
    permission: string,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const employee = await manager
      .getRepository(Employee)
      .findOneBy({ id, company_id: companyId });
    if (!employee) throw new NotFoundException('Employee not found.');
    await this.access.assertCanAccessEmployee(
      narrowActorToPermissions(actor, [permission]),
      employee,
    );
    return { employee, companyId };
  }

  private async evidence(
    manager: EntityManager,
    employee: Employee,
    dto: PayeCertificatePeriodDto,
  ) {
    const today = payrollBusinessDate();
    const from = `${dto.year}-01-01`;
    const yearEnd = `${dto.year}-12-31`;
    const exitDate = employee.exit_date;
    const leftDuringYear = Boolean(
      exitDate && exitDate >= from && exitDate <= yearEnd && exitDate <= today,
    );
    const through = dto.through ?? (yearEnd <= today ? yearEnd : today);
    if (
      through < from ||
      through > yearEnd ||
      through > today ||
      (!leftDuringYear && (through !== yearEnd || through === today)) ||
      (leftDuringYear && exitDate && through < exitDate)
    )
      throw new BadRequestException(
        'Use a completed tax year or a date on or after the verified leaving date in that year.',
      );
    const period = statutoryFilingPeriod(
      { report_code: 'PAYE', date_from: from, date_to: through },
      today,
    );
    const includeOpening = await openingBalanceV2(manager, employee.company_id);
    const rows = await loadStatutoryFilingSource(
      manager,
      employee.company_id,
      period,
      employee.id,
    );
    const { lines, issues } = statutoryFilingSnapshot(rows, period);
    const opening = includeOpening
      ? await getYtd(
          manager,
          employee.company_id,
          employee.id,
          dto.year,
          through,
          {
            from,
            currency: 'TZS',
            openingOnly: true,
          },
        )
      : [];
    if (
      opening.some(
        (row) =>
          row.partialOpening ||
          (row.openingEntries > 0 &&
            (row.gross == null ||
              row.paye == null ||
              row.non_cash_benefits == null)),
      )
    )
      throw new ConflictException(
        'Verify the historical gross, benefits and withholding evidence before preparing this certificate.',
      );
    if (issues.length || lines.some(({ gross_pay }) => gross_pay == null))
      throw new ConflictException(
        'Resolve missing salary payments, gross allocations or withholding reviews for this employee first.',
      );
    if (
      (!lines.length && !opening.some((row) => row.openingEntries > 0)) ||
      lines.some(({ currency }) => currency !== 'TZS')
    )
      throw new ConflictException(
        'Verified TZS payment and withholding records are required for this certificate.',
      );
    const evidence = {
      from,
      through,
      employee_number: employee.employee_no,
      currency: 'TZS',
      gross_payments: PayrollMoney.add(
        ...lines.map(({ gross_pay }) => gross_pay),
        ...opening.map(({ gross }) => gross),
      ),
      non_cash_benefits: PayrollMoney.add(
        ...lines.map(({ non_cash_benefits }) => non_cash_benefits),
        ...opening.map(({ non_cash_benefits }) => non_cash_benefits),
      ),
      paye_withheld: PayrollMoney.add(
        ...lines.map(({ employee_amount }) => employee_amount),
        ...opening.map(({ paye }) => paye),
      ),
      payment_sources: lines.length,
    };
    return {
      ...evidence,
      evidence_hash: createHash('sha256')
        .update(
          JSON.stringify(
            opening.length ? [evidence, lines, opening] : [evidence, lines],
          ),
        )
        .digest('hex'),
    };
  }

  async preview(
    actor: AuthenticatedUser,
    id: number,
    dto: PayeCertificatePeriodDto,
  ) {
    const { employee } = await this.employee(
      this.db.manager,
      actor,
      id,
      'payroll:arrears-prepare',
    );
    return this.evidence(this.db.manager, employee, dto);
  }

  async prepare(
    actor: AuthenticatedUser,
    id: number,
    dto: PreparePayeCertificateDto,
  ) {
    const pdf = Buffer.from(dto.pdf_base64, 'base64');
    try {
      if (
        !pdf.subarray(0, 5).equals(Buffer.from('%PDF-')) ||
        !(await PDFDocument.load(pdf)).getPageCount()
      )
        throw new Error('Invalid PDF');
    } catch {
      throw new BadRequestException(
        'Upload the completed, readable certificate PDF.',
      );
    }
    return this.db.transaction(async (manager) => {
      const { employee, companyId } = await this.employee(
        manager,
        actor,
        id,
        'payroll:arrears-prepare',
      );
      await lockPayrollLifecycle(manager, companyId);
      const member = this.access.ensureActorMembershipId(actor);
      if (employee.company_user_id === member)
        throw new ForbiddenException(
          'A payroll officer must prepare this certificate for the employee.',
        );
      const { evidence_hash, ...evidence } = await this.evidence(
        manager,
        employee,
        dto,
      );
      if (dto.evidence_hash !== evidence_hash)
        throw new ConflictException(
          'PAYE evidence changed. Review the new totals before attaching the certificate.',
        );
      const [record] = await manager.query<CertificateSummary[]>(
        `
        INSERT INTO payroll_paye_certificates
          (company_id,employee_id,tax_year,through,reference,authority_reference,evidence,source_hash,pdf,prepared_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT DO NOTHING RETURNING ${fields}`,
        [
          companyId,
          id,
          dto.year,
          evidence.through,
          dto.reference.trim(),
          dto.authority_reference.trim(),
          evidence,
          evidence_hash,
          pdf,
          member,
        ],
      );
      if (!record)
        throw new ConflictException(
          'A certificate draft or this reference already exists.',
        );
      await this.log(manager, actor, companyId, record.id, 'prepared');
      return record;
    });
  }

  async decide(
    actor: AuthenticatedUser,
    employeeId: number,
    id: number,
    dto: DecidePayeCertificateDto,
  ) {
    return this.db.transaction(async (manager) => {
      const { employee, companyId } = await this.employee(
        manager,
        actor,
        employeeId,
        'payroll:arrears-approve',
      );
      await lockPayrollLifecycle(manager, companyId);
      const member = this.access.ensureActorMembershipId(actor);
      const [row] = await manager.query<Certificate[]>(
        `SELECT ${fields},source_hash FROM payroll_paye_certificates
         WHERE (company_id,employee_id,id)=($1,$2,$3) FOR UPDATE`,
        [companyId, employeeId, id],
      );
      if (!row) throw new NotFoundException('PAYE certificate not found.');
      if (row.issued_at || row.rejected_at)
        throw new ConflictException('Choose a certificate awaiting review.');
      if (row.prepared_by === member || employee.company_user_id === member)
        throw new ForbiddenException(
          'An independent payroll reviewer must decide this certificate.',
        );
      if (dto.action === 'ISSUE') {
        const current = await this.evidence(manager, employee, {
          year: row.tax_year,
          through: row.through,
        });
        if (current.evidence_hash !== row.source_hash)
          throw new ConflictException(
            'Evidence changed. Reject this draft and prepare a corrected certificate.',
          );
        await manager.query(
          `
          UPDATE payroll_paye_certificates SET superseded_at=now()
          WHERE (company_id,employee_id,tax_year)=($1,$2,$3)
            AND issued_at IS NOT NULL AND superseded_at IS NULL`,
          [companyId, employeeId, row.tax_year],
        );
      }
      const [updated] = await manager.query<CertificateSummary[]>(
        `
        WITH changed AS (UPDATE payroll_paye_certificates SET
          issued_by=CASE WHEN $4='ISSUE' THEN $5::int ELSE NULL END,
          issued_at=CASE WHEN $4='ISSUE' THEN now() ELSE NULL END,
          rejected_at=CASE WHEN $4='REJECT' THEN now() ELSE NULL END
        WHERE (company_id,employee_id,id)=($1,$2,$3) RETURNING ${fields})
        SELECT * FROM changed`,
        [companyId, employeeId, id, dto.action, member],
      );
      await this.log(
        manager,
        actor,
        companyId,
        id,
        dto.action === 'ISSUE' ? 'issued' : 'rejected',
      );
      return updated;
    });
  }

  async serve(
    actor: AuthenticatedUser,
    employeeId: number,
    id: number,
    dto: ServePayeCertificateDto,
  ) {
    return this.db.transaction(async (manager) => {
      const { companyId } = await this.employee(
        manager,
        actor,
        employeeId,
        'payroll:arrears-approve',
      );
      const [row] = await manager.query<CertificateSummary[]>(
        `WITH changed AS (UPDATE payroll_paye_certificates SET served_at=$4,delivery_reference=$5
         WHERE (company_id,employee_id,id)=($1,$2,$3) AND issued_at IS NOT NULL AND served_at IS NULL
           AND $4::date BETWEEN (issued_at AT TIME ZONE 'Africa/Dar_es_Salaam')::date AND $6::date
         RETURNING ${fields}) SELECT * FROM changed`,
        [
          companyId,
          employeeId,
          id,
          dto.served_on,
          dto.reference.trim(),
          payrollBusinessDate(),
        ],
      );
      if (!row)
        throw new ConflictException(
          'Record delivery between issuance and today for an issued, unserved certificate.',
        );
      await this.log(manager, actor, companyId, id, 'served');
      return row;
    });
  }

  async list(actor: AuthenticatedUser, employeeId: number) {
    const { companyId } = await this.employee(
      this.db.manager,
      actor,
      employeeId,
      'payroll:arrears-read',
    );
    return this.db.query<CertificateSummary[]>(
      `SELECT ${fields} FROM payroll_paye_certificates
       WHERE (company_id,employee_id)=($1,$2) ORDER BY id DESC LIMIT 100`,
      [companyId, employeeId],
    );
  }

  selfList(companyId: number, employeeId: number) {
    return this.db.query<
      Pick<
        CertificateSummary,
        'id' | 'tax_year' | 'through' | 'reference' | 'issued_at'
      >[]
    >(
      `SELECT id,tax_year,through::text AS through,reference,issued_at
       FROM payroll_paye_certificates WHERE (company_id,employee_id)=($1,$2)
         AND issued_at IS NOT NULL AND superseded_at IS NULL ORDER BY tax_year DESC`,
      [companyId, employeeId],
    );
  }

  async pdf(companyId: number, employeeId: number, id: number, own: boolean) {
    const [row] = await this.db.query<{ pdf: Buffer }[]>(
      `SELECT pdf FROM payroll_paye_certificates
       WHERE (company_id,employee_id,id)=($1,$2,$3)
         AND (NOT $4::boolean OR (issued_at IS NOT NULL AND superseded_at IS NULL))`,
      [companyId, employeeId, id, own],
    );
    if (!row) throw new NotFoundException('PAYE certificate not found.');
    return row.pdf;
  }

  async staffPdf(actor: AuthenticatedUser, employeeId: number, id: number) {
    const { companyId } = await this.employee(
      this.db.manager,
      actor,
      employeeId,
      'payroll:arrears-read',
    );
    return this.pdf(companyId, employeeId, id, false);
  }

  private log(
    manager: EntityManager,
    actor: AuthenticatedUser,
    companyId: number,
    id: number,
    action: string,
  ) {
    return this.audit.log(
      {
        actor,
        companyId,
        entityType: 'PAYE_CERTIFICATE',
        entityId: id,
        action: `payroll.paye_certificate.${action}`,
      },
      manager,
    );
  }
}
