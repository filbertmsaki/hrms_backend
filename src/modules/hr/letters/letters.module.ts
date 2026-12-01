import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FilesModule } from '../../files/files.module';
import { MailModule } from '../../mail/mail.module';
import { Company } from '../../companies/entities/company.entity';
import { Document } from '../documents/entities/document.entity';
import { Employee } from '../employees/entities/employee.entity';
import { EmployeeCompensationVersion } from '../employee-movements/entities/employee-compensation-version.entity';
import { RecruitmentCandidate } from '../recruitment/entities/recruitment-candidate.entity';
import { RecruitmentRequest } from '../recruitment/entities/recruitment-request.entity';
import { Position } from '../positions/entities/position.entity';
import { Department } from '../departments/entities/department.entity';
import { EmploymentLetterTemplate } from '../contracts/entities/employment-letter-template.entity';
import { EmploymentLettersController } from '../contracts/employment-letters.controller';
import { EmploymentLettersService } from '../contracts/employment-letters.service';
import { HrSharedModule } from '../shared/hr-shared.module';
import { EmployeeLettersService } from './employee-letters.service';
import { EmployeeLetter } from './entities/employee-letter.entity';
import { EmployeeLetterEvent } from './entities/employee-letter-event.entity';
import { LetterReferenceSequence } from './entities/letter-reference-sequence.entity';
import { LetterTemplate } from './entities/letter-template.entity';
import { LetterTemplateVersion } from './entities/letter-template-version.entity';
import { LetterPdfService } from './letter-pdf.service';
import { LetterPlaceholdersService } from './letter-placeholders.service';
import { LetterTemplatesService } from './letter-templates.service';
import { LetterVerificationService } from './letter-verification.service';
import {
  EmployeeLettersController,
  LetterTemplatesController,
  LetterVerificationController,
} from './letters.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      LetterTemplate,
      LetterTemplateVersion,
      EmployeeLetter,
      EmployeeLetterEvent,
      LetterReferenceSequence,
      Document,
      EmploymentLetterTemplate,
      RecruitmentCandidate,
      RecruitmentRequest,
      Employee,
      EmployeeCompensationVersion,
      Company,
      Position,
      Department,
    ]),
    HrSharedModule,
    FilesModule,
    MailModule,
  ],
  // Static routes first: "letters/templates" and "letters/verification" must
  // be registered before "letters/:id".
  controllers: [
    LetterVerificationController,
    LetterTemplatesController,
    EmployeeLettersController,
    EmploymentLettersController,
  ],
  providers: [
    LetterPlaceholdersService,
    LetterTemplatesService,
    LetterPdfService,
    LetterVerificationService,
    EmployeeLettersService,
    EmploymentLettersService,
  ],
  exports: [
    EmployeeLettersService,
    LetterTemplatesService,
    EmploymentLettersService,
  ],
})
export class LettersModule {}
