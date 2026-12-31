import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import {
  Permissions,
  PermissionsAny,
} from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { IntercompanyEmploymentService } from './intercompany-employment.service';

const modes = [
  'SAME_EMPLOYER',
  'SECONDMENT',
  'EMPLOYER_CHANGE',
  'SEPARATION_AND_REHIRE',
] as const;
const decisions = [
  'APPROVE_SOURCE',
  'ACCEPT_RECEIVING',
  'CONFIRM_FINANCE',
  'COMPLETE',
  'CANCEL',
  'DECLINE_RECEIVING',
] as const;

export class SubmitIntercompanyHandoffDto {
  @Type(() => Number) @IsInt() @Min(1) source_employee_id: number;
  @Type(() => Number) @IsInt() @Min(1) receiving_company_id: number;
  @IsIn(modes) mode: (typeof modes)[number];
  @IsDateString({ strict: true }) effective_date: string;
  @IsOptional() @IsDateString({ strict: true }) end_date?: string;
  @IsString() @IsNotEmpty() @MaxLength(200) legal_employer_reference: string;
  @IsString() @IsNotEmpty() @MaxLength(1000) evidence_reference: string;
  @IsString() @IsNotEmpty() @MaxLength(500) reason: string;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  evidence_document_id?: number;
}

export class DecideIntercompanyHandoffDto {
  @IsIn(decisions) action: (typeof decisions)[number];
  @IsString() @IsNotEmpty() @MaxLength(1000) evidence_reference: string;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  evidence_document_id?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  receiving_employee_id?: number;
  @IsOptional() @IsBoolean() register_receiving_employee?: boolean;
  @IsOptional() @IsString() @MaxLength(200) legal_employer_reference?: string;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  source_offboarding_id?: number;
  @IsOptional() @IsBoolean() verified_same_person?: boolean;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  receiving_contract_id?: number;
  @IsOptional() @IsString() @MaxLength(500) leave_disposition?: string;
  @IsOptional() @IsString() @MaxLength(500) loan_advance_disposition?: string;
  @IsOptional() @IsString() @MaxLength(500) wage_hold_disposition?: string;
  @IsOptional()
  @IsString()
  @MaxLength(500)
  final_settlement_disposition?: string;
  @IsOptional() @IsString() @MaxLength(500) payroll_disposition?: string;
}

@Controller('intercompany-employment-handoffs')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class IntercompanyEmploymentController {
  constructor(private readonly service: IntercompanyEmploymentService) {}

  @Get()
  @PermissionsAny(
    'employee_movements:intercompany-review',
    'employee_movements:intercompany-finance',
  )
  list(@Req() req: { user: AuthenticatedUser }) {
    return this.service.list(req.user);
  }

  @Get('receiving-companies')
  @Permissions('employee_movements:intercompany-review')
  receivingCompanies(@Req() req: { user: AuthenticatedUser }) {
    return this.service.receivingCompanies(req.user);
  }

  @Get(':id/workflows')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('employee_movements:intercompany-finance')
  workflows(
    @Req() req: { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.workflows(req.user, id);
  }

  @Post()
  @Permissions('employee_movements:intercompany-review')
  submit(
    @Req() req: { user: AuthenticatedUser },
    @Body() dto: SubmitIntercompanyHandoffDto,
  ) {
    return this.service.submit(req.user, dto);
  }

  @Post(':id/decisions')
  @PermissionsAny(
    'employee_movements:intercompany-review',
    'employee_movements:intercompany-finance',
  )
  decide(
    @Req() req: { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecideIntercompanyHandoffDto,
  ) {
    return this.service.decide(req.user, id, dto);
  }
}
