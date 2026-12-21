import {
  BadRequestException,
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
import { IsString, MaxLength, MinLength } from 'class-validator';
import type { Request, Response } from 'express';
import ExcelJS from 'exceljs';
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { AttendancePeriodsService } from './attendance-periods.service';
import {
  AttendancePeriodDatesDto,
  AttendancePeriodTransitionDto,
} from './dtos/attendance-period.dto';

class ConfirmAttendanceAbsenceDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  note: string;
}

type ActorRequest = Request & { user: AuthenticatedUser };

@Controller('attendance/periods')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class AttendancePeriodsController {
  constructor(private readonly periods: AttendancePeriodsService) {}

  @Get()
  @Permissions('attendance_processing:read')
  list(@Req() req: ActorRequest) {
    return this.periods.list(req.user);
  }

  @Post()
  @Permissions('attendance_processing:execute')
  create(@Req() req: ActorRequest, @Body() dto: AttendancePeriodDatesDto) {
    return this.periods.create(req.user, dto.start_date, dto.end_date);
  }

  @Get(':id')
  @Permissions('attendance_processing:read')
  get(@Req() req: ActorRequest, @Param('id', ParseIntPipe) id: number) {
    return this.periods.get(req.user, id);
  }

  @Get(':id/snapshot')
  @Permissions('attendance_processing:read')
  snapshot(
    @Req() req: ActorRequest,
    @Param('id', ParseIntPipe) id: number,
    @Query('after', new DefaultValuePipe(0), ParseIntPipe) after: number,
    @Query('limit', new DefaultValuePipe(100), ParseIntPipe) limit: number,
  ) {
    return this.periods.snapshot(
      req.user,
      id,
      Math.max(0, after),
      Math.min(500, Math.max(1, limit)),
    );
  }

  @Get(':id/report')
  @Permissions('attendance_processing:read')
  async report(
    @Req() req: ActorRequest,
    @Res() res: Response,
    @Param('id', ParseIntPipe) id: number,
    @Query('view', new DefaultValuePipe('register')) view: string,
    @Query('format', new DefaultValuePipe('xlsx')) format: string,
  ) {
    if (
      (view !== 'register' && view !== 'payroll') ||
      (format !== 'csv' && format !== 'xlsx')
    ) {
      throw new BadRequestException(
        'Select the register or payroll report in XLSX or CSV format.',
      );
    }
    const report = await this.periods.report(req.user, id, view);
    res.attachment(`${report.filename}.${format}`);
    res.setHeader('Cache-Control', 'no-store');
    if (format === 'csv') {
      const csv = [report.headers, ...report.rows]
        .map((row) =>
          row
            .map((value) => {
              const text = String(value);
              const safe =
                typeof value === 'string' && /^[=+\-@\t\r]/.test(text)
                  ? `'${text}`
                  : text;
              return `"${safe.replaceAll('"', '""')}"`;
            })
            .join(','),
        )
        .join('\r\n');
      res.type('text/csv').send(csv);
      return;
    }
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(
      view === 'register' ? 'Attendance register' : 'Payroll attendance',
      { views: [{ state: 'frozen', xSplit: 2, ySplit: 1 }] },
    );
    worksheet.addRow(report.headers).font = { bold: true };
    worksheet.addRows(report.rows);
    worksheet.columns.forEach((column, index) => {
      column.width = index === 1 ? 30 : 18;
    });
    await workbook.xlsx.write(res);
    res.end();
  }

  @Post(':id/transition')
  @Permissions('attendance_processing:execute')
  transition(
    @Req() req: ActorRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AttendancePeriodTransitionDto,
  ) {
    return this.periods.transition(req.user, id, dto);
  }

  @Post(':id/absences/:summaryId/confirm')
  @Permissions('attendance_processing:execute')
  confirmAbsence(
    @Req() req: ActorRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('summaryId', ParseIntPipe) summaryId: number,
    @Body() dto: ConfirmAttendanceAbsenceDto,
  ) {
    return this.periods.confirmAbsence(req.user, id, summaryId, dto.note);
  }

  @Post(':id/payroll/:payrollPeriodId')
  @Permissions('payroll:inputs-approve')
  handoff(
    @Req() req: ActorRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('payrollPeriodId', ParseIntPipe) payrollPeriodId: number,
  ) {
    return this.periods.handoff(req.user, id, payrollPeriodId);
  }

  @Get(':id/payroll')
  @Permissions('payroll:inputs-approve')
  payrollTargets(
    @Req() req: ActorRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.periods.payrollTargets(req.user, id);
  }
}
