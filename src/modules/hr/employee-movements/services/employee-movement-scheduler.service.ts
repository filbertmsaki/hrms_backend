import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { PostgresAdvisoryLockService } from '../../../../common/database/postgres-advisory-lock.service';
import { Employee } from '../../employees/entities/employee.entity';
import { ActionItemsService } from '../../action-inbox/action-items.service';
import { ActionItemTypeEnum } from '../../action-inbox/enums/action-item-type.enum';
import { payrollBusinessDate } from '../../payroll/services/payroll-setup.helpers';
import { addDaysToDateOnly } from '../../shared/hr.utils';
import { EmployeeMovement } from '../entities/employee-movement.entity';
import { EmployeeMovementStatusEnum } from '../enums/employee-movement-status.enum';
import { EmployeeMovementsService } from '../employee-movements.service';

const EMPLOYEE_MOVEMENTS_SCHEDULER_LOCK_KEY = 'employee-movements:scheduler';

@Injectable()
export class EmployeeMovementSchedulerService {
  private readonly logger = new Logger(EmployeeMovementSchedulerService.name);

  constructor(
    @InjectRepository(EmployeeMovement)
    private readonly movementRepository: Repository<EmployeeMovement>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    private readonly configService: ConfigService,
    private readonly actionItemsService: ActionItemsService,
    private readonly advisoryLockService: PostgresAdvisoryLockService,
    private readonly employeeMovementsService: EmployeeMovementsService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_6AM, { timeZone: 'Africa/Dar_es_Salaam' })
  async run(): Promise<void> {
    const { acquired } = await this.advisoryLockService.runWithLock(
      EMPLOYEE_MOVEMENTS_SCHEDULER_LOCK_KEY,
      async () => {
        this.logger.log(
          'Running employee movement auto-apply and approval reminder check',
        );
        await this.autoApplyDueMovements();
        await this.sendApprovalReminders();
      },
    );

    if (!acquired) {
      this.logger.log(
        'Skipped employee movement scheduler run: another worker holds the lock',
      );
    }
  }

  private async autoApplyDueMovements(): Promise<void> {
    const today = payrollBusinessDate();

    const movements = await this.movementRepository
      .createQueryBuilder('movement')
      .where('movement.status = :status', {
        status: EmployeeMovementStatusEnum.SCHEDULED,
      })
      .andWhere('movement.effective_date <= :today', { today })
      .getMany();

    for (const movement of movements) {
      try {
        await this.employeeMovementsService.applyScheduled(
          movement.companyId,
          movement.id,
        );
      } catch (error) {
        this.logger.error(
          `Failed to auto-apply employee movement ${movement.id}: ${
            error instanceof Error ? error.message : error
          }`,
        );
      }
    }
  }

  @Cron('40 7 * * *', { timeZone: 'Africa/Dar_es_Salaam' })
  async remindTemporaryReturns() {
    await this.advisoryLockService.runWithLock(
      'employee-movements:return-reminders',
      async () => {
        const today = payrollBusinessDate();
        const cases = await this.movementRepository
          .createQueryBuilder('movement')
          .where('movement.status = :status', {
            status: EmployeeMovementStatusEnum.APPLIED,
          })
          .andWhere(
            'movement.temporary_end_date BETWEEN :today AND :upcoming',
            { today, upcoming: addDaysToDateOnly(today, 7) },
          )
          .andWhere(
            `NOT EXISTS (SELECT 1 FROM employee_movements child WHERE child.company_id = movement.company_id
          AND child.reverses_movement_id = movement.id AND child.status IN ('APPROVED','SCHEDULED','APPLYING','APPLIED'))`,
          )
          .getMany();
        for (const movement of cases) {
          if (!movement.requestedByCompanyUserId) continue;
          try {
            await this.actionItemsService.upsertOpen({
              companyId: movement.companyId,
              assigneeCompanyUserId: movement.requestedByCompanyUserId,
              actionType: ActionItemTypeEnum.REMINDER,
              sourceModule: 'employee_movements',
              sourceEntityType: 'EMPLOYEE_MOVEMENT',
              sourceEntityId: movement.id,
              sourceKey: `employee_movements:return:${movement.id}:${movement.temporaryEndDate}`,
              title: 'Temporary assignment return needs review',
              description: `Review restoration for movement ${movement.movementNo}.`,
              actionUrl: '/dashboard/movements/cases',
            });
          } catch (error) {
            this.logger.warn(
              `Temporary return reminder failed for movement ${movement.id}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      },
    );
  }

  private getApprovalReminderDays(): number {
    return (
      this.configService.get<number>('MOVEMENT_APPROVAL_REMINDER_DAYS') ?? 3
    );
  }

  private async sendApprovalReminders(): Promise<void> {
    const reminderDays = this.getApprovalReminderDays();
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - reminderDays);
    const today = payrollBusinessDate();

    const movements = await this.movementRepository
      .createQueryBuilder('movement')
      .innerJoinAndSelect('movement.employee', 'employee')
      .where('movement.status = :status', {
        status: EmployeeMovementStatusEnum.PENDING_APPROVAL,
      })
      .andWhere('movement.submitted_at <= :cutoff', { cutoff })
      .getMany();

    for (const movement of movements) {
      try {
        await this.sendApprovalReminderFor(movement, today);
      } catch (error) {
        this.logger.error(
          `Failed to send approval reminder for employee movement ${movement.id}: ${
            error instanceof Error ? error.message : error
          }`,
        );
      }
    }
  }

  private async sendApprovalReminderFor(
    movement: EmployeeMovement,
    today: string,
  ): Promise<void> {
    if (!movement.employee?.reports_to) {
      return;
    }

    const managerEmployee = await this.employeeRepository.findOne({
      where: { id: movement.employee.reports_to },
    });

    if (!managerEmployee?.company_user_id) {
      return;
    }

    await this.actionItemsService.upsertOpen({
      companyId: movement.companyId,
      assigneeCompanyUserId: managerEmployee.company_user_id,
      assigneeEmployeeId: managerEmployee.id,
      actionType: ActionItemTypeEnum.REMINDER,
      sourceModule: 'employee_movements',
      sourceEntityType: 'EMPLOYEE_MOVEMENT',
      sourceEntityId: movement.id,
      sourceKey: `employee_movements:approval-reminder:${movement.id}:${today}`,
      title: `Employee movement ${movement.movementNo} awaiting your approval`,
      actionUrl: `/employee-movements/${movement.id}`,
    });
  }
}
