import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsOptional, Min } from 'class-validator';

import {
  holidayImportCountries,
  type HolidayImportCountry,
} from '../holiday-catalog/holiday-catalog.countries';

export { holidayImportCountries, type HolidayImportCountry };

export class HolidayScopeDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branch_id?: number | null;
}

export class DeleteHolidayDto extends HolidayScopeDto {
  @IsOptional()
  @IsIn([...holidayImportCountries])
  import_country_code?: HolidayImportCountry;

  @IsOptional()
  @IsDateString({ strict: true })
  holiday_date?: string;
}
