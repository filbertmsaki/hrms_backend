import { Module } from '@nestjs/common';
import { CompaniesModule } from '../companies/companies.module';
import {
  DataProtectionController,
  PublicPoliciesAdminController,
  PublicPoliciesController,
} from './data-governance.controller';
import { DataProtectionService } from './data-protection.service';
import { PublicPoliciesService } from './public-policies.service';

@Module({
  imports: [CompaniesModule],
  controllers: [
    DataProtectionController,
    PublicPoliciesController,
    PublicPoliciesAdminController,
  ],
  providers: [DataProtectionService, PublicPoliciesService],
})
export class DataGovernanceModule {}
