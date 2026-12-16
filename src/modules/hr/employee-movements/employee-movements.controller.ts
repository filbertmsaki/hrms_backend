import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Put,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request as ExpressRequest } from 'express';
import { IsBoolean, IsOptional } from 'class-validator';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import {
  Permissions,
  PermissionsAny,
} from '../../../common/decorators/permissions.decorator';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { EmployeeMovementsService } from './employee-movements.service';
import {
  SALARY_APPROVAL_OVERRIDE_PERMISSION,
  SALARY_PRIMARY_OVERRIDE_PERMISSION,
} from './employee-movement-permissions';
import { CreateEmployeeMovementDto } from './dtos/create-employee-movement.dto';
import { UpdateEmployeeMovementDto } from './dtos/update-employee-movement.dto';
import {
  CreateMovementReturnDto,
  MovementCaseDecisionDto,
} from './dtos/movement-case-terms.dto';
import { MovementPolicyDto } from './dtos/movement-policy.dto';
import { EmployeeMovementQueryDto } from './dtos/employee-movement-query.dto';
import {
  ApproveEmployeeMovementDto,
  RejectEmployeeMovementDto,
  ReturnEmployeeMovementDto,
} from './dtos/approve-employee-movement.dto';
import { EmployeeMovementLetterTypeEnum } from './enums/employee-movement-letter-type.enum';
import { UploadDocumentDto } from '../documents/dtos/upload-document.dto';
import { PayrollSetupStatusQueryDto } from '../payroll/dto/payroll-setup.dto';

type AuthedRequest = ExpressRequest & { user: AuthenticatedUser };

class PrepareSalaryProgressionDto extends PayrollSetupStatusQueryDto {
  @IsOptional()
  @IsBoolean()
  retry?: boolean;
}

@ApiTags('Employee Movements')
@ApiBearerAuth('access-token')
@Controller('employee-movements')
@UseGuards(AuthGuard('jwt'), TenantGuard)
export class EmployeeMovementsController {
  constructor(private readonly service: EmployeeMovementsService) {}

  @Get('salary-progressions')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:create')
  listSalaryProgressions(
    @Req() req: AuthedRequest,
    @Query() query: PayrollSetupStatusQueryDto,
  ) {
    return this.service.salaryProgressions(req.user, query.target_date);
  }

  @Post('salary-progressions/:employeeId')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:create')
  prepareSalaryProgression(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: PrepareSalaryProgressionDto,
  ) {
    return this.service.prepareSalaryProgression(
      req.user,
      employeeId,
      dto.target_date,
      dto.retry,
    );
  }

  @Post()
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:create')
  async create(
    @Req() req: AuthedRequest,
    @Body() dto: CreateEmployeeMovementDto,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.create(req.user, dto),
    );
  }

  @Get()
  @UseGuards(PermissionsGuard)
  @PermissionsAny(
    'employee_movements:read',
    'manager_team:read',
    'manager_self_service:read',
    'manager:read',
  )
  findAll(@Req() req: AuthedRequest, @Query() query: EmployeeMovementQueryDto) {
    return this.service.findAll(req.user, query);
  }

  @Get('team')
  @UseGuards(PermissionsGuard)
  @PermissionsAny(
    'manager_team:read',
    'manager_self_service:read',
    'manager:read',
  )
  team(@Req() req: AuthedRequest, @Query() query: EmployeeMovementQueryDto) {
    return this.service.findAll(req.user, query, true);
  }

  @Get('settings')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:manage-settings')
  settings(@Req() req: AuthedRequest) {
    return this.service.getPolicy(req.user);
  }

  @Put('settings')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:manage-settings')
  saveSettings(@Req() req: AuthedRequest, @Body() dto: MovementPolicyDto) {
    return this.service.savePolicy(req.user, dto);
  }

  @Delete('settings')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:manage-settings')
  resetSettings(@Req() req: AuthedRequest) {
    return this.service.resetPolicy(req.user);
  }

  @Get(':id')
  @UseGuards(PermissionsGuard)
  @PermissionsAny(
    'employee_movements:read',
    'manager_team:read',
    'manager_self_service:read',
    'manager:read',
  )
  async findOne(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.findOne(req.user, id),
    );
  }

  @Patch(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:create')
  async update(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateEmployeeMovementDto,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.update(req.user, id, dto),
    );
  }

  @Get(':id/salary-documents')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('employee_salary:read', 'payroll:profiles-read')
  salaryDocuments(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.salaryAttachments(req.user, id);
  }

  @Post(':id/salary-documents')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:create')
  uploadSalaryDocument(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UploadDocumentDto,
  ) {
    return this.service.uploadSalaryAttachment(req.user, id, dto);
  }

  @Get(':id/salary-documents/:documentId')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('employee_salary:read', 'payroll:profiles-read')
  async downloadSalaryDocument(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('documentId', ParseIntPipe) documentId: number,
  ) {
    const result = await this.service.downloadSalaryAttachment(
      req.user,
      id,
      documentId,
    );
    return new StreamableFile(result.file, {
      type: result.mimeType ?? 'application/octet-stream',
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
    });
  }

  @Delete(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:cancel')
  remove(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.service.remove(req.user, id);
  }

  @Post(':id/submit')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:submit')
  async submit(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.submit(req.user, id),
    );
  }

  @Post(':id/cancel')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:cancel')
  async cancel(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.cancel(req.user, id),
    );
  }

  @Post(':id/reject')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:approve')
  async reject(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectEmployeeMovementDto,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.reject(req.user, id, dto.comments),
    );
  }

  @Post(':id/return')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:approve')
  async returnForCorrection(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReturnEmployeeMovementDto,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.returnForCorrection(req.user, id, dto.comments),
    );
  }

  @Post(':id/approve')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:approve')
  async approve(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApproveEmployeeMovementDto,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.approve(req.user, id, dto),
    );
  }

  @Post(':id/approve-salary-primary-override')
  @UseGuards(PermissionsGuard)
  @Permissions(SALARY_PRIMARY_OVERRIDE_PERMISSION)
  async approveSalaryPrimaryOverride(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApproveEmployeeMovementDto,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.approve(req.user, id, dto, 'HR_OVERRIDE'),
    );
  }

  @Post(':id/approve-salary-override')
  @UseGuards(PermissionsGuard)
  @Permissions(SALARY_APPROVAL_OVERRIDE_PERMISSION)
  async approveSalaryOverride(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApproveEmployeeMovementDto,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.approve(req.user, id, dto, 'HR_FINAL_OVERRIDE'),
    );
  }

  @Post(':id/case-decisions')
  @UseGuards(PermissionsGuard)
  @PermissionsAny(
    'employee_movements:legal-review',
    'employee_movements:appeal-review',
  )
  async recordCaseDecision(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MovementCaseDecisionDto,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.recordCaseDecision(req.user, id, dto),
    );
  }

  @Post(':id/restorations')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:create')
  async createRestoration(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateMovementReturnDto,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.createRestoration(req.user, id, dto),
    );
  }

  @Post(':id/apply')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:apply')
  async apply(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.visibleMovement(
      req.user,
      await this.service.apply(req.user, id),
    );
  }

  @Post(':id/generate-letter')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:generate-letter')
  generateLetter(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body('letter_type') letterType: EmployeeMovementLetterTypeEnum,
  ) {
    return this.service.generateLetter(req.user, id, letterType);
  }

  @Get(':id/operations')
  @UseGuards(PermissionsGuard)
  @PermissionsAny(
    'employee_movements:read',
    'manager_team:read',
    'manager_self_service:read',
    'manager:read',
  )
  findOperations(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.findOperations(req.user, id);
  }

  @Post(':id/operations/:operationId/retry')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_movements:retry')
  retryOperation(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('operationId', ParseIntPipe) operationId: number,
  ) {
    return this.service.retryOperation(req.user, id, operationId);
  }
}
