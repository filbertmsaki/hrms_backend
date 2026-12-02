import {
  BadRequestException,
  Controller,
  Get,
  ParseIntPipe,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request as ExpressRequest } from 'express';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { permissionKeyPattern } from '../../common/utils/permission.util';
import { AccessReviewService } from './access-review.service';

@ApiTags('Access review')
@ApiBearerAuth('access-token')
@Controller('access-review')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@Permissions('access_review:read')
export class AccessReviewController {
  constructor(private readonly accessReview: AccessReviewService) {}

  /** Who can perform `permission`, through which role and reach; optionally on one employee. */
  @Get('who-can')
  @ApiQuery({ name: 'permission', example: 'employee_salary:read' })
  @ApiQuery({ name: 'employee_id', required: false })
  whoCan(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query('permission') permission: string,
    @Query('employee_id', new ParseIntPipe({ optional: true }))
    employeeId?: number,
  ) {
    if (!permission || !permissionKeyPattern.test(permission)) {
      throw new BadRequestException('A valid permission key is required');
    }
    return this.accessReview.whoCan(req.user, permission, employeeId);
  }

  /** Members whose current role combination breaks segregation of duties. */
  @Get('conflicts')
  conflicts(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.accessReview.conflicts(req.user);
  }
}
