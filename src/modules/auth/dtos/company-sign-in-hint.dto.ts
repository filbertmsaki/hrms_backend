import { IsOptional, Matches, MaxLength } from 'class-validator';

export class CompanySignInHintDto {
  @IsOptional()
  @MaxLength(120)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  company_slug?: string;
}
