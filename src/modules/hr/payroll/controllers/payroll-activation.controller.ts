import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request as ExpressRequest } from 'express';
import {
  Permissions,
  PermissionsAny,
} from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  ActivationEnrollmentQueryDto,
  ActivationPeriodQueryDto,
  EndEnrollmentDto,
  HoldEnrollmentDto,
  ValidateAllEnrollmentsDto,
} from '../dto/activation.dto';
import { ExpectedVersionDto } from '../dto/payroll-setup.dto';
import { PayrollActivationService } from '../services/payroll-activation.service';

type AuthedRequest = ExpressRequest & { user: AuthenticatedUser };

const ACTIVATE = 'payroll:activate';

/**
 * Payroll → Activation (phase 3): validate and activate approved
 * enrollments, and open payroll periods.
 * Contract: docs/payroll-enrollment-activation.md.
 */
@ApiTags('Payroll Activation')
@ApiBearerAuth('access-token')
@Controller('payroll/activation')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class PayrollActivationController {
  constructor(private readonly activation: PayrollActivationService) {}

  @Get('enrollments')
  @PermissionsAny(ACTIVATE, 'payroll:profiles-read')
  listEnrollments(
    @Req() req: AuthedRequest,
    @Query() query: ActivationEnrollmentQueryDto,
  ) {
    return this.activation.listEnrollments(req.user, query);
  }

  // Declared before `enrollments/:id` routes so "validate-all" is not an id.
  @Post('enrollments/validate-all')
  @Permissions(ACTIVATE)
  validateAll(
    @Req() req: AuthedRequest,
    @Body() dto: ValidateAllEnrollmentsDto,
  ) {
    return this.activation.validateAll(req.user, dto);
  }

  @Get('enrollments/:id')
  @PermissionsAny(ACTIVATE, 'payroll:profiles-read')
  getEnrollment(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.activation.get(req.user, id);
  }

  @Post('enrollments/:id/validate')
  @Permissions(ACTIVATE)
  validate(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.activation.validate(req.user, id);
  }

  @Post('enrollments/:id/activate')
  @Permissions(ACTIVATE)
  activate(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ExpectedVersionDto,
  ) {
    return this.activation.activate(req.user, id, dto.expected_version);
  }

  @Post('enrollments/:id/hold')
  @Permissions(ACTIVATE)
  hold(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: HoldEnrollmentDto,
  ) {
    return this.activation.hold(
      req.user,
      id,
      dto.reason,
      dto.review_on,
      dto.expected_release_on,
    );
  }

  @Post('enrollments/:id/release')
  @Permissions(ACTIVATE)
  release(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.activation.release(req.user, id);
  }

  @Post('enrollments/:id/end')
  @Permissions(ACTIVATE)
  end(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EndEnrollmentDto,
  ) {
    return this.activation.end(req.user, id, dto);
  }

  @Get('periods')
  @PermissionsAny('payroll:periods-read', ACTIVATE)
  listPeriods(
    @Req() req: AuthedRequest,
    @Query() query: ActivationPeriodQueryDto,
  ) {
    return this.activation.listPeriods(req.user, query.calendar_id);
  }

  @Get('periods/:id/readiness')
  @PermissionsAny('payroll:periods-read', ACTIVATE)
  readiness(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.activation.readiness(req.user, id);
  }

  @Post('periods/:id/open')
  @Permissions(ACTIVATE)
  open(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ExpectedVersionDto,
  ) {
    return this.activation.openPeriod(req.user, id, dto.expected_version);
  }
}
