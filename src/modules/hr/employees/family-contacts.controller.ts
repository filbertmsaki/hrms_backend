import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import {
  FamilyContactDto,
  FamilyContactExceptionDto,
  FamilyContactPolicyDto,
} from './dtos/family-contact.dto';
import { FAMILY_CONTACT_PERMISSIONS as permission } from './family-contact-permissions';
import { FamilyContactsService } from './family-contacts.service';

type AuthRequest = Request & { user: AuthenticatedUser };

@ApiTags('Employee Family & Contacts')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@Controller('employees/:employeeId/family-contacts')
export class EmployeeFamilyContactsController {
  constructor(private readonly contacts: FamilyContactsService) {}

  @Get()
  @Permissions(permission.read)
  list(@Req() req: AuthRequest, @Param('employeeId', ParseIntPipe) id: number) {
    return this.contacts.list(req.user, id);
  }

  @Post()
  @Permissions(permission.create)
  create(
    @Req() req: AuthRequest,
    @Param('employeeId', ParseIntPipe) id: number,
    @Body() data: FamilyContactDto,
  ) {
    if (!data.designations?.length)
      throw new BadRequestException('Select at least one contact designation.');
    return this.contacts.mutate(req.user, id, { action: 'CREATE', data });
  }

  @Patch(':contactId')
  @Permissions(permission.update)
  update(
    @Req() req: AuthRequest,
    @Param('employeeId', ParseIntPipe) id: number,
    @Param('contactId', ParseIntPipe) contactId: number,
    @Body() data: FamilyContactDto,
  ) {
    return this.contacts.mutate(req.user, id, {
      action: 'UPDATE',
      id: contactId,
      data,
    });
  }

  @Delete(':contactId')
  @Permissions(permission.remove)
  remove(
    @Req() req: AuthRequest,
    @Param('employeeId', ParseIntPipe) id: number,
    @Param('contactId', ParseIntPipe) contactId: number,
  ) {
    return this.contacts.mutate(req.user, id, {
      action: 'DELETE',
      id: contactId,
    });
  }

  @Get('history')
  @Permissions(permission.history)
  history(
    @Req() req: AuthRequest,
    @Param('employeeId', ParseIntPipe) id: number,
  ) {
    return this.contacts.history(req.user, id);
  }

  @Post('exception')
  @Permissions(permission.exception)
  exception(
    @Req() req: AuthRequest,
    @Param('employeeId', ParseIntPipe) id: number,
    @Body() data: FamilyContactExceptionDto,
  ) {
    return this.contacts.grantException(req.user, id, data);
  }
}

@ApiTags('My Family & Contacts')
@UseGuards(AuthGuard('jwt'), TenantGuard)
@Controller('me/family-contacts')
export class MyFamilyContactsController {
  constructor(private readonly contacts: FamilyContactsService) {}

  @Get()
  list(@Req() req: AuthRequest) {
    return this.contacts.list(req.user);
  }

  @Post()
  create(@Req() req: AuthRequest, @Body() data: FamilyContactDto) {
    if (!data.designations?.length)
      throw new BadRequestException('Select at least one contact designation.');
    return this.contacts.mutate(req.user, undefined, {
      action: 'CREATE',
      data,
    });
  }

  @Patch(':id')
  update(
    @Req() req: AuthRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: FamilyContactDto,
  ) {
    return this.contacts.mutate(req.user, undefined, {
      action: 'UPDATE',
      id,
      data,
    });
  }

  @Delete(':id')
  remove(@Req() req: AuthRequest, @Param('id', ParseIntPipe) id: number) {
    return this.contacts.mutate(req.user, undefined, { action: 'DELETE', id });
  }
}

@ApiTags('Family & Contacts Policy')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@Controller('hr/family-contact-policy')
export class FamilyContactPolicyController {
  constructor(private readonly contacts: FamilyContactsService) {}

  @Get()
  @Permissions(permission.policy)
  get(@Req() req: AuthRequest) {
    return this.contacts.policy(req.user.companyId!);
  }

  @Patch()
  @Permissions(permission.policy)
  update(@Req() req: AuthRequest, @Body() data: FamilyContactPolicyDto) {
    return this.contacts.updatePolicy(req.user, data);
  }
}
