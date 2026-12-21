import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Employee } from '../../../hr/employees/entities/employee.entity';
import { todayInTanzania } from '../../../hr/contracts/contract-exit.service';
import { activeContractPredicate } from '../../../hr/contracts/contract-lifecycle';
import {
  classifyNationality,
  classifyProbation,
} from '../../../hr/shared/employment-classification';
import {
  ReportRunner,
  ReportRunnerContext,
  ReportRunnerResult,
} from '../../interfaces/report-runner.interface';

@Injectable()
export class EmployeeMasterReportRunner implements ReportRunner {
  readonly reportCode = 'EMPLOYEE_DIRECTORY';

  constructor(
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
  ) {}

  async generate(context: ReportRunnerContext): Promise<ReportRunnerResult> {
    const today = todayInTanzania();
    const asOf = context.dateTo ?? today;
    const historical = asOf < today;
    const classificationAt = (
      key: 'employee_category' | 'working_arrangement',
    ) =>
      historical
        ? `(SELECT event.new_values->>'${key}'
          FROM employee_employment_events event
          WHERE event.company_id = employee.company_id AND event.employee_id = employee.id
            AND event.event_type = 'CLASSIFICATION_CHANGED' AND event.effective_date <= :asOf
          ORDER BY event.effective_date DESC, event.id DESC LIMIT 1)`
        : `employee.${key}`;
    const contractAt = (value: string) => `(
      SELECT ${value} FROM employment_contracts contract
      WHERE contract.company_id = employee.company_id AND contract.employee_id = employee.id
        AND ((${activeContractPredicate('contract', ':asOf')}) OR
          (contract.status = 'TERMINATED' AND contract.ended_at > :asOf
            AND contract.start_date <= :asOf AND (contract.end_date IS NULL OR contract.end_date >= :asOf)))
      ORDER BY contract.start_date DESC, contract.version DESC LIMIT 1
    )`;
    const qb = this.employeeRepository
      .createQueryBuilder('employee')
      .leftJoin('employee.primary_branch', 'branch')
      .leftJoin('employee.primary_department', 'department')
      .leftJoin('employee.primary_position', 'position')
      .select('employee.employee_no', 'employeeNumber')
      .addSelect('employee.first_name', 'firstName')
      .addSelect('employee.middle_name', 'middleName')
      .addSelect('employee.last_name', 'lastName')
      .addSelect(
        historical
          ? `(
        SELECT event.new_values->>'employment_status' FROM employee_employment_events event
        WHERE event.company_id = employee.company_id AND event.employee_id = employee.id
          AND event.effective_date <= :asOf AND event.new_values ? 'employment_status'
        ORDER BY event.effective_date DESC, event.id DESC LIMIT 1
      )`
          : 'employee.employment_status',
        'employmentStatus',
      )
      .addSelect(classificationAt('employee_category'), 'employeeCategory')
      .addSelect(classificationAt('working_arrangement'), 'workingArrangement')
      .addSelect(
        historical ? 'NULL::text' : 'employee.nationality',
        'nationality',
      )
      .addSelect(
        historical ? 'NULL::text' : 'employee.confirmation_status',
        'confirmationStatus',
      )
      .addSelect(contractAt('contract.contract_type'), 'contractType')
      .addSelect(
        contractAt("contract.particulars->>'fixed_term_reason'"),
        'fixedTermReason',
      )
      .addSelect(contractAt('contract.start_date::text'), 'contractStartDate')
      .addSelect(contractAt('contract.end_date::text'), 'contractEndDate')
      .addSelect('employee.hire_date', 'hireDate')
      .addSelect('branch.name', 'branchName')
      .addSelect('department.name', 'departmentName')
      .addSelect('position.name', 'positionName')
      .where('employee.company_id = :companyId', {
        companyId: context.companyId,
        asOf,
      })
      .andWhere('employee.hire_date IS NULL OR employee.hire_date <= :asOf')
      .orderBy('employee.employee_no', 'ASC');

    const branchId = context.reportFilters?.branch_id;
    if (branchId) {
      qb.andWhere('employee.primary_branch_id = :branchId', { branchId });
    }

    const departmentId = context.reportFilters?.department_id;
    if (departmentId) {
      qb.andWhere('employee.primary_department_id = :departmentId', {
        departmentId,
      });
    }

    const rows = await qb.getRawMany<{
      employeeNumber: string;
      firstName: string;
      middleName: string | null;
      lastName: string;
      employmentStatus: string;
      employeeCategory: string | null;
      workingArrangement: string | null;
      nationality: string | null;
      confirmationStatus: string | null;
      contractType: string | null;
      fixedTermReason: string | null;
      contractStartDate: string | null;
      contractEndDate: string | null;
      hireDate: string | null;
      branchName: string | null;
      departmentName: string | null;
      positionName: string | null;
    }>();

    const header = [
      'Employee Number',
      'First Name',
      'Middle Name',
      'Last Name',
      'Employment Status',
      'Employee Category',
      'Working Arrangement',
      'Nationality Classification',
      'Probation Status',
      'Contract Type',
      'Fixed-Term Contract Reason',
      'Contract Start Date',
      'Contract End Date',
      'Hire Date',
      'Branch',
      'Department',
      'Position',
    ];

    const lines = [header.join(',')];
    for (const row of rows) {
      lines.push(
        [
          row.employeeNumber,
          row.firstName,
          row.middleName ?? '',
          row.lastName,
          this.label(row.employmentStatus),
          this.label(row.employeeCategory),
          this.label(row.workingArrangement),
          this.label(classifyNationality(row.nationality)),
          this.label(classifyProbation(row.confirmationStatus)),
          this.label(row.contractType),
          this.label(row.fixedTermReason),
          row.contractStartDate,
          row.contractEndDate,
          row.hireDate ?? '',
          row.branchName ?? '',
          row.departmentName ?? '',
          row.positionName ?? '',
        ]
          .map((value) => this.escapeCsvCell(String(value ?? '')))
          .join(','),
      );
    }

    const buffer = Buffer.from(lines.join('\r\n'), 'utf8');
    const filename = context.filenamePattern
      .replace(/\{\{\s*reportDate\s*\}\}/g, context.dateTo ?? 'export')
      .replace(/\.(xlsx|pdf)$/i, '.csv');

    return {
      filename,
      mimeType: 'text/csv',
      buffer,
      recordCount: rows.length,
    };
  }

  private escapeCsvCell(value: string): string {
    if (/^[=+@-]/.test(value)) value = `'${value}`;
    if (!/[",\r\n]/.test(value)) {
      return value;
    }

    return `"${value.replace(/"/g, '""')}"`;
  }

  private label(value: string | null): string {
    return (
      value
        ?.toLowerCase()
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (letter) => letter.toUpperCase()) ?? ''
    );
  }
}
