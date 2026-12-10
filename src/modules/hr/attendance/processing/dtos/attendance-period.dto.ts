import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class AttendancePeriodDatesDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  start_date: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  end_date: string;
}

export class AttendancePeriodTransitionDto {
  @IsIn(['review', 'approve', 'lock', 'reopen'])
  action: 'review' | 'approve' | 'lock' | 'reopen';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}
