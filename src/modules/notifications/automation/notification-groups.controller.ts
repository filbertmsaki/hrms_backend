import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { PlatformGuard } from '../../../common/guards/platform.guard';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { NotificationAutomationSettingsService } from './notification-automation-settings.service';
import { NotificationAutomationPolicyDto } from './notification-automation.dto';

@Controller('notifications/automation/platform/company-groups')
@UseGuards(AuthGuard('jwt'), PlatformGuard, PermissionsGuard)
export class NotificationGroupsController {
  constructor(
    private readonly settings: NotificationAutomationSettingsService,
  ) {}

  @Get()
  @Permissions('notifications:settings-read')
  list() {
    return this.settings.listGroups();
  }

  @Get('events')
  @Permissions('notifications:settings-read')
  events() {
    return this.settings
      .listEvents()
      .map((event) => ({
        ...event,
        allowedAudiences: event.allowedAudiences.filter(
          (audience) => audience !== 'CUSTOM' && audience !== 'GROUP',
        ),
      }))
      .filter((event) => event.allowedAudiences.length > 0);
  }

  @Get(':groupKey/policies')
  @Permissions('notifications:settings-read')
  policies(@Param('groupKey') groupKey: string) {
    return this.settings.groupPolicies(groupKey);
  }

  @Patch(':groupKey/policies/:code')
  @Permissions('notifications:settings-update')
  updatePolicy(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('groupKey') groupKey: string,
    @Param('code') code: string,
    @Body() body: NotificationAutomationPolicyDto,
  ) {
    return this.settings.saveGroupPolicy(groupKey, code, body, req.user.id);
  }

  @Get(':groupKey/reporting-access')
  @Permissions('notifications:settings-read')
  reportingAccess(@Param('groupKey') groupKey: string) {
    return this.settings.groupReportingMembers(groupKey);
  }

  @Patch(':groupKey/reporting-access/:memberId')
  @Permissions('notifications:settings-update')
  setReportingAccess(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('groupKey') groupKey: string,
    @Param('memberId', ParseIntPipe) memberId: number,
    @Body('enabled') enabled: unknown,
  ) {
    if (typeof enabled !== 'boolean')
      throw new BadRequestException('Provide a reporting access decision');
    return this.settings.updateGroupReportingGrant(
      groupKey,
      memberId,
      enabled,
      req.user.id,
    );
  }

  @Patch(':companyId')
  @Permissions('notifications:settings-update')
  update(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('companyId', ParseIntPipe) companyId: number,
    @Body('groupKey') groupKey: unknown,
  ) {
    if (typeof groupKey !== 'string' && groupKey !== null) {
      throw new BadRequestException(
        'Provide a group key or explicitly remove the company from its group',
      );
    }
    return this.settings.updateGroup(companyId, groupKey, req.user.id);
  }
}
