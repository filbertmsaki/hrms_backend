import { Module } from '@nestjs/common';
import { PostgresAdvisoryLockService } from '../../../common/database/postgres-advisory-lock.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AttendanceProcessingModule } from '../attendance/processing/attendance-processing.module';
import { HrSharedModule } from '../shared/hr-shared.module';
import { TrainingController } from './training.controller';
import {
  TrainingBudget,
  TrainingCertificate,
  TrainingEvent,
  TrainingParticipant,
  TrainingProgram,
  TrainingProvider,
  TrainingSession,
} from './training.entity';
import { TrainingService } from './training.service';
import { TrainingRemindersService } from './training-reminders.service';
import { ActionInboxModule } from '../action-inbox/action-inbox.module';
import { TrainingActionQueueService } from './training-action-queue.service';

@Module({
  imports: [
    HrSharedModule,
    AttendanceProcessingModule,
    ActionInboxModule,
    TypeOrmModule.forFeature([
      TrainingBudget,
      TrainingCertificate,
      TrainingEvent,
      TrainingParticipant,
      TrainingProgram,
      TrainingProvider,
      TrainingSession,
    ]),
  ],
  controllers: [TrainingController],
  exports: [TrainingService],
  providers: [
    TrainingService,
    TrainingRemindersService,
    TrainingActionQueueService,
    PostgresAdvisoryLockService,
  ],
})
export class TrainingModule {}
