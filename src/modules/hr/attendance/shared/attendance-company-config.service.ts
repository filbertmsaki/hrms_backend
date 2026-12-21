import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AttendancePolicy } from '../policies/entities/attendance-policy.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { WorkforceConfigurationVersionsService } from '../processing/workforce-configuration-versions.service';

@Injectable()
export class AttendanceCompanyConfigService {
  constructor(
    @InjectRepository(AttendancePolicy)
    private readonly attendancePolicyRepository: Repository<AttendancePolicy>,
    @InjectRepository(Employee)
    private readonly employeeRepository?: Repository<Employee>,
    @Optional()
    private readonly versions?: WorkforceConfigurationVersionsService,
  ) {}

  async findActivePolicy(companyId: number): Promise<AttendancePolicy | null> {
    return this.attendancePolicyRepository.findOne({
      where: { company_id: companyId, is_active: true },
      order: { id: 'ASC' },
    });
  }

  async resolvePolicyForCompany(
    companyId: number,
    policyId?: number | null,
  ): Promise<AttendancePolicy | null> {
    if (!policyId) {
      return this.findActivePolicy(companyId);
    }

    const policy = await this.attendancePolicyRepository.findOne({
      where: {
        id: policyId,
        company_id: companyId,
      },
    });

    if (!policy) {
      throw new BadRequestException(
        'Configured attendance policy does not belong to the active company.',
      );
    }

    return policy;
  }

  async resolveRuntimeDefaults(
    companyId: number,
    employeeId?: number,
  ): Promise<AttendancePolicy | null> {
    if (employeeId) {
      const employee = await this.employeeRepository?.findOne({
        where: { id: employeeId, company_id: companyId },
      });
      const policyId = Number(employee?.metadata?.attendance_policy_id);
      if (Number.isInteger(policyId) && policyId > 0) {
        // An explicitly assigned policy applies even when it is not the
        // company default (is_active only marks the default).
        const assigned = await this.attendancePolicyRepository.findOne({
          where: { id: policyId, company_id: companyId },
        });
        if (assigned) return assigned;
      }
    }
    return this.findActivePolicy(companyId);
  }

  async resolveForWorkDate(
    companyId: number,
    employeeId: number | undefined,
    workDate: string,
    assignedPolicyId?: number,
  ): Promise<{ policy: AttendancePolicy | null; versionId?: string }> {
    const employee =
      !assignedPolicyId && employeeId
        ? await this.employeeRepository?.findOne({
            where: { id: employeeId, company_id: companyId },
          })
        : null;
    const metadataPolicy = Number(employee?.metadata?.attendance_policy_id);
    const policyId =
      assignedPolicyId ??
      (Number.isInteger(metadataPolicy) && metadataPolicy > 0
        ? metadataPolicy
        : undefined);
    const version = policyId
      ? await this.versions?.find(companyId, 'POLICY', policyId, workDate)
      : undefined;
    const selected = version?.configuration
      ? version
      : policyId && assignedPolicyId
        ? undefined
        : await this.versions?.findCompanyDefault(
            companyId,
            'POLICY',
            workDate,
          );
    return selected?.configuration && this.versions
      ? {
          policy: this.versions.hydrate(
            this.attendancePolicyRepository,
            selected.configuration.master,
          ),
          versionId: selected.id,
        }
      : { policy: null };
  }
}
