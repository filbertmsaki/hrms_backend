import { Body, Controller, Headers, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  IsIn,
  IsInt,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { NotificationDeliveryEvidenceService } from './notification-delivery-evidence.service';
import { Public } from '../../common/decorators/public.decorator';

class ProviderReceiptDto {
  @IsInt()
  @Min(1)
  companyId: number;

  @IsString()
  @MinLength(1)
  @MaxLength(160)
  eventId: string;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  reference: string;

  @IsIn(['DELIVERED', 'PERMANENT_FAILURE'])
  status: 'DELIVERED' | 'PERMANENT_FAILURE';
}

@Controller('notifications/provider-receipts')
export class NotificationProviderReceiptsController {
  constructor(private readonly evidence: NotificationDeliveryEvidenceService) {}

  @Post(':provider')
  @Public() // The receipt service authenticates the provider's signature.
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  receipt(
    @Param('provider') provider: string,
    @Headers('x-hrms-receipt-timestamp') timestamp: string | undefined,
    @Headers('x-hrms-receipt-signature') signature: string | undefined,
    @Body() dto: ProviderReceiptDto,
  ) {
    return this.evidence.acceptReceipt(provider, timestamp, signature, dto);
  }
}
