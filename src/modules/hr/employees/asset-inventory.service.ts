import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../shared/hr-access.service';
import { Employee } from './entities/employee.entity';
import { AssetCategory } from './entities/asset-category.entity';
import { AssetBatch } from './entities/asset-batch.entity';
import {
  EmployeeAsset,
  EmployeeAssetStatusEnum,
} from './entities/employee-asset.entity';
import {
  InventoryAsset,
  InventoryAssetStatus,
} from './entities/inventory-asset.entity';

export type CreateInventoryAsset = {
  asset_type: string;
  name: string;
  tag: string;
  category_id: number;
  batch_id?: number;
  purchase_date?: string;
  purchase_cost?: number;
  warranty_expiry?: string;
  description?: string;
  condition?: string;
};

@Injectable()
export class AssetInventoryService {
  constructor(
    @InjectRepository(InventoryAsset)
    private readonly inventory: Repository<InventoryAsset>,
    @InjectRepository(AssetCategory)
    private readonly categories: Repository<AssetCategory>,
    @InjectRepository(AssetBatch)
    private readonly batches: Repository<AssetBatch>,
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    @InjectDataSource() private readonly db: DataSource,
    private readonly access: HrAccessService,
  ) {}

  listCategories(companyId: number) {
    return this.categories.find({
      where: { company_id: companyId },
      order: { name: 'ASC' },
    });
  }

  async createCategory(
    companyId: number,
    nameRaw: string,
    descriptionRaw?: string,
  ) {
    const name = nameRaw.trim();
    if (!name) throw new BadRequestException('Category name is required');
    try {
      return await this.categories.save(
        this.categories.create({
          company_id: companyId,
          name,
          description: descriptionRaw?.trim() || null,
        }),
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException(
          'This category already exists in the company',
        );
      throw error;
    }
  }

  listBatches(companyId: number) {
    return this.batches.find({
      where: { company_id: companyId },
      order: { id: 'DESC' },
    });
  }

  async createBatch(
    companyId: number,
    numberRaw: string,
    descriptionRaw?: string,
  ) {
    const batch_number = numberRaw.trim();
    if (!batch_number)
      throw new BadRequestException('Batch number is required');
    try {
      return await this.batches.save(
        this.batches.create({
          company_id: companyId,
          batch_number,
          description: descriptionRaw?.trim() || null,
        }),
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException(
          'This batch number already exists in the company',
        );
      throw error;
    }
  }

  async list(
    companyId: number,
    page: number,
    limit: number,
    search: string,
    status?: InventoryAssetStatus,
  ) {
    const query = this.inventory
      .createQueryBuilder('asset')
      .where('asset.company_id = :companyId', { companyId });
    if (search)
      query.andWhere(
        '(asset.name ILIKE :search OR asset.tag ILIKE :search OR asset.asset_type ILIKE :search)',
        { search: `%${search}%` },
      );
    if (status) query.andWhere('asset.status = :status', { status });
    const [rows, total] = await query
      .orderBy('asset.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return { rows, total, page, limit };
  }

  async create(companyId: number, input: CreateInventoryAsset) {
    const asset_type = input.asset_type.trim();
    const name = input.name.trim();
    const tag = input.tag.trim();
    if (!asset_type || !name || !tag)
      throw new BadRequestException('Type, name, and asset tag are required');
    const category = await this.categories.findOne({
      where: { id: input.category_id, company_id: companyId },
    });
    if (!category)
      throw new BadRequestException('Select a category in this company');
    if (input.batch_id) {
      const batch = await this.batches.findOne({
        where: { id: input.batch_id, company_id: companyId },
      });
      if (!batch)
        throw new BadRequestException('Select a batch in this company');
    }
    try {
      return await this.db.transaction(async (manager) => {
        await manager.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
          companyId,
          tag,
        ]);
        const issued = await manager.getRepository(EmployeeAsset).findOne({
          where: {
            company_id: companyId,
            asset_identifier: tag,
            status: EmployeeAssetStatusEnum.ACTIVE,
          },
        });
        if (issued)
          throw new ConflictException('An issued asset already uses this tag');
        const inventory = manager.getRepository(InventoryAsset);
        return inventory.save(
          inventory.create({
            company_id: companyId,
            asset_type,
            name,
            tag,
            category_id: category.id,
            batch_id: input.batch_id ?? null,
            purchase_date: input.purchase_date ?? null,
            purchase_cost:
              input.purchase_cost === undefined
                ? null
                : input.purchase_cost.toFixed(2),
            warranty_expiry: input.warranty_expiry ?? null,
            description: input.description?.trim() || null,
            condition: input.condition?.trim() || null,
            status: InventoryAssetStatus.AVAILABLE,
          }),
        );
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException(
          'This asset tag is already registered in the company',
        );
      throw error;
    }
  }

  async issue(
    companyId: number,
    id: number,
    employeeId: number,
    actor: AuthenticatedUser,
  ) {
    if (actor.employeeId === employeeId)
      throw new ForbiddenException(
        'Employees cannot issue assets to themselves',
      );
    const employee = await this.employees.findOne({
      where: { id: employeeId, company_id: companyId },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    await this.access.assertCanAccessEmployee(actor, employee);
    return this.db.transaction(async (manager) => {
      const inventory = await manager.getRepository(InventoryAsset).findOne({
        where: { id, company_id: companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!inventory) throw new NotFoundException('Asset not found');
      if (inventory.status !== InventoryAssetStatus.AVAILABLE)
        throw new ConflictException('This asset is not available for issue');
      await manager.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
        companyId,
        inventory.tag,
      ]);
      const issues = manager.getRepository(EmployeeAsset);
      const duplicate = await issues.findOne({
        where: {
          company_id: companyId,
          asset_identifier: inventory.tag,
          status: EmployeeAssetStatusEnum.ACTIVE,
        },
      });
      if (duplicate)
        throw new ConflictException('An issued asset already uses this tag');
      const issue = await issues.save(
        issues.create({
          company_id: companyId,
          employee_id: employeeId,
          inventory_asset_id: inventory.id,
          asset_type: inventory.asset_type,
          asset_label: inventory.name,
          asset_identifier: inventory.tag,
          issued_at: new Date().toISOString().slice(0, 10),
          condition_at_issue: inventory.condition,
          issued_by_company_user_id: actor.companyMembershipId ?? null,
          status: EmployeeAssetStatusEnum.ACTIVE,
          metadata: null,
        }),
      );
      inventory.status = InventoryAssetStatus.ISSUED;
      await manager.getRepository(InventoryAsset).save(inventory);
      return issue;
    });
  }
}
