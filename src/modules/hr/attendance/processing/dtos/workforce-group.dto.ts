import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateWorkforceGroupDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name: string;
}

export class AddWorkforceGroupMembershipDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  employee_id: number;

  @IsDateString({ strict: true })
  effective_from: string;

  @IsOptional()
  @IsDateString({ strict: true })
  effective_to?: string;
}

export class EndWorkforceGroupMembershipDto {
  @IsDateString({ strict: true })
  effective_to: string;
}
