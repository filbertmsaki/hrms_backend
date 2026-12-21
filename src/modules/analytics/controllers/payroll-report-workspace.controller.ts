import {
  Body,
  Controller,
  Get,
  Header,
  Post,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { RequireCompanyWidePermissions } from '../../../common/authorization/company-action-policy';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { PayrollReportWorkspaceDto } from '../dto/payroll-report-workspace.dto';
import { PayrollReportWorkspaceService } from '../services/payroll-report-workspace.service';

type AuthedRequest = Request & { user: AuthenticatedUser };

@Controller('analytics/payroll-reporting')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@RequireCompanyWidePermissions()
export class PayrollReportWorkspaceController {
  constructor(private readonly workspace: PayrollReportWorkspaceService) {}

  @Get('companies')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('analytics:reports', 'payroll:runs-read')
  companies(@Req() req: AuthedRequest) {
    return this.workspace.companies(req.user);
  }

  @Post('preview')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('analytics:reports', 'payroll:runs-read')
  preview(@Req() req: AuthedRequest, @Body() dto: PayrollReportWorkspaceDto) {
    return this.workspace.preview(req.user, dto);
  }

  @Post('export')
  @Header('Cache-Control', 'private, no-store')
  @Permissions(
    'analytics:reports',
    'payroll:runs-read',
    'analytics:exports',
    'payroll:runs-export',
  )
  async export(
    @Req() req: AuthedRequest,
    @Body() dto: PayrollReportWorkspaceDto,
  ) {
    const file = await this.workspace.export(req.user, dto);
    return new StreamableFile(file.buffer, {
      type: file.mime,
      disposition: `attachment; filename="${file.filename}"`,
    });
  }
}
