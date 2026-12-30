import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { PermissionsAny } from '../../common/decorators/permissions.decorator';
import { RequireCompanyWidePermissions } from '../../common/authorization/company-action-policy';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import {
  BROADCAST_PERMISSION,
  NotificationBroadcastService,
} from './notification-broadcast.service';

class BroadcastDto {
  @IsUUID('4')
  requestId: string;

  @IsString()
  @Matches(/^[^\r\n]+$/)
  @Matches(/\S/)
  @MaxLength(120)
  title: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(1000)
  message: string;
}

type CompanyRequest = Request & { user: AuthenticatedUser };

@Controller('notifications/broadcasts')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@PermissionsAny(BROADCAST_PERMISSION, 'notifications:send')
@RequireCompanyWidePermissions()
export class NotificationBroadcastController {
  constructor(private readonly broadcasts: NotificationBroadcastService) {}

  @Get()
  overview(@Req() req: CompanyRequest) {
    return this.broadcasts.overview(req.user);
  }

  @Post()
  send(@Req() req: CompanyRequest, @Body() dto: BroadcastDto) {
    return this.broadcasts.queue(req.user, dto);
  }
}
