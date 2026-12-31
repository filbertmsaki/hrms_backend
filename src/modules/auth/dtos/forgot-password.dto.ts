import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty } from 'class-validator';
import { CompanySignInHintDto } from './company-sign-in-hint.dto';

export class ForgotPasswordDto extends CompanySignInHintDto {
  @ApiProperty({
    description: 'Email address associated with the account.',
    example: 'amina.moshi@acme.co.tz',
  })
  @IsEmail()
  @IsNotEmpty()
  email: string;
}
