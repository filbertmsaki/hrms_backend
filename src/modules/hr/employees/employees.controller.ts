import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import type { Request as ExpressRequest, Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentAuditContext } from '../../../common/decorators/audit-request-context.decorator';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import type { AuditRequestContext } from '../../../common/interfaces/audit-request-context.interface';
import { AddEmployeeDocumentDto } from './dtos/add-employee-document.dto';
import {
  ReplaceMyEmployeeDocumentDto,
  UpdateMyEmployeeDocumentDto,
} from './dtos/update-my-employee-document.dto';
import { CreateEmployeeAssetDto } from './dtos/create-employee-asset.dto';
import { ChangeEmployeeAssignmentDto } from './dtos/change-employee-assignment.dto';
import { payrollBusinessDate } from '../payroll/services/payroll-setup.helpers';
import { CreateEmployeeAddressDto } from './dtos/create-employee-address.dto';
import { CreateEmployeeAcademicQualificationDto } from './dtos/create-employee-academic-qualification.dto';
import { CreateEmployeeBankAccountDto } from './dtos/create-employee-bank-account.dto';
import { CreateCompanyBankDto } from './dtos/create-company-bank.dto';
import { UpdateCompanyBankDto } from './dtos/update-company-bank.dto';
import { CreateEmployeeContactDto } from './dtos/create-employee-contact.dto';
import { CreateEmployeeDto } from './dtos/create-employee.dto';
import { CreateEmployeeExperienceDto } from './dtos/create-employee-experience.dto';
import { CreateEmployeeIdentificationDto } from './dtos/create-employee-identification.dto';
import { CreateEmployeeProfessionalQualificationDto } from './dtos/create-employee-professional-qualification.dto';
import { CreateEmployeeRelativeDto } from './dtos/create-employee-relative.dto';
import { EmployeeListResponseDto } from './dtos/employee-list-response.dto';
import { EmployeeQueryDto } from './dtos/employee-query.dto';
import { UpdateEmployeeAddressDto } from './dtos/update-employee-address.dto';
import { UpdateEmployeeAcademicQualificationDto } from './dtos/update-employee-academic-qualification.dto';
import { UpdateEmployeeBankAccountDto } from './dtos/update-employee-bank-account.dto';
import { UpdateEmployeeContactDto } from './dtos/update-employee-contact.dto';
import {
  UpdateEmployeeDto,
  UpdateMyEmployeeDto,
} from './dtos/update-employee.dto';
import { UpdateEmployeeExperienceDto } from './dtos/update-employee-experience.dto';
import {
  UpdateEmployeeIdentificationDto,
  VerifyEmployeeTaxIdentificationDto,
} from './dtos/update-employee-identification.dto';
import { UpdateEmployeeProfessionalQualificationDto } from './dtos/update-employee-professional-qualification.dto';
import { UpdateEmployeeRelativeDto } from './dtos/update-employee-relative.dto';
import { EmployeeImportConfirmDto } from './import/dto/employee-import-confirm.dto';
import { EmployeeImportHistoryQueryDto } from './import/dto/employee-import-history-query.dto';
import { EmployeeImportPreviewRequestDto } from './import/dto/employee-import-preview-request.dto';
import { EmployeeAssignmentService } from './employee-assignment.service';
import {
  EditEmployeeAccountRolesDto,
  EditEmployeePermissionBlockDto,
  EmployeeAccountAccessService,
  QueryEmployeeAccessHistoryDto,
} from './employee-account-access.service';
import { EmployeeImportService } from './import/employee-import.service';
import { EmployeeImportSignInSheetService } from './import/employee-import-sign-in-sheet.service';
import { EmployeePermanentDeletionService } from './employee-permanent-deletion.service';
import { EmployeesService } from './employees.service';
import {
  EmploymentClassificationReportQuery,
  EmploymentClassificationReportService,
} from './employment-classification-report.service';
import { createDownloadStream } from '../../files/file-download.util';
import {
  ApiCreateOperation,
  ApiDeleteOperation,
  ApiGetOneOperation,
  ApiListOperation,
  ApiPaginatedResponse,
  ApiUpdateOperation,
  ApiOperationSummary,
  ApiAuthRequired,
  ApiSuccessResponse,
  ApiValidationErrorResponse,
  ApiNotFoundResponse,
} from '../../../docs/swagger-decorators';

@ApiTags('Employees')
@ApiBearerAuth('access-token')
@Controller('employees')
@UseGuards(AuthGuard('jwt'), TenantGuard)
export class EmployeesController {
  constructor(
    private readonly employeesService: EmployeesService,
    private readonly employeeAccountAccess: EmployeeAccountAccessService,
    private readonly employeeAssignmentService: EmployeeAssignmentService,
    private readonly employeeImportService: EmployeeImportService,
    private readonly employeeImportSignInSheetService: EmployeeImportSignInSheetService,
    private readonly permanentDeletionService: EmployeePermanentDeletionService,
    private readonly classificationReport: EmploymentClassificationReportService,
  ) {}

  // ════════════════════════════════════════════
  //  CORE PROFILE CRUD
  // ════════════════════════════════════════════

  @Post()
  @UseGuards(PermissionsGuard)
  @Permissions('employees:create')
  @ApiCreateOperation(
    'Employee',
    'Create an employee profile for a company user',
  )
  create(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
    @Body() createEmployeeDto: CreateEmployeeDto,
  ) {
    return this.employeesService.create(
      req.user.companyId!,
      createEmployeeDto,
      req.user,
      context,
    );
  }

  @Get()
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read')
  @ApiListOperation('Employee', 'List employees in the active company')
  @ApiPaginatedResponse(
    EmployeeListResponseDto,
    'Employee list retrieved successfully',
  )
  findAll(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: EmployeeQueryDto,
  ) {
    return this.employeesService.findAll(req.user.companyId!, query, req.user);
  }

  @Get('import/template')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_import:download-template')
  async downloadImportTemplate(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Res() res: Response,
    @Query('format') format?: string,
  ) {
    const csv = format === 'csv';
    const result = await this.employeeImportService.downloadTemplate(
      req.user.companyId!,
      req.user,
      csv,
    );

    res.setHeader(
      'Content-Type',
      csv
        ? 'text/csv; charset=utf-8'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=${result.fileName}`,
    );
    res.send(result.buffer);
  }

  @Get('classification/migration-exceptions')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary(
    'List unresolved employment classification migration exceptions',
  )
  classificationMigrationExceptions(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: EmployeeQueryDto,
  ) {
    return this.employeesService.classificationMigrationExceptions(
      req.user,
      query,
    );
  }

  @Get('classification/summary')
  @UseGuards(PermissionsGuard)
  @Permissions('employment_classification:reports')
  @ApiOperationSummary(
    'Get scoped employment classification counts as of a reporting date',
  )
  classificationSummary(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: EmploymentClassificationReportQuery,
  ) {
    return this.classificationReport.summarize(req.user, query);
  }

  @Post('import')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_import:preview')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: 10 * 1024 * 1024,
      },
    }),
  )
  previewImportAlias(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @UploadedFile()
    file: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
    @Body() dto: EmployeeImportPreviewRequestDto,
  ) {
    return this.employeeImportService.previewImport(
      req.user.companyId!,
      file,
      dto,
      req.user,
    );
  }

  @Post('import/preview')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_import:preview')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: 10 * 1024 * 1024,
      },
    }),
  )
  previewImport(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @UploadedFile()
    file: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
    @Body() dto: EmployeeImportPreviewRequestDto,
  ) {
    return this.employeeImportService.previewImport(
      req.user.companyId!,
      file,
      dto,
      req.user,
    );
  }

  @Post('import/confirm')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_import:execute')
  confirmImport(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: EmployeeImportConfirmDto,
  ) {
    return this.employeeImportService.confirmImport(
      req.user.companyId!,
      dto,
      req.user,
      context,
      idempotencyKey,
    );
  }

  @Get('import/history')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_import:read-history')
  getImportHistory(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: EmployeeImportHistoryQueryDto,
  ) {
    return this.employeeImportService.listHistory(req.user.companyId!, query);
  }

  @Get('import/:batchId/preview')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_import:read-history')
  getImportPreview(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('batchId') batchId: string,
  ) {
    return this.employeeImportService.getPreview(
      req.user.companyId!,
      batchId,
      req.user,
    );
  }

  @Get('import/:batchId/result')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_import:download-result')
  getImportResult(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('batchId') batchId: string,
  ) {
    return this.employeeImportService.getResult(
      req.user.companyId!,
      batchId,
      req.user,
    );
  }

  @Get('import/:batchId/errors/download')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_import:download-result')
  async downloadImportResult(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('batchId') batchId: string,
    @Res() res: Response,
  ) {
    const result = await this.employeeImportService.downloadResult(
      req.user.companyId!,
      batchId,
      req.user,
    );

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=${result.fileName}`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(result.buffer);
  }

  @Get('import/:batchId/sign-in-sheet')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_import:execute')
  @ApiOperationSummary(
    'Sign-in sheet status of an employee import',
    'How many employees of the batch would get a temporary password, and when sheets were issued before. No passwords are returned.',
  )
  getImportSignInSheetStatus(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('batchId') batchId: string,
  ) {
    return this.employeeImportSignInSheetService.getStatus(
      req.user.companyId!,
      batchId,
      req.user,
    );
  }

  @Post('import/:batchId/sign-in-sheet')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_import:execute')
  @ApiOperationSummary(
    'Download the sign-in sheet of an employee import',
    'Gives every employee of the batch who has not signed in yet a new temporary password and returns them in an Excel workbook. Earlier sheets stop working for those employees.',
  )
  async downloadImportSignInSheet(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
    @Param('batchId') batchId: string,
    @Res() res: Response,
  ) {
    const sheet = await this.employeeImportSignInSheetService.issue(
      req.user.companyId!,
      batchId,
      req.user,
      context,
    );

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=${sheet.fileName}`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(sheet.buffer);
  }

  @Get('me')
  @ApiOperationSummary(
    'Get my employee profile',
    'Returns the full employee profile of the currently authenticated company user.',
  )
  @ApiAuthRequired()
  @ApiNotFoundResponse('Employee')
  @ApiSuccessResponse(200, 'Employee profile retrieved successfully')
  findMe(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.employeesService.findMyProfile(
      req.user.companyId!,
      req.user.id,
    );
  }

  @Patch('me')
  @ApiOperationSummary(
    'Update my onboarding profile',
    'Allows an onboarding employee to save their own mutable profile details.',
  )
  updateMe(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
    @Body() updateEmployeeDto: UpdateMyEmployeeDto,
  ) {
    return this.employeesService.updateMyProfile(
      req.user.companyId!,
      req.user.id,
      updateEmployeeDto,
      req.user,
      context,
    );
  }

  // Self-onboarding: the employee is always resolved from the token and must
  // still be in onboarding. Declared before the ':employeeId/...' routes.

  @Get('me/documents')
  @ApiOperationSummary('List my documents')
  @ApiAuthRequired()
  listMyDocuments(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.employeesService.listMyDocuments(
      req.user.companyId!,
      req.user.id,
      req.user,
    );
  }

  @Post('me/documents')
  @ApiOperationSummary('Attach a document to my profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Document attached successfully')
  addMyDocument(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: AddEmployeeDocumentDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.employeesService.addMyDocumentRecord(
      req.user.companyId!,
      req.user.id,
      dto,
      req.user,
      context,
    );
  }

  @Get('me/documents/:documentId/download')
  @ApiOperationSummary('Download one of my documents')
  @ApiAuthRequired()
  async downloadMyDocument(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('documentId', ParseIntPipe) documentId: number,
    @CurrentAuditContext() context: AuditRequestContext,
  ): Promise<StreamableFile> {
    const file = await this.employeesService.downloadMyDocument(
      req.user.companyId!,
      req.user.id,
      documentId,
      req.user,
      context,
    );
    return createDownloadStream(file);
  }

  @Post('me/documents/:documentId/replace')
  @ApiOperationSummary('Replace the file of a document I uploaded')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  replaceMyDocument(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('documentId', ParseIntPipe) documentId: number,
    @Body() dto: ReplaceMyEmployeeDocumentDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.employeesService.replaceMyDocument(
      req.user.companyId!,
      req.user.id,
      documentId,
      dto,
      req.user,
      context,
    );
  }

  @Patch('me/documents/:documentId')
  @ApiOperationSummary('Edit the title/type/notes of a document I uploaded')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  updateMyDocument(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('documentId', ParseIntPipe) documentId: number,
    @Body() dto: UpdateMyEmployeeDocumentDto,
  ) {
    return this.employeesService.updateMyDocument(
      req.user.companyId!,
      req.user.id,
      documentId,
      dto,
      req.user,
    );
  }

  @Delete('me/documents/:documentId')
  @ApiOperationSummary('Remove a document I uploaded')
  @ApiAuthRequired()
  removeMyDocument(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('documentId', ParseIntPipe) documentId: number,
  ) {
    return this.employeesService.removeMyDocument(
      req.user.companyId!,
      req.user.id,
      documentId,
      req.user,
    );
  }

  @Post('me/contacts')
  @ApiOperationSummary('Add a contact to my onboarding profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Contact added successfully')
  addMyContact(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateEmployeeContactDto,
  ) {
    return this.employeesService.addMyContact(
      req.user.companyId!,
      req.user.id,
      dto,
      req.user,
    );
  }

  @Post('me/addresses')
  @ApiOperationSummary('Add an address to my onboarding profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Address added successfully')
  addMyAddress(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateEmployeeAddressDto,
  ) {
    return this.employeesService.addMyAddress(
      req.user.companyId!,
      req.user.id,
      dto,
      req.user,
    );
  }

  @Post('me/relatives')
  @ApiOperationSummary('Add a relative to my onboarding profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Relative added successfully')
  addMyRelative(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateEmployeeRelativeDto,
  ) {
    return this.employeesService.addMyRelative(
      req.user.companyId!,
      req.user.id,
      dto,
      req.user,
    );
  }

  @Post('me/identifications')
  @ApiOperationSummary('Add an identification to my onboarding profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Identification added successfully')
  addMyIdentification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateEmployeeIdentificationDto,
  ) {
    return this.employeesService.addMyIdentification(
      req.user.companyId!,
      req.user.id,
      dto,
      req.user,
    );
  }

  @Post('me/bank-accounts')
  @ApiOperationSummary('Add a bank account to my onboarding profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Bank account added successfully')
  addMyBankAccount(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateEmployeeBankAccountDto,
  ) {
    return this.employeesService.addMyBankAccount(
      req.user.companyId!,
      req.user.id,
      dto,
      req.user,
    );
  }

  @Get('bank-directory')
  @ApiOperationSummary('List banks available to the current company')
  @ApiAuthRequired()
  listCompanyBanks(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.employeesService.listCompanyBanks(req.user.companyId!);
  }

  @Get('bank-directory/management')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('List active and inactive company directory banks')
  listCompanyBanksForManagement(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
  ) {
    return this.employeesService.listCompanyBanks(req.user.companyId!, true);
  }

  @Post('bank-directory')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Add a bank to the company directory')
  @ApiAuthRequired()
  createCompanyBank(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateCompanyBankDto,
  ) {
    return this.employeesService.saveCompanyBank(
      req.user.companyId!,
      null,
      dto,
    );
  }

  @Patch('bank-directory/:bankId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Edit a bank in the current company directory')
  updateCompanyBank(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('bankId', ParseIntPipe) bankId: number,
    @Body() dto: UpdateCompanyBankDto,
  ) {
    return this.employeesService.saveCompanyBank(
      req.user.companyId!,
      bankId,
      dto,
    );
  }

  @Delete('bank-directory/:bankId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Remove a bank from the current company directory')
  deleteCompanyBank(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('bankId', ParseIntPipe) bankId: number,
  ) {
    return this.employeesService.deleteCompanyBank(req.user.companyId!, bankId);
  }

  @Post('bank-directory/:bankId/logo')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 2 * 1024 * 1024, files: 1 },
    }),
  )
  @ApiOperationSummary('Upload a company bank logo')
  @ApiAuthRequired()
  uploadCompanyBankLogo(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('bankId', ParseIntPipe) bankId: number,
    @UploadedFile()
    file?: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
  ) {
    if (!file?.buffer?.length)
      throw new BadRequestException('A logo image is required.');
    return this.employeesService.uploadCompanyBankLogo(
      req.user.companyId!,
      bankId,
      file,
    );
  }

  @Post('me/academic-qualifications')
  @ApiOperationSummary('Add an academic qualification to my onboarding profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Academic qualification added successfully')
  addMyAcademicQualification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateEmployeeAcademicQualificationDto,
  ) {
    return this.employeesService.addMyAcademicQualification(
      req.user.companyId!,
      req.user.id,
      dto,
      req.user,
    );
  }

  @Post('me/professional-qualifications')
  @ApiOperationSummary(
    'Add a professional qualification to my onboarding profile',
  )
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Professional qualification added successfully')
  addMyProfessionalQualification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateEmployeeProfessionalQualificationDto,
  ) {
    return this.employeesService.addMyProfessionalQualification(
      req.user.companyId!,
      req.user.id,
      dto,
      req.user,
    );
  }

  @Post('me/experience-details')
  @ApiOperationSummary('Add an experience record to my onboarding profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Experience record added successfully')
  addMyExperienceDetail(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateEmployeeExperienceDto,
  ) {
    return this.employeesService.addMyExperienceDetail(
      req.user.companyId!,
      req.user.id,
      dto,
      req.user,
    );
  }

  @Get('by-number/:employeeNumber')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read')
  findByNumber(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeNumber') employeeNumber: string,
  ) {
    return this.employeesService.findByNumber(
      req.user.companyId!,
      employeeNumber,
      req.user,
    );
  }

  @Get(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read')
  @ApiGetOneOperation('Employee', 'Get a full employee profile by ID')
  findOne(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.employeesService.findOne(req.user.companyId!, id, req.user);
  }

  @Post(':id/profile-photo')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0, parts: 2 },
    }),
  )
  async uploadEmployeeProfilePhoto(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @CurrentAuditContext() context: AuditRequestContext,
    @UploadedFile()
    file?: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
  ) {
    if (!file?.buffer?.length || file.size !== file.buffer.length) {
      throw new BadRequestException('A non-empty profile image is required.');
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      throw new BadRequestException(
        'Profile images must be JPEG, PNG, or WEBP.',
      );
    }
    const employee = await this.employeesService.update(
      req.user.companyId!,
      id,
      {
        default_avatar_id: null,
        profile_photo_url: `data:${file.mimetype};base64,${file.buffer.toString('base64')}`,
      },
      req.user,
      context,
    );
    return {
      profile_photo_url: employee.profile_photo_url,
      approval_required: false,
      applied_immediately: true,
    };
  }

  @Get(':id/account-access')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read', 'company_users:read')
  async getAccountAccess(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return { account: await this.employeeAccountAccess.summary(req.user, id) };
  }

  @Patch(':id/account-access/roles')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read', 'company_users:read', 'company_users:update')
  editAccountRoles(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditEmployeeAccountRolesDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.employeeAccountAccess.editRoles(req.user, id, dto, context);
  }

  @Get(':id/account-access/history')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read', 'company_users:read', 'security_events:read')
  getAccountAccessHistory(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Query() pagination: QueryEmployeeAccessHistoryDto,
  ) {
    return this.employeeAccountAccess.history(req.user, id, pagination);
  }

  @Patch(':id/account-access/permissions/:permissionId/block')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read', 'company_users:read', 'company_users:update')
  editAccountPermissionBlock(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Param('permissionId', ParseIntPipe) permissionId: number,
    @Body() dto: EditEmployeePermissionBlockDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.employeeAccountAccess.editBlock(
      req.user,
      id,
      permissionId,
      dto,
      context,
    );
  }

  @Patch(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiUpdateOperation('Employee', 'Update an employee profile')
  update(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @CurrentAuditContext() context: AuditRequestContext,
    @Body() updateEmployeeDto: UpdateEmployeeDto,
  ) {
    return this.employeesService.update(
      req.user.companyId!,
      id,
      updateEmployeeDto,
      req.user,
      context,
    );
  }

  @Patch(':id/assignment')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_assignments:correct-record')
  @ApiOperationSummary(
    'Correct an employee assignment record',
    'Records an authorized correction to existing assignment history. Plan future changes through Employee Movements.',
  )
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiNotFoundResponse('Employee')
  @ApiSuccessResponse(200, 'Employee assignment updated')
  changeAssignment(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @CurrentAuditContext() context: AuditRequestContext,
    @Body() changeEmployeeAssignmentDto: ChangeEmployeeAssignmentDto,
  ) {
    if (
      !changeEmployeeAssignmentDto.reason?.trim() ||
      changeEmployeeAssignmentDto.effective_date.slice(0, 10) >
        payrollBusinessDate()
    ) {
      throw new BadRequestException(
        'Provide an auditable correction reason. Use Employee Movements for a future assignment change.',
      );
    }
    return this.employeeAssignmentService.changeAssignment(
      req.user.companyId!,
      id,
      changeEmployeeAssignmentDto,
      req.user,
      context,
    );
  }

  // PATCH :id/status lives in EmployeeStatusChangeController, which saves the
  // status together with its prerequisites in one transaction.

  @Delete(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:delete')
  @ApiDeleteOperation(
    'Employee',
    'Archive an employee profile without permanently deleting historical data',
  )
  remove(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.employeesService.remove(
      req.user.companyId!,
      id,
      req.user,
      context,
    );
  }

  @Delete(':id/permanent')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:delete')
  @ApiOperationSummary(
    'Permanently delete an employee',
    'Removes an employee in Onboarding status together with their owned records, documents, files, company membership and (when unused elsewhere) login. Exited employees are retained as historical records.',
  )
  @ApiAuthRequired()
  @ApiNotFoundResponse('Employee')
  removePermanently(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.permanentDeletionService.deleteEmployee(
      req.user.companyId!,
      id,
      req.user,
      context,
    );
  }

  @Delete(':id/company-user')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary(
    'Unlink an employee user account',
    'Detaches the company-user login from an employee while preserving both records and leaving company access active.',
  )
  @ApiAuthRequired()
  @ApiNotFoundResponse('Employee')
  @ApiSuccessResponse(200, 'Employee user account unlinked')
  unlinkCompanyUser(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.employeesService.unlinkCompanyUser(
      req.user.companyId!,
      id,
      req.user,
      context,
      false,
    );
  }

  @Delete(':id/company-user/account')
  @UseGuards(PermissionsGuard)
  @Permissions('company_users:update')
  @ApiOperationSummary(
    'Remove an employee linked account',
    'Detaches the login from an employee and deactivates that company membership while retaining audit history.',
  )
  @ApiAuthRequired()
  @ApiNotFoundResponse('Employee')
  @ApiSuccessResponse(200, 'Employee linked account access removed')
  removeLinkedAccount(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.employeesService.unlinkCompanyUser(
      req.user.companyId!,
      id,
      req.user,
      context,
      true,
    );
  }

  // ════════════════════════════════════════════
  //  DOCUMENTS
  // ════════════════════════════════════════════

  @Post(':id/documents')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary(
    'Attach a document to an employee profile',
    'Adds a new document record linked to the specified employee.',
  )
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiNotFoundResponse('Employee')
  @ApiSuccessResponse(201, 'Document attached successfully')
  addDocument(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() addEmployeeDocumentDto: AddEmployeeDocumentDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.employeesService.addDocument(
      req.user.companyId!,
      id,
      addEmployeeDocumentDto,
      req.user,
      context,
    );
  }

  @Get(':id/assets')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read')
  @ApiOperationSummary(
    'List issued employee assets',
    'Returns the employee asset issue register.',
  )
  listEmployeeAssets(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.employeesService.listEmployeeAssets(
      req.user.companyId!,
      id,
      req.user,
    );
  }

  @Post(':id/assets')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary(
    'Record an issued employee asset',
    'Creates an employee asset issue record for joining and exit reconciliation.',
  )
  createEmployeeAsset(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateEmployeeAssetDto,
  ) {
    return this.employeesService.createEmployeeAsset(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Get(':employeeId/documents/:documentId/download')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read')
  async downloadEmployeeDocument(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('documentId', ParseIntPipe) documentId: number,
    @CurrentAuditContext() context: AuditRequestContext,
  ): Promise<StreamableFile> {
    const file = await this.employeesService.downloadDocument(
      req.user.companyId!,
      employeeId,
      documentId,
      req.user,
      context,
    );

    return createDownloadStream(file);
  }

  @Delete(':employeeId/documents/:documentId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary(
    'Remove an employee document',
    'Permanently removes a document record from an employee profile.',
  )
  @ApiAuthRequired()
  @ApiNotFoundResponse('Employee or Document')
  @ApiSuccessResponse(200, 'Document removed successfully')
  removeDocument(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('documentId', ParseIntPipe) documentId: number,
  ) {
    return this.employeesService.removeDocument(
      req.user.companyId!,
      employeeId,
      documentId,
      req.user,
    );
  }

  // ════════════════════════════════════════════
  //  CONTACTS
  // ════════════════════════════════════════════

  @Post(':employeeId/contacts')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Add a contact to an employee profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Contact added successfully')
  addContact(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: CreateEmployeeContactDto,
  ) {
    return this.employeesService.addContact(
      req.user.companyId!,
      employeeId,
      dto,
      req.user,
    );
  }

  @Patch(':employeeId/contacts/:contactId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Update an employee contact')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(200, 'Contact updated successfully')
  updateContact(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('contactId', ParseIntPipe) contactId: number,
    @Body() dto: UpdateEmployeeContactDto,
  ) {
    return this.employeesService.updateContact(
      req.user.companyId!,
      employeeId,
      contactId,
      dto,
      req.user,
    );
  }

  @Delete(':employeeId/contacts/:contactId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Remove an employee contact')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Contact removed successfully')
  removeContact(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('contactId', ParseIntPipe) contactId: number,
  ) {
    return this.employeesService.removeContact(
      req.user.companyId!,
      employeeId,
      contactId,
      req.user,
    );
  }

  // ════════════════════════════════════════════
  //  ADDRESSES
  // ════════════════════════════════════════════

  @Post(':employeeId/addresses')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Add an address to an employee profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Address added successfully')
  addAddress(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: CreateEmployeeAddressDto,
  ) {
    return this.employeesService.addAddress(
      req.user.companyId!,
      employeeId,
      dto,
      req.user,
    );
  }

  @Patch(':employeeId/addresses/:addressId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Update an employee address')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(200, 'Address updated successfully')
  updateAddress(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('addressId', ParseIntPipe) addressId: number,
    @Body() dto: UpdateEmployeeAddressDto,
  ) {
    return this.employeesService.updateAddress(
      req.user.companyId!,
      employeeId,
      addressId,
      dto,
      req.user,
    );
  }

  @Delete(':employeeId/addresses/:addressId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Remove an employee address')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Address removed successfully')
  removeAddress(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('addressId', ParseIntPipe) addressId: number,
  ) {
    return this.employeesService.removeAddress(
      req.user.companyId!,
      employeeId,
      addressId,
      req.user,
    );
  }

  // ════════════════════════════════════════════
  //  RELATIVES
  // ════════════════════════════════════════════

  @Post(':employeeId/relatives')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Add a relative to an employee profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Relative added successfully')
  addRelative(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: CreateEmployeeRelativeDto,
  ) {
    return this.employeesService.addRelative(
      req.user.companyId!,
      employeeId,
      dto,
      req.user,
    );
  }

  @Patch(':employeeId/relatives/:relativeId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Update an employee relative')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(200, 'Relative updated successfully')
  updateRelative(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('relativeId', ParseIntPipe) relativeId: number,
    @Body() dto: UpdateEmployeeRelativeDto,
  ) {
    return this.employeesService.updateRelative(
      req.user.companyId!,
      employeeId,
      relativeId,
      dto,
      req.user,
    );
  }

  @Delete(':employeeId/relatives/:relativeId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Remove an employee relative')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Relative removed successfully')
  removeRelative(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('relativeId', ParseIntPipe) relativeId: number,
  ) {
    return this.employeesService.removeRelative(
      req.user.companyId!,
      employeeId,
      relativeId,
      req.user,
    );
  }

  // ════════════════════════════════════════════
  //  IDENTIFICATIONS
  // ════════════════════════════════════════════

  @Post(':employeeId/identifications')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Add an identification document to an employee profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Identification added successfully')
  addIdentification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: CreateEmployeeIdentificationDto,
  ) {
    return this.employeesService.addIdentification(
      req.user.companyId!,
      employeeId,
      dto,
      req.user,
    );
  }

  @Patch(':employeeId/identifications/:identificationId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Update an employee identification')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(200, 'Identification updated successfully')
  updateIdentification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('identificationId', ParseIntPipe) identificationId: number,
    @Body() dto: UpdateEmployeeIdentificationDto,
  ) {
    return this.employeesService.updateIdentification(
      req.user.companyId!,
      employeeId,
      identificationId,
      dto,
      req.user,
    );
  }

  @Get(':employeeId/identifications/:identificationId/download')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read')
  @ApiOperationSummary('Download the PDF copy of an employee identification')
  async downloadIdentificationCopy(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('identificationId', ParseIntPipe) identificationId: number,
    @CurrentAuditContext() context: AuditRequestContext,
  ): Promise<StreamableFile> {
    const file = await this.employeesService.downloadIdentificationCopy(
      req.user.companyId!,
      employeeId,
      identificationId,
      req.user,
      context,
    );
    return createDownloadStream(file);
  }

  @Post(':employeeId/identifications/:identificationId/verify')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Verify an employee tax identification number or permit')
  @ApiAuthRequired()
  verifyTaxIdentification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('identificationId', ParseIntPipe) identificationId: number,
    @Body() dto: VerifyEmployeeTaxIdentificationDto,
  ) {
    return this.employeesService.verifyTaxIdentification(
      req.user.companyId!,
      employeeId,
      identificationId,
      dto.expected_updated_at,
      req.user,
    );
  }

  @Delete(':employeeId/identifications/:identificationId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Remove an employee identification')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Identification removed successfully')
  removeIdentification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('identificationId', ParseIntPipe) identificationId: number,
  ) {
    return this.employeesService.removeIdentification(
      req.user.companyId!,
      employeeId,
      identificationId,
      req.user,
    );
  }

  // ════════════════════════════════════════════
  //  BANK ACCOUNTS
  // ════════════════════════════════════════════

  @Post(':employeeId/bank-accounts')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Add a bank account to an employee profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Bank account added successfully')
  addBankAccount(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: CreateEmployeeBankAccountDto,
  ) {
    return this.employeesService.addBankAccount(
      req.user.companyId!,
      employeeId,
      dto,
      req.user,
    );
  }

  @Patch(':employeeId/bank-accounts/:bankAccountId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Update an employee bank account')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(200, 'Bank account updated successfully')
  updateBankAccount(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('bankAccountId', ParseIntPipe) bankAccountId: number,
    @Body() dto: UpdateEmployeeBankAccountDto,
  ) {
    return this.employeesService.updateBankAccount(
      req.user.companyId!,
      employeeId,
      bankAccountId,
      dto,
      req.user,
    );
  }

  @Post(':employeeId/bank-accounts/:bankAccountId/verify')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Verify an employee bank account')
  @ApiAuthRequired()
  verifyBankAccount(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('bankAccountId', ParseIntPipe) bankAccountId: number,
  ) {
    return this.employeesService.verifyBankAccount(
      req.user.companyId!,
      employeeId,
      bankAccountId,
      req.user,
    );
  }

  @Delete(':employeeId/bank-accounts/:bankAccountId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Remove an employee bank account')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Bank account removed successfully')
  removeBankAccount(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('bankAccountId', ParseIntPipe) bankAccountId: number,
  ) {
    return this.employeesService.removeBankAccount(
      req.user.companyId!,
      employeeId,
      bankAccountId,
      req.user,
    );
  }

  // ════════════════════════════════════════════
  //  ACADEMIC QUALIFICATIONS
  // ════════════════════════════════════════════

  @Get(':employeeId/academic-qualifications')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read')
  @ApiOperationSummary('List academic qualifications for an employee')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Academic qualifications retrieved')
  listAcademicQualifications(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
  ) {
    return this.employeesService.listAcademicQualifications(
      req.user.companyId!,
      employeeId,
      req.user,
    );
  }

  @Post(':employeeId/academic-qualifications')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Add an academic qualification to an employee profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Academic qualification added successfully')
  addAcademicQualification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: CreateEmployeeAcademicQualificationDto,
  ) {
    return this.employeesService.addAcademicQualification(
      req.user.companyId!,
      employeeId,
      dto,
      req.user,
    );
  }

  @Patch(':employeeId/academic-qualifications/:academicQualificationId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Update an academic qualification')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(200, 'Academic qualification updated successfully')
  updateAcademicQualification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('academicQualificationId', ParseIntPipe)
    academicQualificationId: number,
    @Body() dto: UpdateEmployeeAcademicQualificationDto,
  ) {
    return this.employeesService.updateAcademicQualification(
      req.user.companyId!,
      employeeId,
      academicQualificationId,
      dto,
      req.user,
    );
  }

  @Delete(':employeeId/academic-qualifications/:academicQualificationId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Remove an academic qualification')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Academic qualification removed successfully')
  removeAcademicQualification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('academicQualificationId', ParseIntPipe)
    academicQualificationId: number,
  ) {
    return this.employeesService.removeAcademicQualification(
      req.user.companyId!,
      employeeId,
      academicQualificationId,
      req.user,
    );
  }

  // ════════════════════════════════════════════
  //  PROFESSIONAL QUALIFICATIONS
  // ════════════════════════════════════════════

  @Get(':employeeId/professional-qualifications')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read')
  @ApiOperationSummary('List professional qualifications for an employee')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Professional qualifications retrieved')
  listProfessionalQualifications(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
  ) {
    return this.employeesService.listProfessionalQualifications(
      req.user.companyId!,
      employeeId,
      req.user,
    );
  }

  @Post(':employeeId/professional-qualifications')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary(
    'Add a professional qualification to an employee profile',
  )
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Professional qualification added successfully')
  addProfessionalQualification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: CreateEmployeeProfessionalQualificationDto,
  ) {
    return this.employeesService.addProfessionalQualification(
      req.user.companyId!,
      employeeId,
      dto,
      req.user,
    );
  }

  @Patch(':employeeId/professional-qualifications/:professionalQualificationId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Update a professional qualification')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(200, 'Professional qualification updated successfully')
  updateProfessionalQualification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('professionalQualificationId', ParseIntPipe)
    professionalQualificationId: number,
    @Body() dto: UpdateEmployeeProfessionalQualificationDto,
  ) {
    return this.employeesService.updateProfessionalQualification(
      req.user.companyId!,
      employeeId,
      professionalQualificationId,
      dto,
      req.user,
    );
  }

  @Delete(
    ':employeeId/professional-qualifications/:professionalQualificationId',
  )
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Remove a professional qualification')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Professional qualification removed successfully')
  removeProfessionalQualification(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('professionalQualificationId', ParseIntPipe)
    professionalQualificationId: number,
  ) {
    return this.employeesService.removeProfessionalQualification(
      req.user.companyId!,
      employeeId,
      professionalQualificationId,
      req.user,
    );
  }

  // ════════════════════════════════════════════
  //  EXPERIENCE DETAILS
  // ════════════════════════════════════════════

  @Get(':employeeId/experience-details')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:read')
  @ApiOperationSummary('List experience details for an employee')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Experience details retrieved')
  listExperienceDetails(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
  ) {
    return this.employeesService.listExperienceDetails(
      req.user.companyId!,
      employeeId,
      req.user,
    );
  }

  @Post(':employeeId/experience-details')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Add an experience detail to an employee profile')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(201, 'Experience detail added successfully')
  addExperienceDetail(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: CreateEmployeeExperienceDto,
  ) {
    return this.employeesService.addExperienceDetail(
      req.user.companyId!,
      employeeId,
      dto,
      req.user,
    );
  }

  @Patch(':employeeId/experience-details/:experienceDetailId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Update an employee experience detail')
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(200, 'Experience detail updated successfully')
  updateExperienceDetail(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('experienceDetailId', ParseIntPipe) experienceDetailId: number,
    @Body() dto: UpdateEmployeeExperienceDto,
  ) {
    return this.employeesService.updateExperienceDetail(
      req.user.companyId!,
      employeeId,
      experienceDetailId,
      dto,
      req.user,
    );
  }

  @Delete(':employeeId/experience-details/:experienceDetailId')
  @UseGuards(PermissionsGuard)
  @Permissions('employees:update')
  @ApiOperationSummary('Remove an employee experience detail')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Experience detail removed successfully')
  removeExperienceDetail(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('experienceDetailId', ParseIntPipe) experienceDetailId: number,
  ) {
    return this.employeesService.removeExperienceDetail(
      req.user.companyId!,
      employeeId,
      experienceDetailId,
      req.user,
    );
  }
}
