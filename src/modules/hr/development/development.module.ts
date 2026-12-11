import { Module } from '@nestjs/common';
import { CompaniesModule } from '../../companies/companies.module';
import { EngagementModule } from '../engagement/engagement.module';
import { HrEvidencePollService } from '../shared/hr-evidence-poll.service';
import { HrSharedModule } from '../shared/hr-shared.module';
import { TrainingModule } from '../training/training.module';
import { DevelopmentController } from './development.controller';
import { DevelopmentOverviewService } from './development-overview.service';
import { GroupTemplatesService } from './group-templates.service';

@Module({
  imports: [CompaniesModule, EngagementModule, HrSharedModule, TrainingModule],
  controllers: [DevelopmentController],
  providers: [
    DevelopmentOverviewService,
    GroupTemplatesService,
    HrEvidencePollService,
  ],
})
export class DevelopmentModule {}
