import {
  BadGatewayException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { CompaniesService } from '../../companies/companies.service';
import { evidenceConnection, requestEvidence } from './hr-evidence-connection';
import { HrEvidenceService } from './hr-evidence.service';

type Provider = {
  company_id: number;
  code: string;
  updated_by: number;
  connection_code: string;
  poll_cursor: string | null;
  user_id: number;
};

@Injectable()
export class HrEvidencePollService {
  private readonly logger = new Logger(HrEvidencePollService.name);

  constructor(
    private readonly db: DataSource,
    private readonly companies: CompaniesService,
    private readonly evidence: HrEvidenceService,
  ) {}

  @Cron('0 */5 * * * *', { waitForCompletion: true })
  async run() {
    const providers = await this.db.query<
      Array<Pick<Provider, 'company_id' | 'code'>>
    >(`SELECT company_id, code
      FROM hr_evidence_providers WHERE purpose = 'KPI' AND active AND connection_code IS NOT NULL AND next_poll_at <= now()
      ORDER BY next_poll_at, company_id, code LIMIT 25`);
    for (const { company_id, code } of providers)
      await this.poll(company_id, code);
  }

  async runNow(actor: AuthenticatedUser, code: string) {
    const { companyId } = this.evidence.companyPermission(
      actor,
      'kpi:administer',
    );
    const result = await this.poll(companyId, code, actor);
    if (result.status === 'UNAVAILABLE')
      throw new NotFoundException('Active KPI connection not found.');
    return result;
  }

  private async poll(
    companyId: number,
    code: string,
    actor?: AuthenticatedUser,
  ) {
    let attempted: Provider | undefined;
    try {
      return await this.db.transaction(async (manager) => {
        const [lock] = await manager.query<Array<{ locked: boolean }>>(
          'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked',
          [`hr-evidence-poll:${companyId}:${code}`],
        );
        if (!lock.locked) return { status: 'RUNNING' };
        const [provider] = await manager.query<Provider[]>(
          `SELECT provider.*, member.user_id FROM hr_evidence_providers provider
          JOIN company_users member ON member.company_id = provider.company_id AND member.id = provider.updated_by
          WHERE provider.company_id = $1 AND provider.purpose = 'KPI' AND provider.code = $2 AND provider.active
            AND provider.connection_code IS NOT NULL AND ($3 OR provider.next_poll_at <= now()) FOR UPDATE OF provider`,
          [companyId, code, Boolean(actor)],
        );
        if (!provider) return { status: 'UNAVAILABLE' };
        attempted = provider;
        const context = await this.companies.getMembershipContext(
          actor?.id ?? provider.user_id,
          companyId,
          manager,
        );
        const { memberId } = this.evidence.companyPermission(
          {
            id: actor?.id ?? provider.user_id,
            email: actor?.email ?? '',
            scope: 'company',
            userType: 'COMPANY_USER',
            companyId,
            companyMembershipId: context.membershipId,
            employeeId: context.employeeId ?? undefined,
            companyModules: context.modules,
            roles: context.roles,
            permissions: context.permissions,
            grants: context.grants,
          },
          'kpi:administer',
        );
        const connection = evidenceConnection(
          provider.connection_code,
          companyId,
          code,
          'KPI',
        );
        const limit = 100;
        const response = (await requestEvidence(connection, {
          companyId,
          providerCode: code,
          cursor: provider.poll_cursor,
          limit,
        })) as { observations?: unknown; nextCursor?: unknown } | null;
        if (
          !Array.isArray(response?.observations) ||
          response.observations.length > limit ||
          typeof response.nextCursor !== 'string' ||
          !/^[A-Za-z0-9_.:/=+-]{1,500}$/.test(response.nextCursor) ||
          (response.observations.length &&
            response.nextCursor === provider.poll_cursor)
        ) {
          throw new BadGatewayException(
            'The provider returned an invalid observation page.',
          );
        }
        let imported = 0;
        for (const evidence of response.observations as unknown[]) {
          if (typeof evidence !== 'string' || evidence.length > 12000)
            throw new BadGatewayException(
              'The provider returned an invalid observation.',
            );
          const result = await this.evidence.recordObservation(
            manager,
            companyId,
            memberId,
            { providerCode: code, evidence },
          );
          if (result.recorded) imported++;
        }
        await manager.query(
          `UPDATE hr_evidence_providers SET poll_cursor = $3, poll_status = 'SYNCED', poll_attempts = 0,
          last_poll_at = now(), next_poll_at = now() + interval '5 minutes' WHERE company_id = $1 AND purpose = 'KPI' AND code = $2`,
          [companyId, code, response.nextCursor],
        );
        return { status: 'SYNCED', imported };
      });
    } catch {
      this.logger.warn(
        `Evidence synchronization failed for company ${companyId}, provider ${code}`,
      );
      if (attempted)
        await this.db.query(
          `UPDATE hr_evidence_providers SET poll_status = 'RETRY', poll_attempts = poll_attempts + 1,
        last_poll_at = now(), next_poll_at = now() + LEAST(360, 5 * POWER(2, LEAST(poll_attempts, 7))) * interval '1 minute'
        WHERE company_id = $1 AND purpose = 'KPI' AND code = $2 AND active AND updated_by = $3
          AND connection_code = $4 AND poll_cursor IS NOT DISTINCT FROM $5`,
          [
            companyId,
            code,
            attempted.updated_by,
            attempted.connection_code,
            attempted.poll_cursor,
          ],
        );
      return { status: 'RETRY' };
    }
  }
}
