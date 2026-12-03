import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  IsDateString,
  IsInt,
  IsOptional,
  IsIn,
  Matches,
  IsString,
  MaxLength,
  Min,
  Max,
  ValidateNested,
} from 'class-validator';

import {
  HolidayScopeDto,
  holidayImportCountries,
  type HolidayImportCountry,
} from './holiday-scope.dto';

export class CreateHolidayDto extends HolidayScopeDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  name: string;

  @IsDateString()
  holiday_date: string;

  @Type(() => Boolean)
  @IsBoolean()
  @IsOptional()
  is_recurring?: boolean;

  @IsOptional()
  @IsIn([...holidayImportCountries])
  import_country_code?: HolidayImportCountry;
}

class ReviewedHolidayDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  name: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  holiday_date: string;
}

export class ImportReviewedHolidaysDto {
  @IsIn([...holidayImportCountries])
  country: HolidayImportCountry;

  @IsInt()
  @Min(1970)
  @Max(2100)
  year: number;

  @IsString()
  @Matches(/\S/)
  @MaxLength(500)
  approval_reference: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @Type(() => ReviewedHolidayDto)
  @ValidateNested({ each: true })
  holidays: ReviewedHolidayDto[];
}
