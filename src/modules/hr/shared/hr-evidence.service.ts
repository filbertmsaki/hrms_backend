import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { createPublicKey, verify } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';
import { hasPermission } from '../../../common/utils/permission.util';
import { payrollBusinessDate } from '../payroll/services/payroll-setup.helpers';
import { HrAccessService } from './hr-access.service';
import {
  evidenceCode,
  HrEvidenceProviderDto,
  SignedHrEvidenceDto,
} from './hr-evidence.dto';
import { evidenceConnection, requestEvidence } from './hr-evidence-connection';

@Injectable()
export class HrEvidenceService {
  constructor(
    private readonly db: DataSource,
    private readonly access: HrAccessService,
  ) {}

  companyPermission(actor: AuthenticatedUser, permission: string) {
    if (!hasPermission(actor.permissions, permission))
      throw new ForbiddenException(
        'You do not have permission to configure this evidence source.',
      );
    const scoped = narrowActorToPermissions(actor, [permission]);
    if (!this.access.hasCompanyScope(scoped))
      throw new ForbiddenException('Company-wide scope is required.');
    return {
      companyId: this.access.ensureActorCompanyId(scoped),
      memberId: this.access.ensureActorMembershipId(scoped),
    };
  }

  async configure(actor: AuthenticatedUser, dto: HrEvidenceProviderDto) {
    const { companyId, memberId } = this.companyPermission(
      actor,
      dto.purpose === 'KPI' ? 'kpi:administer' : 'training:configure',
    );
    const issuerName =
      dto.purpose === 'CREDENTIAL' ? dto.issuerName?.trim() : null;
    if (dto.purpose === 'CREDENTIAL' && !issuerName && dto.active !== false)
      throw new BadRequestException(
        'Enter the issuing organization name for this credential provider.',
      );
    if (dto.connectionCode)
      evidenceConnection(dto.connectionCode, companyId, dto.code, dto.purpose);
    let publicKey: string;
    try {
      if (!dto.publicKey.trim().startsWith('-----BEGIN PUBLIC KEY-----'))
        throw new Error();
      const key = createPublicKey(dto.publicKey);
      if (key.asymmetricKeyType !== 'ed25519') throw new Error();
      publicKey = key.export({ type: 'spki', format: 'pem' }).toString();
    } catch {
      throw new BadRequestException(
        'Enter an Ed25519 public key in PEM format.',
      );
    }
    await this.db.query(
      `
      INSERT INTO hr_evidence_providers AS provider (company_id, purpose, code, public_key, active, updated_by, issuer_name, connection_code)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (company_id, purpose, code) DO UPDATE SET public_key = excluded.public_key, active = excluded.active,
        updated_by = excluded.updated_by, issuer_name = excluded.issuer_name,
        connection_code = CASE WHEN $9 THEN excluded.connection_code ELSE provider.connection_code END,
        poll_cursor = CASE WHEN $9 AND provider.connection_code IS DISTINCT FROM excluded.connection_code THEN NULL ELSE provider.poll_cursor END,
        next_poll_at = now(), poll_attempts = 0, poll_status = NULL
    `,
      [
        companyId,
        dto.purpose,
        dto.code,
        publicKey,
        dto.active ?? true,
        memberId,
        issuerName ?? null,
        dto.connectionCode ?? null,
        dto.connectionCode !== undefined,
      ],
    );
    return { code: dto.code, purpose: dto.purpose, active: dto.active ?? true };
  }

  list(actor: AuthenticatedUser, purpose: HrEvidenceProviderDto['purpose']) {
    const { companyId } = this.companyPermission(
      actor,
      purpose === 'KPI' ? 'kpi:administer' : 'training:configure',
    );
    return this.db.query(
      `SELECT code, active, issuer_name AS "issuerName", public_key AS "publicKey", connection_code AS "connectionCode",
      last_poll_at AS "lastPollAt", poll_status AS "pollStatus"
      FROM hr_evidence_providers WHERE company_id = $1 AND purpose = $2 ORDER BY code`,
      [companyId, purpose],
    );
  }

  async issuerEvidence(
    companyId: number,
    providerCode: string,
    issuer: string,
    details: Record<string, unknown>,
  ) {
    const [provider] = await this.db.query<Array<{ connection_code: string }>>(
      `SELECT connection_code FROM hr_evidence_providers
      WHERE company_id = $1 AND purpose = 'CREDENTIAL' AND code = $2 AND active AND issuer_name = $3`,
      [companyId, providerCode, issuer],
    );
    if (!provider?.connection_code)
      throw new BadRequestException(
        'Choose an active connection for this credential issuer.',
      );
    const connection = evidenceConnection(
      provider.connection_code,
      companyId,
      providerCode,
      'CREDENTIAL',
    );
    const result = (await requestEvidence(connection, {
      companyId,
      providerCode,
      ...details,
    })) as { evidence?: unknown } | null;
    if (typeof result?.evidence !== 'string' || result.evidence.length > 12000)
      throw new BadGatewayException(
        'The credential issuer did not return signed evidence.',
      );
    return result.evidence;
  }

  async verify(
    manager: EntityManager,
    companyId: number,
    purpose: HrEvidenceProviderDto['purpose'],
    dto: SignedHrEvidenceDto,
  ): Promise<
    Record<string, unknown> & { reference: string; issuedAt: string }
  > {
    const [provider] = await manager.query<
      Array<{ public_key: string; issuer_name: string | null }>
    >(
      'SELECT public_key, issuer_name FROM hr_evidence_providers WHERE company_id = $1 AND purpose = $2 AND code = $3 AND active FOR SHARE',
      [companyId, purpose, dto.providerCode],
    );
    if (!provider)
      throw new BadRequestException(
        'Choose an active approved evidence provider.',
      );
    const parts = dto.evidence.split('.');
    if (
      parts.length !== 2 ||
      parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))
    )
      throw new BadRequestException(
        'Provide the signed evidence in the expected format.',
      );
    const [encoded, signature] = parts;
    const payload = Buffer.from(encoded, 'base64url');
    if (
      !verify(
        null,
        payload,
        provider.public_key,
        Buffer.from(signature, 'base64url'),
      )
    )
      throw new BadRequestException(
        'The issuer signature could not be verified.',
      );
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(payload.toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new BadRequestException(
        'The signed evidence must contain a JSON object.',
      );
    }
    if (
      !record ||
      record.companyId !== companyId ||
      record.purpose !== purpose ||
      record.providerCode !== dto.providerCode ||
      typeof record.reference !== 'string' ||
      !/^[A-Za-z0-9_.:/-]{1,120}$/.test(record.reference) ||
      typeof record.issuedAt !== 'string' ||
      !Number.isFinite(Date.parse(record.issuedAt)) ||
      Date.parse(record.issuedAt) > Date.now() ||
      Date.parse(record.issuedAt) < Date.now() - 7 * 86_400_000
    ) {
      throw new BadRequestException(
        'The signed evidence has an invalid purpose, company, reference, or issue date.',
      );
    }
    if (purpose === 'CREDENTIAL' && record.issuer !== provider.issuer_name)
      throw new BadRequestException(
        'The signed issuer does not match the organization registered for this key.',
      );
    return {
      ...record,
      reference: record.reference,
      issuedAt: record.issuedAt,
    };
  }

  async importKpi(actor: AuthenticatedUser, dto: SignedHrEvidenceDto) {
    const { companyId, memberId } = this.companyPermission(
      actor,
      'kpi:administer',
    );
    return this.db.transaction((manager) =>
      this.recordObservation(manager, companyId, memberId, dto),
    );
  }

  async recordObservation(
    manager: EntityManager,
    companyId: number,
    memberId: number,
    dto: SignedHrEvidenceDto,
  ) {
    const record = await this.verify(manager, companyId, 'KPI', dto);
    if (
      typeof record.metricCode !== 'string' ||
      !evidenceCode.test(record.metricCode) ||
      typeof record.observedOn !== 'string' ||
      !/^\d{4}-\d\d-\d\d$/.test(record.observedOn) ||
      !Number.isFinite(Date.parse(record.observedOn)) ||
      new Date(record.observedOn).toISOString().slice(0, 10) !==
        record.observedOn ||
      record.observedOn > payrollBusinessDate() ||
      typeof record.value !== 'string' ||
      !/^-?\d{1,10}(\.\d{1,4})?$/.test(record.value) ||
      !Number.isSafeInteger(record.employeeId)
    ) {
      throw new BadRequestException(
        'Invalid signed employee, metric code, date, or decimal value.',
      );
    }
    const [employee] = await manager.query<unknown[]>(
      'SELECT 1 FROM employees WHERE company_id = $1 AND id = $2 AND (hire_date IS NULL OR hire_date <= $3) AND (exit_date IS NULL OR exit_date >= $3)',
      [companyId, record.employeeId, record.observedOn],
    );
    if (!employee)
      throw new BadRequestException(
        'No matching employment record covers the observation date.',
      );
    const args = [
      companyId,
      dto.providerCode,
      record.reference,
      record.employeeId,
      record.metricCode,
      record.observedOn,
      record.value,
      memberId,
    ];
    const [inserted] = await manager.query<Array<{ id: string }>>(
      `
        INSERT INTO kpi_external_observations (company_id, provider_code, reference, employee_id, metric_code, observed_on, value, accepted_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id
      `,
      args,
    );
    if (inserted) return { id: inserted.id, recorded: true };
    const [existing] = await manager.query<Array<{ id: string }>>(
      `
        SELECT id FROM kpi_external_observations WHERE company_id = $1 AND provider_code = $2 AND reference = $3
          AND employee_id = $4 AND metric_code = $5 AND observed_on = $6 AND value = $7::numeric
      `,
      args.slice(0, 7),
    );
    if (!existing)
      throw new ConflictException(
        'Evidence already exists for this reference or daily metric.',
      );
    return { id: existing.id, recorded: false };
  }
}
