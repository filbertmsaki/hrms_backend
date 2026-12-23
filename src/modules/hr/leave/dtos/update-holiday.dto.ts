import { OmitType, PartialType } from '@nestjs/mapped-types';
import { IsBoolean, IsOptional } from 'class-validator';
import { CreateHolidayDto } from './create-holiday.dto';

export class UpdateHolidayDto extends PartialType(
  OmitType(CreateHolidayDto, ['import_country_code'] as const),
) {
  /** Clear once the government confirms a moon-based or announced date. */
  @IsOptional()
  @IsBoolean()
  is_provisional?: boolean;
}
