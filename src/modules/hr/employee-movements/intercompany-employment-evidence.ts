import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { Company } from '../../companies/entities/company.entity';
import { Branch } from '../branches/entities/branch.entity';
import { sha256Json } from '../contracts/contract-live-values';
import {
  readBranding,
  readLegal,
} from '../contracts/contract-settings.service';
import { readSnapshot } from '../contracts/contract-templates.service';
import { ContractSignatory } from '../contracts/entities/contract-signatory.entity';
import {
  EmploymentContract,
  EmploymentContractStatus,
} from '../contracts/entities/employment-contract.entity';
import { Department } from '../departments/entities/department.entity';
import { Document } from '../documents/entities/document.entity';
import { DocumentEntityTypeEnum } from '../documents/enums/document-entity-type.enum';
import { Employee } from '../employees/entities/employee.entity';
import { Position } from '../positions/entities/position.entity';

export async function verifyEvidenceDocument(
  manager: EntityManager,
  id: number,
  company: number,
  employee: number | null,
) {
  const [document] = await manager.query<{ id: number }[]>(
    `SELECT d.id FROM documents d WHERE d.id = $1 AND d.company_id = $2 AND (
      (d.entity_type = 'EMPLOYEE' AND d.entity_id = $3) OR
      (d.entity_type = 'EMPLOYEE_MOVEMENT' AND EXISTS (
        SELECT 1 FROM employee_movements m WHERE (m.company_id,m.id,m.employee_id) = (d.company_id,d.entity_id,$3)))
    )`,
    [id, company, employee],
  );
  if (!document)
    throw new ConflictException(
      'Select a supporting document or movement letter belonging to your company’s employee profile.',
    );
}

export function captureIssuer(company: Company, reference: string) {
  const legal = readLegal(company.metadata);
  if (
    !legal.legal_name ||
    legal.registration_number?.toUpperCase() !== reference
  )
    throw new ConflictException(
      'The employer reference must match the active company’s legal registration number.',
    );
  const branding = readBranding(company.metadata);
  return {
    company_name: company.name,
    legal,
    tagline: branding.tagline,
    logo_sha256: branding.logo_data_url
      ? createHash('sha256').update(branding.logo_data_url).digest('hex')
      : null,
  };
}

export async function capturePlacement(
  manager: EntityManager,
  employee: Employee,
) {
  const ownership = { company_id: employee.company_id, status: 'active' };
  const branch = employee.primary_branch_id
    ? await manager.findOneBy(Branch, {
        ...ownership,
        id: employee.primary_branch_id,
      })
    : null;
  const department = employee.primary_department_id
    ? await manager.findOneBy(Department, {
        ...ownership,
        id: employee.primary_department_id,
      })
    : null;
  const position = employee.primary_position_id
    ? await manager.findOneBy(Position, {
        ...ownership,
        id: employee.primary_position_id,
        is_active: true,
      })
    : null;
  if (
    (employee.primary_branch_id && !branch) ||
    (employee.primary_department_id && !department) ||
    (employee.primary_position_id && !position) ||
    (position?.branch_id && position.branch_id !== branch?.id) ||
    (position?.department_id && position.department_id !== department?.id)
  ) {
    throw new ConflictException(
      'Verify the receiving employee’s active company placement.',
    );
  }
  return {
    employee_no: employee.employee_no,
    hire_date: employee.hire_date,
    branch: branch && { id: branch.id, name: branch.name },
    department: department && { id: department.id, name: department.name },
    position: position && { id: position.id, name: position.name },
  };
}

export async function captureContract(
  manager: EntityManager,
  employee: Employee,
  id: number,
  effectiveDate: string,
  registration: string,
  requireNewEmployment: boolean,
) {
  const contract = await manager.getRepository(EmploymentContract).findOne({
    where: { id, companyId: employee.company_id, employeeId: employee.id },
    lock: { mode: 'pessimistic_read' },
  });
  const snapshot = readSnapshot(contract?.particulars);
  if (
    !contract ||
    contract.status !== EmploymentContractStatus.SIGNED ||
    contract.startDate > effectiveDate ||
    (requireNewEmployment && contract.startDate !== effectiveDate) ||
    (contract.endDate && contract.endDate < effectiveDate) ||
    (contract.endedAt && contract.endedAt <= effectiveDate) ||
    !contract.finalDocumentId ||
    !contract.finalSha256 ||
    !contract.assignedSignatoryId ||
    !snapshot?.signatory_name ||
    snapshot.legal?.registration_number?.toUpperCase() !== registration ||
    typeof contract.particulars.snapshot_sha256 !== 'string' ||
    contract.particulars.snapshot_sha256 !== sha256Json(snapshot)
  ) {
    throw new ConflictException(
      'Select a signed receiving contract for the employee and effective date, with a verified issuer and final document.',
    );
  }
  const document = await manager.findOneBy(Document, {
    id: contract.finalDocumentId,
    company_id: employee.company_id,
    entity_type: DocumentEntityTypeEnum.CONTRACT,
    entity_id: contract.id,
    document_type: 'CONTRACT_FINAL',
  });
  if (
    document?.metadata?.sha256 !== contract.finalSha256 ||
    !(await manager.existsBy(ContractSignatory, {
      id: contract.assignedSignatoryId,
      companyId: employee.company_id,
    }))
  ) {
    throw new ConflictException(
      'The receiving contract’s final document or signatory does not belong to this contract and company.',
    );
  }
  return {
    id: contract.id,
    version: contract.version,
    reference_no: contract.referenceNo,
    start_date: contract.startDate,
    signatory_id: contract.assignedSignatoryId,
    document_id: contract.finalDocumentId,
    document_sha256: contract.finalSha256,
    snapshot_sha256: contract.particulars.snapshot_sha256,
  };
}
