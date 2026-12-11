import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ReportSmtpConfiguration } from './entities/report-smtp-configuration.entity';
import { ReportSmtpService } from './services/report-smtp.service';

@Module({
  imports: [TypeOrmModule.forFeature([ReportSmtpConfiguration])],
  providers: [ReportSmtpService],
  exports: [ReportSmtpService],
})
export class CompanySmtpModule {}
