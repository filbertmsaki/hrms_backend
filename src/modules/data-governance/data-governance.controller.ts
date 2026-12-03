import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { PlatformGuard } from '../../common/guards/platform.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import {
  AssignDataRequestDto,
  CreateDataRequestDto,
  LogDataRequestDto,
  ResolveDataRequestDto,
  VerifyDataRequestDto,
} from './data-protection.dto';
import { DataProtectionService } from './data-protection.service';
import {
  policyKind,
  PublicPoliciesService,
  PublishPolicyDto,
  SavePolicyDraftDto,
} from './public-policies.service';

type Session = Request & { user: AuthenticatedUser };

@Controller('data-protection/requests')
@UseGuards(AuthGuard('jwt'), TenantGuard)
export class DataProtectionController {
  constructor(private readonly service: DataProtectionService) {}

  @Get('mine')
  mine(@Req() session: Session) {
    return this.service.listMine(session.user);
  }
  @Post('mine')
  open(@Req() session: Session, @Body() dto: CreateDataRequestDto) {
    return this.service.openMine(session.user, dto);
  }

  @Get()
  @UseGuards(PermissionsGuard)
  @Permissions('privacy_requests:manage')
  list(
    @Req() session: Session,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
  ) {
    return this.service.listCases(
      session.user,
      Math.max(1, Math.min(100000, page)),
    );
  }
  @Post('external')
  @UseGuards(PermissionsGuard)
  @Permissions('privacy_requests:manage')
  logExternal(@Req() session: Session, @Body() dto: LogDataRequestDto) {
    return this.service.logExternal(session.user, dto);
  }
  @Get('officers')
  @UseGuards(PermissionsGuard)
  @Permissions('privacy_requests:manage')
  officers(@Req() session: Session) {
    return this.service.listOfficers(session.user);
  }

  @Get(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('privacy_requests:manage')
  get(@Req() session: Session, @Param('id', ParseIntPipe) id: number) {
    return this.service.getCase(session.user, id);
  }
  @Patch(':id/assignment')
  @UseGuards(PermissionsGuard)
  @Permissions('privacy_requests:manage')
  assign(
    @Req() session: Session,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AssignDataRequestDto,
  ) {
    return this.service.assign(session.user, id, dto);
  }
  @Post(':id/verify')
  @UseGuards(PermissionsGuard)
  @Permissions('privacy_requests:manage')
  verify(
    @Req() session: Session,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VerifyDataRequestDto,
  ) {
    return this.service.verify(session.user, id, dto);
  }
  @Post(':id/resolve')
  @UseGuards(PermissionsGuard)
  @Permissions('privacy_requests:manage')
  resolve(
    @Req() session: Session,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResolveDataRequestDto,
  ) {
    return this.service.resolve(session.user, id, dto);
  }
}

@Controller('public-policies')
@Public()
export class PublicPoliciesController {
  constructor(private readonly policies: PublicPoliciesService) {}

  @Get('published/:kind')
  published(@Param('kind') kind: string) {
    return this.policies.published(policyKind(kind));
  }
}

@Controller('platform/public-policies')
@UseGuards(AuthGuard('jwt'), PlatformGuard, PermissionsGuard)
@Permissions('companies:update')
export class PublicPoliciesAdminController {
  constructor(private readonly policies: PublicPoliciesService) {}

  @Get(':kind')
  workspace(@Param('kind') kind: string) {
    return this.policies.workspace(policyKind(kind));
  }
  @Patch(':kind/draft')
  save(
    @Req() session: Session,
    @Param('kind') kind: string,
    @Body() dto: SavePolicyDraftDto,
  ) {
    return this.policies.save(policyKind(kind), session.user.id, dto);
  }
  @Post(':kind/publish')
  publish(
    @Req() session: Session,
    @Param('kind') kind: string,
    @Body() dto: PublishPolicyDto,
  ) {
    return this.policies.publish(policyKind(kind), session.user.id, dto);
  }
}
