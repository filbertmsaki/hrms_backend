import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

const requestTypes = ['ACCESS', 'CORRECTION', 'ERASURE'] as const;

export class CreateDataRequestDto {
  @IsIn(requestTypes)
  request_type: (typeof requestTypes)[number];

  @IsString()
  @Matches(/\S/)
  @MaxLength(3000)
  description: string;
}

export class LogDataRequestDto extends CreateDataRequestDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(180)
  requester_name: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(250)
  requester_contact: string;
}

export class AssignDataRequestDto {
  @IsInt()
  @Min(1)
  assigned_company_user_id: number;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  due_on: string;
}

export class VerifyDataRequestDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(500)
  verification_reference: string;
}

export class ResolveDataRequestDto {
  @IsIn(['FULFILLED', 'DECLINED'])
  status: 'FULFILLED' | 'DECLINED';

  @IsString()
  @Matches(/\S/)
  @MaxLength(2000)
  requester_message: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  decision_reference?: string;
}
