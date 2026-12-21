import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { IsInt, Matches, Min } from 'class-validator';
import type { Request } from 'express';
import { PermissionsAny } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  WorkforceConfigurationVersionsService,
  type WorkforceConfigurationKind,
} from './workforce-configuration-versions.service';

const permissionByKind = {
  SHIFT: 'shifts:update',
  WORK_SCHEDULE: 'timetables:update',
  POLICY: 'attendance_policies:update',
} as const;

class ScheduleConfigurationRevisionDto {
  @IsInt()
  @Min(1)
  source_id: number;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_on: string;
}

@Controller('attendance/configuration-versions')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@PermissionsAny(...Object.values(permissionByKind))
export class WorkforceConfigurationVersionsController {
  constructor(
    private readonly versions: WorkforceConfigurationVersionsService,
    private readonly access: HrAccessService,
  ) {}

  @Get(':kind')
  async list(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param(
      'kind',
      new ParseEnumPipe({
        SHIFT: 'SHIFT',
        WORK_SCHEDULE: 'WORK_SCHEDULE',
        POLICY: 'POLICY',
      }),
    )
    kind: WorkforceConfigurationKind,
  ) {
    const companyId = await this.authorize(req.user, kind);
    const [options, scheduled] = await Promise.all([
      this.versions.versionOptions(companyId, kind),
      this.versions.scheduledVersions(companyId, kind),
    ]);
    return { options, scheduled };
  }

  @Post(':kind/:id')
  async schedule(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param(
      'kind',
      new ParseEnumPipe({
        SHIFT: 'SHIFT',
        WORK_SCHEDULE: 'WORK_SCHEDULE',
        POLICY: 'POLICY',
      }),
    )
    kind: WorkforceConfigurationKind,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ScheduleConfigurationRevisionDto,
  ) {
    const companyId = await this.authorize(req.user, kind);
    return this.versions.scheduleRevision(
      companyId,
      req.user.id,
      kind,
      id,
      dto.source_id,
      dto.effective_on,
    );
  }

  @Delete(':kind/:versionId')
  async cancel(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param(
      'kind',
      new ParseEnumPipe({
        SHIFT: 'SHIFT',
        WORK_SCHEDULE: 'WORK_SCHEDULE',
        POLICY: 'POLICY',
      }),
    )
    kind: WorkforceConfigurationKind,
    @Param('versionId', ParseIntPipe) versionId: number,
  ) {
    const companyId = await this.authorize(req.user, kind);
    return this.versions.cancelScheduled(companyId, kind, String(versionId));
  }

  private async authorize(
    actor: AuthenticatedUser,
    kind: WorkforceConfigurationKind,
  ) {
    const permission = permissionByKind[kind];
    if (
      !actor.companyId ||
      !actor.companyMembershipId ||
      !hasPermission(actor.permissions, permission) ||
      (await this.access.getAccessibleEmployeeIds(
        narrowActorToPermissions(actor, [permission]),
      )) !== null
    ) {
      throw new ForbiddenException(
        'Company-wide permission to update this configuration is required.',
      );
    }
    return actor.companyId;
  }
}
