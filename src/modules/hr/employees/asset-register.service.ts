import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../shared/hr-access.service';
import {
  EmployeeAsset,
  EmployeeAssetStatusEnum,
} from './entities/employee-asset.entity';

export type AssetRegisterQuery = {
  page: number;
  limit: number;
  status?: EmployeeAssetStatusEnum;
  employeeId?: number;
  search?: string;
};

@Injectable()
export class AssetRegisterService {
  constructor(
    @InjectRepository(EmployeeAsset)
    private readonly assets: Repository<EmployeeAsset>,
    private readonly hrAccess: HrAccessService,
  ) {}

  async list(
    companyId: number,
    actor: AuthenticatedUser,
    query: AssetRegisterQuery,
  ) {
    const accessibleIds = await this.hrAccess.getAccessibleEmployeeIds(actor);
    if (
      accessibleIds !== null &&
      query.employeeId &&
      !accessibleIds.includes(query.employeeId)
    ) {
      return {
        rows: [],
        total: 0,
        page: query.page,
        limit: query.limit,
        statuses: {},
      };
    }
    if (accessibleIds?.length === 0) {
      return {
        rows: [],
        total: 0,
        page: query.page,
        limit: query.limit,
        statuses: {},
      };
    }

    const base = this.assets
      .createQueryBuilder('asset')
      .innerJoin(
        'asset.employee',
        'employee',
        'employee.company_id = :companyId',
        { companyId },
      )
      .where('asset.company_id = :companyId', { companyId });
    if (accessibleIds !== null)
      base.andWhere('asset.employee_id IN (:...accessibleIds)', {
        accessibleIds,
      });
    if (query.employeeId)
      base.andWhere('asset.employee_id = :employeeId', {
        employeeId: query.employeeId,
      });
    if (query.search) {
      base.andWhere(
        '(asset.asset_label ILIKE :search OR asset.asset_identifier ILIKE :search OR employee.employee_no ILIKE :search OR employee.first_name ILIKE :search OR employee.last_name ILIKE :search)',
        { search: `%${query.search}%` },
      );
    }
    const statusBase = base.clone();
    if (query.status)
      base.andWhere('asset.status = :status', { status: query.status });

    const [rows, total, statusRows] = await Promise.all([
      base
        .clone()
        .select('asset.id', 'id')
        .addSelect('asset.employee_id', 'employee_id')
        .addSelect('asset.asset_type', 'asset_type')
        .addSelect('asset.asset_label', 'asset_label')
        .addSelect('asset.asset_identifier', 'asset_identifier')
        .addSelect('asset.issued_at', 'issued_at')
        .addSelect('asset.condition_at_issue', 'condition_at_issue')
        .addSelect('asset.status', 'status')
        .addSelect('employee.employee_no', 'employee_no')
        .addSelect('employee.first_name', 'first_name')
        .addSelect('employee.last_name', 'last_name')
        .orderBy('asset.issued_at', 'DESC')
        .addOrderBy('asset.id', 'DESC')
        .offset((query.page - 1) * query.limit)
        .limit(query.limit)
        .getRawMany(),
      base.clone().getCount(),
      statusBase
        .select('asset.status', 'status')
        .addSelect('COUNT(*)', 'count')
        .groupBy('asset.status')
        .getRawMany<{ status: string; count: string }>(),
    ]);
    return {
      rows,
      total,
      page: query.page,
      limit: query.limit,
      statuses: Object.fromEntries(
        statusRows.map((row) => [row.status, Number(row.count)]),
      ),
    };
  }

  async get(companyId: number, actor: AuthenticatedUser, id: number) {
    const asset = await this.assets.findOne({
      where: { id, company_id: companyId },
    });
    if (!asset) throw new NotFoundException('Asset not found');
    const accessibleIds = await this.hrAccess.getAccessibleEmployeeIds(actor);
    if (accessibleIds !== null && !accessibleIds.includes(asset.employee_id)) {
      throw new NotFoundException('Asset not found');
    }
    return asset;
  }
}
