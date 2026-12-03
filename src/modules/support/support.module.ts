import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MailModule } from '../mail/mail.module';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';

@Module({
  imports: [MailModule, ConfigModule],
  controllers: [SupportController],
  providers: [SupportService],
})
export class SupportModule {}
