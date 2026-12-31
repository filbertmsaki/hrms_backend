import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import type { Request as ExpressRequest } from 'express';
import { CurrentAuditContext } from '../../common/decorators/audit-request-context.decorator';
import {
  Permissions,
  PermissionsAny,
} from '../../common/decorators/permissions.decorator';
import { PlatformGuard } from '../../common/guards/platform.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { AddCompanyUserDto } from './dtos/add-company-user.dto';
import { AssignCompanyUserPermissionDto } from './dtos/assign-company-user-permission.dto';
import {
  AssignCompanyUserRoleDto,
  EditCompanyUserRolesDto,
} from './dtos/assign-company-user-role.dto';
import { CreateCompanyDto } from './dtos/create-company.dto';
import { CompanySignInBrandingDto } from './dtos/company-sign-in-branding.dto';
import { UpdateCompanyModulesDto } from './dtos/update-company-modules.dto';
import { UpdateCompanyDto } from './dtos/update-company.dto';
import { CompaniesService } from './companies.service';
import { RequireCompanyWidePermissions } from '../../common/authorization/company-action-policy';
import {
  ApiActionOperation,
  ApiCreateOperation,
  ApiDeleteOperation,
  ApiGetOneOperation,
  ApiListOperation,
  ApiOperationSummary,
  ApiAuthRequired,
  ApiSuccessResponse,
  ApiUpdateOperation,
} from '../../docs/swagger-decorators';

@ApiTags('Companies')
@ApiBearerAuth('access-token')
@Controller('companies')
@UseGuards(AuthGuard('jwt'))
export class CompaniesController {
  constructor(private readonly companiesService: CompaniesService) {}

  @Get()
  @UseGuards(PlatformGuard, PermissionsGuard)
  @Permissions('companies:read')
  @ApiListOperation('Company', 'List all companies in platform scope')
  async listCompanies() {
    return this.companiesService.findAllCompanies();
  }

  @Get('my')
  @UseGuards(TenantGuard)
  @ApiOperationSummary('Get my active company', 'Returns the current company.')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Current company retrieved')
  async getMyCompany(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.companiesService.findCurrentCompany(
      req.user.id,
      req.user.companyId!,
    );
  }

  // ─── Current company endpoints (must be before /:id) ─────────────────────

  @Get('current/onboarding-status')
  @UseGuards(TenantGuard, PermissionsGuard)
  @Permissions('companies:read')
  @ApiGetOneOperation(
    'Company Onboarding Status',
    'Check whether company setup is complete',
  )
  async getCurrentCompanyOnboardingStatus(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
  ) {
    return this.companiesService.getCurrentCompanyOnboardingStatus(
      req.user.companyId!,
    );
  }

  @Get('current/users')
  @RequireCompanyWidePermissions()
  @UseGuards(TenantGuard, PermissionsGuard)
  @Permissions('company_users:read')
  @ApiListOperation('Company Users', 'List active users in the current company')
  async listCurrentCompanyUsers(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: PaginationDto,
  ) {
    return this.companiesService.findCompanyUsersPaginated(
      req.user.companyId!,
      query,
    );
  }

  @Post('current/users')
  @RequireCompanyWidePermissions()
  @UseGuards(TenantGuard, PermissionsGuard)
  @Permissions('company_users:create')
  @ApiCreateOperation(
    'Company User',
    'Add an existing user to the current company',
  )
  async addUserToCurrentCompany(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
    @Body() dto: AddCompanyUserDto,
  ) {
    return this.companiesService.addExistingUserToCurrentCompany(
      req.user.companyId!,
      dto,
      req.user,
      context,
    );
  }

  @Delete('current/users/:userId')
  @RequireCompanyWidePermissions()
  @UseGuards(TenantGuard, PermissionsGuard)
  @Permissions('company_users:delete')
  @ApiDeleteOperation('Company User', 'Remove a user from the current company')
  async removeUserFromCurrentCompany(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
    @Param('userId', ParseIntPipe) userId: number,
  ) {
    return this.companiesService.removeUserFromCompany(
      req.user.companyId!,
      userId,
      req.user,
      context,
    );
  }

  @Post('current/users/:userId/roles')
  @UseGuards(TenantGuard, PermissionsGuard)
  @Permissions('company_users:update')
  @ApiActionOperation(
    'Assign Role to Company User',
    'Assign a role to an existing company user',
  )
  async assignRoleToCurrentCompanyUser(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
    @Param('userId', ParseIntPipe) userId: number,
    @Body() dto: AssignCompanyUserRoleDto,
  ) {
    const { role_id: roleId, ...scope } = dto;
    return this.companiesService.assignRole(
      req.user.companyId!,
      userId,
      roleId,
      req.user,
      context,
      scope,
    );
  }

  @Get('current/users/:userId/roles')
  @RequireCompanyWidePermissions()
  @UseGuards(TenantGuard, PermissionsGuard)
  @Permissions('company_users:read')
  listRoleAssignments(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('userId', ParseIntPipe) userId: number,
  ) {
    return this.companiesService.listRoleAssignments(
      req.user.companyId!,
      userId,
    );
  }

  @Post('current/roles/preview')
  @UseGuards(TenantGuard, PermissionsGuard)
  @PermissionsAny('users:create', 'company_users:create')
  previewNewRoleAssignments(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: EditCompanyUserRolesDto,
  ) {
    return this.companiesService.previewNewRoleAssignments(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  @Patch('current/users/:userId/roles')
  @UseGuards(TenantGuard, PermissionsGuard)
  @Permissions('company_users:update')
  editRoleAssignments(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
    @Param('userId', ParseIntPipe) userId: number,
    @Body() dto: EditCompanyUserRolesDto,
  ) {
    return this.companiesService.editRoleAssignments(
      req.user.companyId!,
      userId,
      dto,
      req.user,
      context,
    );
  }

  @Delete('current/users/:userId/roles/:roleId')
  @UseGuards(TenantGuard, PermissionsGuard)
  @Permissions('company_users:update')
  @ApiDeleteOperation('Company User Role', 'Revoke a role from a company user')
  async revokeRoleFromCurrentCompanyUser(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
    @Param('userId', ParseIntPipe) userId: number,
    @Param('roleId', ParseIntPipe) roleId: number,
  ) {
    return this.companiesService.revokeRole(
      req.user.companyId!,
      userId,
      roleId,
      req.user,
      context,
    );
  }

  @Post('current/users/:userId/permissions')
  @UseGuards(TenantGuard, PermissionsGuard)
  @Permissions('company_users:update')
  @ApiActionOperation(
    'Assign Permission to Company User',
    'Assign a direct permission to an existing company user',
  )
  async assignPermissionToCurrentCompanyUser(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
    @Param('userId', ParseIntPipe) userId: number,
    @Body() dto: AssignCompanyUserPermissionDto,
  ) {
    return this.companiesService.assignPermission(
      req.user.companyId!,
      userId,
      dto,
      req.user,
      context,
    );
  }

  @Delete('current/users/:userId/permissions/:permissionId')
  @UseGuards(TenantGuard, PermissionsGuard)
  @Permissions('company_users:update')
  @ApiDeleteOperation(
    'Company User Permission',
    'Revoke a direct permission from a company user',
  )
  async revokePermissionFromCurrentCompanyUser(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
    @Param('userId', ParseIntPipe) userId: number,
    @Param('permissionId', ParseIntPipe) permissionId: number,
  ) {
    return this.companiesService.revokePermission(
      req.user.companyId!,
      userId,
      permissionId,
      req.user,
      context,
    );
  }

  // ─── Platform owner routes (/:id must come after /current and /my) ────────

  @Get(':id/sign-in-branding')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(PlatformGuard, PermissionsGuard)
  @Permissions('companies:read')
  getSignInBranding(@Param('id', ParseIntPipe) id: number) {
    return this.companiesService.getSignInBranding(id);
  }

  @Patch(':id/sign-in-branding')
  @UseGuards(PlatformGuard, PermissionsGuard)
  @Permissions('companies:update')
  updateSignInBranding(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CompanySignInBrandingDto,
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.companiesService.updateSignInBranding(
      id,
      dto,
      req.user,
      context,
    );
  }

  @Get(':id/modules')
  @UseGuards(PlatformGuard, PermissionsGuard)
  @Permissions('companies:read')
  @ApiGetOneOperation('Company Modules', 'Get company module entitlements')
  async findCompanyModules(@Param('id', ParseIntPipe) id: number) {
    return this.companiesService.findCompanyModules(id);
  }

  @Get(':id')
  @UseGuards(PlatformGuard, PermissionsGuard)
  @Permissions('companies:read')
  @ApiGetOneOperation('Company', 'Get a company by ID in platform scope')
  async findOneCompany(@Param('id', ParseIntPipe) id: number) {
    return this.companiesService.findOneCompany(id);
  }

  @Patch(':id')
  @UseGuards(PlatformGuard, PermissionsGuard)
  @Permissions('companies:update')
  @ApiUpdateOperation('Company', 'Update a company in platform scope')
  async updateCompany(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCompanyDto,
  ) {
    return this.companiesService.updateCompany(id, dto);
  }

  @Delete(':id')
  @UseGuards(PlatformGuard, PermissionsGuard)
  @Permissions('companies:delete')
  @ApiDeleteOperation(
    'Company',
    'Remove company access and retain its historical records',
  )
  deleteCompany(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.companiesService.deleteCompany(id, req.user, context);
  }

  @Patch(':id/modules')
  @UseGuards(PlatformGuard, PermissionsGuard)
  @Permissions('companies:update')
  @ApiUpdateOperation(
    'Company Modules',
    'Update company role and permission entitlements in platform scope',
  )
  async updateCompanyModules(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCompanyModulesDto,
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.companiesService.updateCompanyModules(
      id,
      dto,
      req.user,
      context,
    );
  }

  @Post(':id/activate')
  @UseGuards(PlatformGuard, PermissionsGuard)
  @Permissions('companies:update')
  @ApiActionOperation(
    'Activate Company',
    'Activate a suspended company in platform scope',
  )
  async activateCompany(@Param('id', ParseIntPipe) id: number) {
    return this.companiesService.activateCompany(id);
  }

  @Post(':id/suspend')
  @UseGuards(PlatformGuard, PermissionsGuard)
  @Permissions('companies:update')
  @ApiActionOperation(
    'Suspend Company',
    'Suspend an active company in platform scope',
  )
  async suspendCompany(@Param('id', ParseIntPipe) id: number) {
    return this.companiesService.suspendCompany(id);
  }

  @Post()
  @UseGuards(PlatformGuard, PermissionsGuard)
  @Permissions('companies:create')
  @ApiCreateOperation(
    'Company',
    'Create a company and its first administrator in platform scope',
  )
  async createCompany(@Body() createCompanyDto: CreateCompanyDto) {
    return this.companiesService.createCompanyWithAdministrator(
      createCompanyDto,
    );
  }
}
