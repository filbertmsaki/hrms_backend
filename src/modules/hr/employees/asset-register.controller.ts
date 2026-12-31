import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import type { Request as ExpressRequest } from 'express';
import {
  IsDateString,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { RequireCompanyWidePermissions } from '../../../common/authorization/company-action-policy';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { EmployeesService } from './employees.service';
import { CreateEmployeeAssetDto } from './dtos/create-employee-asset.dto';
import { EmployeeAssetStatusEnum } from './entities/employee-asset.entity';
import { AssetRegisterService } from './asset-register.service';
import {
  AssetInventoryService,
  CreateInventoryAsset,
} from './asset-inventory.service';
import { InventoryAssetStatus } from './entities/inventory-asset.entity';

class RegisterEmployeeAssetDto extends CreateEmployeeAssetDto {
  @IsInt()
  @Min(1)
  employee_id: number;
}

class CreateInventoryAssetDto implements CreateInventoryAsset {
  @IsString() @MinLength(1) @MaxLength(40) asset_type: string;
  @IsString() @MinLength(1) @MaxLength(180) name: string;
  @IsString() @MinLength(1) @MaxLength(120) tag: string;
  @IsInt() @Min(1) category_id: number;
  @IsOptional() @IsInt() @Min(1) batch_id?: number;
  @IsOptional() @IsDateString() purchase_date?: string;
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  purchase_cost?: number;
  @IsOptional() @IsDateString() warranty_expiry?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(50) condition?: string;
}

class CreateAssetCategoryDto {
  @IsString() @MinLength(1) @MaxLength(120) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}

class CreateAssetBatchDto {
  @IsString() @MinLength(1) @MaxLength(80) batch_number: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}

class IssueInventoryAssetDto {
  @IsInt() @Min(1) employee_id: number;
}

@ApiTags('Employee Assets')
@ApiBearerAuth('access-token')
@Controller('assets')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class AssetRegisterController {
  constructor(
    private readonly register: AssetRegisterService,
    private readonly inventory: AssetInventoryService,
    private readonly employees: EmployeesService,
  ) {}

  @Get('categories')
  @Permissions('employees:read')
  categories(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.inventory.listCategories(req.user.companyId!);
  }

  @Post('categories')
  @Permissions('employees:update')
  @RequireCompanyWidePermissions()
  createCategory(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateAssetCategoryDto,
  ) {
    return this.inventory.createCategory(
      req.user.companyId!,
      dto.name,
      dto.description,
    );
  }

  @Get('batches')
  @Permissions('employees:read')
  batches(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.inventory.listBatches(req.user.companyId!);
  }

  @Post('batches')
  @Permissions('employees:update')
  @RequireCompanyWidePermissions()
  createBatch(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateAssetBatchDto,
  ) {
    return this.inventory.createBatch(
      req.user.companyId!,
      dto.batch_number,
      dto.description,
    );
  }

  @Get('inventory')
  @Permissions('employees:read')
  listInventory(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('search') searchRaw?: string,
    @Query('status') statusRaw?: string,
  ) {
    const page = pageRaw === undefined ? 1 : Number(pageRaw);
    const limit = limitRaw === undefined ? 20 : Number(limitRaw);
    const search = searchRaw?.trim() ?? '';
    const status = statusRaw?.trim().toUpperCase();
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      search.length > 100 ||
      (status &&
        !Object.values(InventoryAssetStatus).includes(
          status as InventoryAssetStatus,
        ))
    ) {
      throw new BadRequestException('Invalid inventory filters');
    }
    return this.inventory.list(
      req.user.companyId!,
      page,
      limit,
      search,
      status as InventoryAssetStatus | undefined,
    );
  }

  @Post('inventory')
  @Permissions('employees:update')
  @RequireCompanyWidePermissions()
  createInventory(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateInventoryAssetDto,
  ) {
    return this.inventory.create(req.user.companyId!, dto);
  }

  @Post('inventory/:id/issue')
  @Permissions('employees:update')
  issueInventory(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: IssueInventoryAssetDto,
  ) {
    return this.inventory.issue(
      req.user.companyId!,
      id,
      dto.employee_id,
      req.user,
    );
  }

  @Get()
  @Permissions('employees:read')
  list(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('status') statusRaw?: string,
    @Query('employee_id') employeeIdRaw?: string,
    @Query('search') searchRaw?: string,
  ) {
    const page = pageRaw === undefined ? 1 : Number(pageRaw);
    const limit = limitRaw === undefined ? 20 : Number(limitRaw);
    const employeeId =
      employeeIdRaw === undefined ? undefined : Number(employeeIdRaw);
    const status = statusRaw?.trim().toUpperCase();
    const search = searchRaw?.trim();
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      (employeeId !== undefined &&
        (!Number.isSafeInteger(employeeId) || employeeId < 1)) ||
      (status &&
        !Object.values(EmployeeAssetStatusEnum).includes(
          status as EmployeeAssetStatusEnum,
        )) ||
      (search && search.length > 100)
    ) {
      throw new BadRequestException('Invalid asset register filters');
    }
    return this.register.list(req.user.companyId!, req.user, {
      page,
      limit,
      employeeId,
      status: status as EmployeeAssetStatusEnum | undefined,
      search,
    });
  }

  @Get(':id')
  @Permissions('employees:read')
  get(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.register.get(req.user.companyId!, req.user, id);
  }

  @Post()
  @Permissions('employees:update')
  issue(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: RegisterEmployeeAssetDto,
  ) {
    return this.employees.createEmployeeAsset(
      req.user.companyId!,
      dto.employee_id,
      dto,
      req.user,
    );
  }
}
