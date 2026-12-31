import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsStrongPassword } from 'class-validator';

export class ChangePasswordDto {
  @ApiProperty({
    description: 'Current password for verification.',
    example: 'OldP@ssw0rd#2025',
  })
  @IsNotEmpty()
  old_password: string;

  @ApiProperty({
    description:
      'New password: at least 8 characters with an uppercase letter, a lowercase letter, a number and a special character (the same rule as password reset).',
    example: 'NewP@ssw0rd#2026',
    minLength: 8,
  })
  @IsString()
  @IsNotEmpty()
  @IsStrongPassword(
    {
      minLength: 8,
      minLowercase: 1,
      minUppercase: 1,
      minNumbers: 1,
      minSymbols: 1,
    },
    {
      message:
        'Password must be at least 8 characters long and contain at least ' +
        'one uppercase letter, one lowercase letter, one number, and one special character.',
    },
  )
  new_password: string;
}
