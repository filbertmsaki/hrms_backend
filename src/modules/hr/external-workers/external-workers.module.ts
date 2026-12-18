import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SecurityModule } from '../../security/security.module';
import { HrDocumentsModule } from '../documents/hr-documents.module';
import { HrSharedModule } from '../shared/hr-shared.module';
import { ExternalWorkerEngagement } from './external-worker.entity';
import { ExternalWorkersController } from './external-workers.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([ExternalWorkerEngagement]),
    HrDocumentsModule,
    HrSharedModule,
    SecurityModule,
  ],
  controllers: [ExternalWorkersController],
})
export class ExternalWorkersModule {}
