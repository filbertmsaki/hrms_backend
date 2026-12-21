import { PartialType } from '@nestjs/mapped-types';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';
import { CreateAttendancePolicyDto } from './create-attendance-policy.dto';

export class UpdateAttendancePolicyDto extends PartialType(
  CreateAttendancePolicyDto,
) {
  @ApiPropertyOptional({
    description:
      'First day the new values apply. Leave empty or use today to change the record now.',
    example: '2027-01-01',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'effective_on must be a date such as 2027-01-01',
  })
  effective_on?: string;
}
