import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseIntPipe,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { Repository } from 'typeorm';
import {
  companyPermissionDecision,
  resolveActionEmployeeIds,
} from '../../common/authorization/company-action-authorization';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { CompanyUser } from '../companies/entities/company-user.entity';
import { FilesService } from '../files/files.service';
import { Employee } from '../hr/employees/entities/employee.entity';
import { HrAccessService } from '../hr/shared/hr-access.service';

const mediaTypes: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

@Controller('profile-photos')
@UseGuards(TenantGuard)
export class ProfilePhotosController {
  constructor(
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    @InjectRepository(CompanyUser)
    private readonly memberships: Repository<CompanyUser>,
    private readonly files: FilesService,
    private readonly hrAccess: HrAccessService,
  ) {}

  @Get(':companyId/:filename')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async read(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('companyId', ParseIntPipe) companyId: number,
    @Param('filename') filename: string,
  ) {
    const actor = req.user;
    const match =
      /^(employee|user)-(\d+)(?:-[a-z0-9_.-]{1,180})?\.(jpe?g|webp|png|gif)$/i.exec(
        filename,
      );
    const ownerId = Number(match?.[2]);
    if (
      !match ||
      actor.companyId !== companyId ||
      !actor.companyMembershipId ||
      !Number.isSafeInteger(ownerId)
    ) {
      throw new NotFoundException('Profile photo not found');
    }
    const path = `/uploads/profile-photos/company-${companyId}/${filename}`;
    if (match[1] === 'employee') {
      const employee = await this.employees.findOneBy({
        id: ownerId,
        company_id: companyId,
        profile_photo_url: path,
      });
      if (!employee) throw new NotFoundException('Profile photo not found');
      if (employee.id !== actor.employeeId)
        await this.assertEmployeePhotoAccess(actor, employee.id);
    } else {
      const membership = await this.memberships.findOne({
        where: {
          user_id: ownerId,
          company_id: companyId,
          status: 'active',
          profile_photo_url: path,
        },
        relations: { employee: true },
      });
      if (!membership) throw new NotFoundException('Profile photo not found');
      if (membership.id !== actor.companyMembershipId) {
        if (membership.employee)
          await this.assertEmployeePhotoAccess(actor, membership.employee.id);
        else
          companyPermissionDecision(actor, [['company_users:read']], 'company');
      }
    }
    const buffer = await this.files.readManagedFile(path);
    if (!buffer) throw new NotFoundException('Profile photo not found');
    return new StreamableFile(buffer, {
      type: mediaTypes[match[3].toLowerCase()],
    });
  }

  private async assertEmployeePhotoAccess(
    actor: AuthenticatedUser,
    employeeId: number,
  ) {
    const features = actor.companyModules?.features;
    if (
      features?.employees === false ||
      features?.['employees.employees'] === false
    ) {
      throw new NotFoundException('Profile photo not found');
    }
    const decision = companyPermissionDecision(
      actor,
      [['employees:read', 'manager_team:read', 'company_users:read']],
      'employee',
    );
    const accessible = await resolveActionEmployeeIds(
      actor,
      decision,
      (scoped) => this.hrAccess.getAccessibleEmployeeIds(scoped),
    );
    if (accessible !== null && !accessible.includes(employeeId))
      throw new NotFoundException('Profile photo not found');
  }
}
