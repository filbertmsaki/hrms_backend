import { Module } from '@nestjs/common';
import { HrSharedModule } from '../shared/hr-shared.module';
import {
  EmployeeFamilyContactsController,
  FamilyContactPolicyController,
  MyFamilyContactsController,
} from './family-contacts.controller';
import { FamilyContactsService } from './family-contacts.service';

@Module({
  imports: [HrSharedModule],
  controllers: [
    EmployeeFamilyContactsController,
    MyFamilyContactsController,
    FamilyContactPolicyController,
  ],
  providers: [FamilyContactsService],
  exports: [FamilyContactsService],
})
export class FamilyContactsModule {}
