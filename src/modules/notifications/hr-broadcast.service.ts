import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { Employee } from '../hr/employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../hr/employees/enums/employment-status.enum';
import { HrAccessService } from '../hr/shared/hr-access.service';
import { SendHrBroadcastDto } from './dto/hr-broadcast.dto';
import { NotificationCategoryEnum } from './enums/notification-category.enum';
import { NotificationChannelEnum } from './enums/notification-channel.enum';
import { NotificationTypeEnum } from './enums/notification-type.enum';
import { NotificationPreference } from './entities/notification-preference.entity';
import { NotificationsService } from './notifications.service';

type BroadcastRecipient = {
  id: number;
  company_user_id: number;
  first_name: string;
  last_name: string;
  employee_no: string;
};

@Injectable()
export class HrBroadcastService {
  constructor(
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    @InjectRepository(NotificationPreference)
    private readonly preferences: Repository<NotificationPreference>,
    private readonly access: HrAccessService,
    private readonly notifications: NotificationsService,
  ) {}

  private async recipientQuery(actor: AuthenticatedUser) {
    const companyId = actor.companyId!;
    const accessibleIds = await this.access.getAccessibleEmployeeIds(actor);
    const query = this.employees
      .createQueryBuilder('employee')
      .innerJoin(
        'employee.company_user',
        'membership',
        'membership.company_id = :companyId AND membership.status = :active',
        { companyId, active: 'active' },
      )
      .innerJoin('membership.user', 'account', 'account.status = :active', {
        active: 'active',
      })
      .where('employee.company_id = :companyId', { companyId })
      .andWhere('employee.employment_status IN (:...employmentStatuses)', {
        employmentStatuses: [
          EmploymentStatusEnum.ACTIVE,
          EmploymentStatusEnum.ONBOARDING,
        ],
      });
    if (accessibleIds !== null) {
      if (!accessibleIds.length) return null;
      query.andWhere('employee.id IN (:...accessibleIds)', { accessibleIds });
    }
    return query;
  }

  private selectRecipients(
    query: NonNullable<
      Awaited<ReturnType<HrBroadcastService['recipientQuery']>>
    >,
  ) {
    return query
      .select('employee.id', 'id')
      .addSelect('employee.company_user_id', 'company_user_id')
      .addSelect('employee.first_name', 'first_name')
      .addSelect('employee.last_name', 'last_name')
      .addSelect('employee.employee_no', 'employee_no');
  }

  async search(actor: AuthenticatedUser, search: string) {
    const term = search.trim();
    if (term.length < 2 || term.length > 100) {
      throw new BadRequestException(
        'Enter 2 to 100 characters to find employees',
      );
    }
    const query = await this.recipientQuery(actor);
    if (!query) return [];
    return this.selectRecipients(query)
      .andWhere(
        '(employee.first_name ILIKE :search OR employee.last_name ILIKE :search OR employee.employee_no ILIKE :search)',
        { search: `%${term}%` },
      )
      .orderBy('employee.first_name', 'ASC')
      .addOrderBy('employee.id', 'ASC')
      .limit(20)
      .getRawMany<BroadcastRecipient>();
  }

  async send(actor: AuthenticatedUser, dto: SendHrBroadcastDto) {
    const title = dto.title.trim();
    const message = dto.message.trim();
    if (!title || !message)
      throw new BadRequestException('Title and message are required');
    const query = await this.recipientQuery(actor);
    if (!query)
      throw new BadRequestException(
        'No authorized employee recipients are available',
      );
    const recipients = await this.selectRecipients(query)
      .andWhere('employee.id IN (:...employeeIds)', {
        employeeIds: dto.employeeIds,
      })
      .getRawMany<BroadcastRecipient>();
    if (recipients.length !== dto.employeeIds.length) {
      throw new BadRequestException(
        'One or more selected employees are unavailable or outside your scope',
      );
    }

    const memberIds = recipients.map((recipient) =>
      Number(recipient.company_user_id),
    );
    const preferences = await this.preferences.find({
      where: {
        companyMembershipId: In(memberIds),
        notificationType: NotificationTypeEnum.GENERAL,
      },
    });
    const byMember = new Map<number, NotificationPreference[]>();
    for (const preference of preferences) {
      const rows = byMember.get(preference.companyMembershipId) ?? [];
      rows.push(preference);
      byMember.set(preference.companyMembershipId, rows);
    }

    let accepted = 0;
    let skipped = 0;
    let failed = 0;
    for (const recipient of recipients) {
      const memberId = Number(recipient.company_user_id);
      const selected = byMember.get(memberId) ?? [];
      const channels = selected.length
        ? [
            ...new Set(
              selected
                .filter((preference) => preference.isEnabled)
                .map((preference) => preference.channel),
            ),
          ]
        : [NotificationChannelEnum.IN_APP];
      if (!channels.length) {
        skipped += 1;
        continue;
      }
      const firstName = recipient.first_name.trim();
      const fullName = [firstName, recipient.last_name.trim()]
        .filter(Boolean)
        .join(' ');
      const hasNameToken =
        message.includes('{{first_name}}') || message.includes('{{full_name}}');
      const personalized = message
        .replaceAll('{{first_name}}', firstName)
        .replaceAll('{{full_name}}', fullName);
      const body = hasNameToken
        ? personalized
        : `Hello ${firstName || 'colleague'},\n\n${personalized}`;
      try {
        const notification = await this.notifications.createAndPush({
          company_id: actor.companyId!,
          sender_company_user_id: actor.companyMembershipId,
          receiver_company_user_id: memberId,
          type: NotificationTypeEnum.GENERAL,
          category: NotificationCategoryEnum.HR,
          title,
          message: body,
          related_module: 'hr',
          action_url: '/dashboard/operations/notifications',
          event_key: 'hr.broadcast',
          recipient_type: 'employee',
          dedupe_key: `hr:broadcast:${dto.requestId}:${memberId}`,
          channels,
        });
        if (notification) accepted += 1;
        else skipped += 1;
      } catch {
        failed += 1;
      }
    }
    return {
      selected: recipients.length,
      accepted,
      skipped,
      failed,
      delivery: 'queued_or_existing',
    };
  }
}
