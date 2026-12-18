import { BadRequestException, Injectable } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  Matches,
  Min,
} from 'class-validator';
import { DataSource } from 'typeorm';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { todayInTanzania } from '../contracts/contract-exit.service';
import {
  classifyNationality,
  classifyProbation,
  EmployeeCategory,
  WorkingArrangement,
} from '../shared/employment-classification';
import { HrAccessService } from '../shared/hr-access.service';

export class EmploymentClassificationReportQuery {
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  as_of?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branch_id?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  department_id?: number;

  @IsOptional()
  @IsEnum(EmployeeCategory)
  employee_category?: EmployeeCategory;

  @IsOptional()
  @IsEnum(WorkingArrangement)
  working_arrangement?: WorkingArrangement;
}

type ClassificationRow = {
  category: string | null;
  arrangement: string | null;
  nationality: string | null;
  employment_status: string | null;
  confirmation_status: string | null;
  contract_type: string | null;
  fixed_term_reason: string | null;
  contract_expired: boolean;
  contract_expiring: boolean;
  probation_due: boolean | null;
  permit_expiring: boolean | null;
};

@Injectable()
export class EmploymentClassificationReportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
  ) {}

  async summarize(
    actor: AuthenticatedUser,
    query: EmploymentClassificationReportQuery,
  ) {
    const today = todayInTanzania();
    const asOf = query.as_of ?? today;
    if (asOf > today)
      throw new BadRequestException('Use today or an earlier reporting date.');
    const companyId = this.access.ensureActorCompanyId(actor);
    const visibleIds = await this.access.getAccessibleEmployeeIds(actor);
    const historical = asOf < today;
    const rows =
      visibleIds?.length === 0
        ? []
        : await this.dataSource.query<ClassificationRow[]>(
            `
      WITH classified AS (
        SELECT employee.id,
          CASE WHEN $4 THEN classification.new_values->>'employee_category' ELSE employee.employee_category END AS category,
          CASE WHEN $4 THEN classification.new_values->>'working_arrangement' ELSE employee.working_arrangement END AS arrangement,
          CASE WHEN $4 THEN NULL ELSE employee.nationality END AS nationality,
          CASE WHEN $4 THEN lifecycle.new_values->>'employment_status' ELSE employee.employment_status::text END AS employment_status,
          CASE WHEN $4 THEN NULL ELSE employee.confirmation_status END AS confirmation_status,
          CASE WHEN contract.end_date IS NULL OR contract.end_date >= $3::date THEN contract.contract_type END AS contract_type,
          CASE WHEN contract.contract_type = 'FIXED_TERM' AND contract.end_date >= $3::date THEN contract.particulars->>'fixed_term_reason' END AS fixed_term_reason,
          COALESCE(contract.end_date < $3::date, false) AS contract_expired,
          COALESCE(contract.end_date BETWEEN $3::date AND $3::date + 30, false) AS contract_expiring,
          CASE WHEN $4 THEN NULL ELSE COALESCE(employee.confirmation_status IN ('PROBATION','PROBATION_EXTENDED','CONFIRMATION_DUE')
            AND employee.probation_end_date BETWEEN $3::date AND $3::date + 30, false) END AS probation_due,
          CASE WHEN $4 THEN NULL ELSE EXISTS (
            SELECT 1 FROM employee_identifications permit
            WHERE permit.employee_id = employee.id AND permit.is_verified
              AND permit.identification_type::text IN ('work_permit','work_permit_exemption','residence_permit')
              AND permit.expiry_date BETWEEN $3::date AND $3::date + 30
          ) END AS permit_expiring
        FROM employees employee
        LEFT JOIN LATERAL (
          SELECT event.new_values
          FROM employee_employment_events event
          WHERE $4 AND event.company_id = employee.company_id AND event.employee_id = employee.id
            AND event.event_type = 'CLASSIFICATION_CHANGED' AND event.effective_date <= $3::date
          ORDER BY event.effective_date DESC, event.id DESC LIMIT 1
        ) classification ON true
        LEFT JOIN LATERAL (
          SELECT event.new_values
          FROM employee_employment_events event
          WHERE $4 AND event.company_id = employee.company_id AND event.employee_id = employee.id
            AND event.new_values ? 'employment_status' AND event.effective_date <= $3::date
          ORDER BY event.effective_date DESC, event.id DESC LIMIT 1
        ) lifecycle ON true
        LEFT JOIN LATERAL (
          SELECT contract.contract_type, contract.end_date, contract.particulars
          FROM employment_contracts contract
          WHERE contract.company_id = employee.company_id AND contract.employee_id = employee.id
            AND contract.start_date <= $3::date
            AND (
              contract.status = 'SIGNED' OR
              (contract.status = 'SUPERSEDED' AND contract.superseded_effective_date > $3::date) OR
              (contract.status = 'TERMINATED' AND contract.ended_at > $3::date)
            )
            AND (contract.ended_at IS NULL OR contract.ended_at > $3::date)
          ORDER BY contract.start_date DESC, contract.version DESC LIMIT 1
        ) contract ON true
        WHERE employee.company_id = $1
          AND ($2::integer[] IS NULL OR employee.id = ANY($2::integer[]))
          AND COALESCE(employee.hire_date, employee.created_at::date) <= $3::date
          AND ($5::integer IS NULL OR CASE WHEN $4 THEN EXISTS (
            SELECT 1 FROM employee_branch_assignments branch
            WHERE branch.company_id = employee.company_id AND branch.employee_id = employee.id
              AND branch.branch_id = $5 AND branch.status <> 'CANCELLED'
              AND branch.effective_from <= $3::date AND (branch.effective_to IS NULL OR branch.effective_to >= $3::date)
          ) ELSE employee.primary_branch_id = $5 END)
          AND ($6::integer IS NULL OR CASE WHEN $4 THEN EXISTS (
            SELECT 1 FROM employee_department_assignment_history department
            WHERE department.company_id = employee.company_id AND department.employee_id = employee.id
              AND department.department_id = $6 AND department.is_primary AND department.status <> 'CANCELLED'
              AND department.effective_from <= $3::date AND (department.effective_to IS NULL OR department.effective_to >= $3::date)
          ) ELSE employee.primary_department_id = $6 END)
      )
      SELECT category, arrangement, nationality, employment_status, confirmation_status,
        contract_type, fixed_term_reason, contract_expired, contract_expiring, probation_due, permit_expiring
      FROM classified WHERE ($7::text IS NULL OR category = $7) AND ($8::text IS NULL OR arrangement = $8)
    `,
            [
              companyId,
              visibleIds,
              asOf,
              historical,
              query.branch_id ?? null,
              query.department_id ?? null,
              query.employee_category ?? null,
              query.working_arrangement ?? null,
            ],
          );
    const groups: Record<string, Record<string, number>> = {
      employee_category: {},
      working_arrangement: {},
      employment_status: {},
      contract_type: {},
      fixed_term_reason: {},
      nationality_classification: {},
      probation_status: {},
    };
    const employmentCounts = {
      records: rows.length,
      employed: 0,
      contract_expiring: 0,
      contract_expired: 0,
      probation_due: historical ? null : 0,
      permit_expiring: historical ? null : 0,
    };
    for (const row of rows) {
      const status = row.employment_status?.toUpperCase() ?? null;
      const employed = status === 'ACTIVE' || status === 'SUSPENDED';
      if (employed) employmentCounts.employed++;
      if (employed && row.contract_expiring)
        employmentCounts.contract_expiring++;
      if (employed && row.contract_expired) employmentCounts.contract_expired++;
      if (employed && row.probation_due) employmentCounts.probation_due!++;
      if (employed && row.permit_expiring) employmentCounts.permit_expiring!++;
      const codes = {
        employee_category: row.category,
        working_arrangement: row.arrangement,
        employment_status: status,
        contract_type: row.contract_type,
        fixed_term_reason: row.fixed_term_reason,
        nationality_classification: classifyNationality(row.nationality),
        probation_status: classifyProbation(row.confirmation_status),
      };
      for (const [key, code] of Object.entries(codes)) {
        if (key !== 'employment_status' && !employed) continue;
        if (key === 'fixed_term_reason' && row.contract_type !== 'FIXED_TERM')
          continue;
        const bucket = code ?? 'UNRECORDED';
        groups[key][bucket] = (groups[key][bucket] ?? 0) + 1;
      }
    }
    return { as_of: asOf, counts: employmentCounts, groups };
  }
}
