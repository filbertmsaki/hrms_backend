import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsObject, IsOptional } from 'class-validator';

export class UpdateCompanyModulesDto {
  @ApiPropertyOptional({ example: true })
  @IsBoolean()
  @IsOptional()
  roles?: boolean;

  @ApiPropertyOptional({ example: false })
  @IsBoolean()
  @IsOptional()
  permissions?: boolean;

  @ApiPropertyOptional({
    example: { payroll: true, 'payroll.payroll-runs': false },
  })
  @IsObject()
  @IsOptional()
  features?: Record<string, boolean>;
}
