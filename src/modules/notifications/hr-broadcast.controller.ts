import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import type { Request as ExpressRequest } from 'express';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { SendHrBroadcastDto } from './dto/hr-broadcast.dto';
import { HrBroadcastService } from './hr-broadcast.service';

@ApiTags('HR Broadcasts')
@ApiBearerAuth('access-token')
@Controller('notifications/hr-broadcasts')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@Permissions('notifications:send')
export class HrBroadcastController {
  constructor(private readonly broadcasts: HrBroadcastService) {}

  @Get('recipients')
  recipients(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query('search') search = '',
  ) {
    return this.broadcasts.search(req.user, search);
  }

  @Post()
  send(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: SendHrBroadcastDto,
  ) {
    return this.broadcasts.send(req.user, dto);
  }
}
