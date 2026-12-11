import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request, Response } from 'express';
import ExcelJS from 'exceljs';
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  RetirementPlanningService,
  RetirementPolicyDto,
} from '../services/retirement-planning.service';

type Authed = Request & { user: AuthenticatedUser };

@Controller('offboarding/retirement')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class RetirementPlanningController {
  constructor(private readonly retirement: RetirementPlanningService) {}

  @Get('upcoming')
  @Permissions('offboarding_requests:read')
  upcoming(
    @Req() req: Authed,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('search') search?: string,
  ) {
    return this.retirement.upcoming(
      req.user,
      Math.max(1, Math.min(10000, page)),
      search,
    );
  }

  @Get('upcoming.xlsx')
  @Permissions('offboarding_requests:read', 'reports:export')
  async exportUpcoming(
    @Req() req: Authed,
    @Query('search') search: string | undefined,
    @Res() res: Response,
  ) {
    const rows = await this.retirement.exportUpcoming(req.user, search);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Upcoming retirement', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = [
      { header: 'Employee number', width: 18 },
      { header: 'Employee', width: 34 },
      { header: 'Expected retirement date', width: 24 },
      { header: 'Planning status', width: 20 },
    ];
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF183C60' },
    };
    sheet.autoFilter = 'A1:D1';
    for (const row of rows)
      sheet.addRow([
        row.employee_no,
        row.employee_name,
        row.expected_date,
        row.overdue ? 'Overdue' : 'Upcoming',
      ]);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="upcoming-retirement.xlsx"',
    );
    await workbook.xlsx.write(res);
    res.end();
  }

  @Get('policies')
  @Permissions('offboarding_retirement:policy')
  policies(@Req() req: Authed) {
    return this.retirement.policies(req.user);
  }

  @Post('policies')
  @Permissions('offboarding_retirement:policy')
  create(@Req() req: Authed, @Body() dto: RetirementPolicyDto) {
    return this.retirement.create(req.user, dto);
  }

  @Post('policies/:id/approve')
  @Permissions('offboarding_retirement:policy')
  approve(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.retirement.approve(req.user, id);
  }
}
