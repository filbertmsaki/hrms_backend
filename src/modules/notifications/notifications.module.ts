import { NotificationCompanyChannelSetting } from './entities/notification-company-channel-setting.entity';
import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { StringValue } from 'ms';
import { PostgresAdvisoryLockService } from '../../common/database/postgres-advisory-lock.service';
import { TokenBlacklistModule } from '../auth/token-blacklist.module';
import { AuthSessionsModule } from '../auth/auth-sessions.module';
import { CompanyUser } from '../companies/entities/company-user.entity';
import { MailModule } from '../mail/mail.module';
import { SmsModule } from '../sms/sms.module';
import { User } from '../users/entities/user.entity';
import { AppNotification } from './entities/app-notification.entity';
import { NotificationDelivery } from './entities/notification-delivery.entity';
import { NotificationChannelGlobalSetting } from './entities/notification-channel-global-setting.entity';
import { NotificationChannelRegistry } from './entities/notification-channel-registry.entity';
import { NotificationMailLog } from './entities/notification-mail-log.entity';
import { NotificationOutboxEvent } from './entities/notification-outbox-event.entity';
import { NotificationPreference } from './entities/notification-preference.entity';
import { NotificationRule } from './entities/notification-rule.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { PushDevice } from './entities/push-device.entity';
import { PushReceipt } from './entities/push-receipt.entity';
import { PushNotificationService } from './push-notification.service';
import { WebPushSubscription } from './entities/web-push-subscription.entity';
import { WebPushService } from './web-push.service';
import { NotificationConfigurationService } from './notification-configuration.service';
import { NotificationDeliveryDispatcherService } from './notification-delivery-dispatcher.service';
import { NotificationProcessor } from './notification.processor';
import { NotificationQueueService } from './notification-queue.service';
import { NotificationQueuedTaskRunnerService } from './notification-queued-task-runner.service';
import { NOTIFICATION_QUEUE } from './notification-job.constants';
import { NotificationOrchestratorService } from './notification-orchestrator.service';
import { NotificationChannelManagementService } from './notification-channel-management.service';
import { NotificationPreferencesService } from './notification-preferences.service';
import { NotificationsController } from './notifications.controller';
import { HrBroadcastController } from './hr-broadcast.controller';
import { HrBroadcastService } from './hr-broadcast.service';
import { Employee } from '../hr/employees/entities/employee.entity';
import { NotificationsGateway } from './notifications.gateway';
import { NotificationsService } from './notifications.service';
import { ConditionalBullModule } from '../../infrastructure/queues/conditional-bull.module';
import { Company } from '../companies/entities/company.entity';
import { NotificationAutomationController } from './automation/notification-automation.controller';
import { NotificationAutomationService } from './automation/notification-automation.service';
import { NotificationAutomationSettingsService } from './automation/notification-automation-settings.service';
import { NotificationAudiencesService } from './automation/notification-audiences.service';
import { NotificationBirthdaysService } from './automation/notification-birthdays.service';
import { NotificationSourcesService } from './automation/notification-sources.service';
import { NotificationEligibilityService } from './automation/notification-eligibility.service';
import { NotificationDeliveryEvidenceService } from './notification-delivery-evidence.service';
import { NotificationProviderReceiptsController } from './notification-provider-receipts.controller';
import { NotificationGroupsController } from './automation/notification-groups.controller';
import { CompanySmtpModule } from '../scheduled-reporting/company-smtp.module';
import { HrSharedModule } from '../hr/shared/hr-shared.module';
import { NotificationReportService } from './automation/notification-report.service';
import { NotificationQueueMonitorService } from './automation/notification-queue-monitor.service';
import { FilesModule } from '../files/files.module';
import { NotificationEmployeeAttachmentsService } from './notification-employee-attachments.service';
import { NotificationBroadcastController } from './notification-broadcast.controller';
import { NotificationBroadcastService } from './notification-broadcast.service';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      AppNotification,
      Company,
      CompanyUser,
      User,
      NotificationChannelGlobalSetting,
      NotificationChannelRegistry,
      NotificationCompanyChannelSetting,
      NotificationDelivery,
      NotificationMailLog,
      NotificationOutboxEvent,
      NotificationPreference,
      Employee,
      NotificationRule,
      NotificationTemplate,
      PushDevice,
      PushReceipt,
      WebPushSubscription,
    ]),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
        signOptions: {
          expiresIn: (configService.get<string>('JWT_ACCESS_EXPIRATION') ??
            '20m') as StringValue,
        },
      }),
    }),
    ConditionalBullModule.registerQueue(NOTIFICATION_QUEUE),
    TokenBlacklistModule,
    AuthSessionsModule,
    MailModule,
    CompanySmtpModule,
    HrSharedModule,
    FilesModule,
    SmsModule,
  ],
  controllers: [
    NotificationsController,
    HrBroadcastController,
    NotificationBroadcastController,
    NotificationAutomationController,
    NotificationProviderReceiptsController,
    NotificationGroupsController,
  ],
  providers: [
    NotificationsGateway,
    NotificationBroadcastService,
    NotificationsService,
    HrBroadcastService,
    NotificationOrchestratorService,
    NotificationConfigurationService,
    NotificationChannelManagementService,
    NotificationPreferencesService,
    NotificationDeliveryDispatcherService,
    PushNotificationService,
    WebPushService,
    NotificationQueuedTaskRunnerService,
    NotificationQueueService,
    NotificationProcessor,
    NotificationAutomationService,
    NotificationAutomationSettingsService,
    NotificationAudiencesService,
    NotificationBirthdaysService,
    NotificationSourcesService,
    NotificationEligibilityService,
    NotificationDeliveryEvidenceService,
    NotificationReportService,
    NotificationQueueMonitorService,
    NotificationEmployeeAttachmentsService,
    PostgresAdvisoryLockService,
  ],
  exports: [
    NotificationsService,
    NotificationOrchestratorService,
    NotificationConfigurationService,
    NotificationChannelManagementService,
    NotificationPreferencesService,
    PushNotificationService,
    WebPushService,
    NotificationQueueService,
    NotificationAutomationSettingsService,
  ],
})
export class NotificationsModule {}
