import { Module } from '@nestjs/common';
import { HrSharedModule } from '../shared/hr-shared.module';
import { PayrollModule } from '../payroll/payroll.module';
import { EngagementController } from './engagement.controller';
import { EngagementService } from './engagement.service';
import { CompaniesModule } from '../../companies/companies.module';
import { PostgresAdvisoryLockService } from '../../../common/database/postgres-advisory-lock.service';
import { RewardHandoffService } from './reward-handoff.service';

@Module({
  imports: [HrSharedModule, PayrollModule, CompaniesModule],
  exports: [EngagementService],
  controllers: [EngagementController],
  providers: [
    EngagementService,
    RewardHandoffService,
    PostgresAdvisoryLockService,
  ],
})
export class EngagementModule {}
