import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import { EmployeeDeviceUserSettingsDto } from './employee-device-user-settings.dto';

export class UpdateEmployeeDeviceUserDto extends EmployeeDeviceUserSettingsDto {
  @ApiPropertyOptional()
  @Type(() => Boolean)
  @IsBoolean()
  @IsOptional()
  sync_now?: boolean;

  @ApiPropertyOptional({
    description: 'Link a previously imported reader user',
  })
  @IsBoolean()
  @IsOptional()
  link_existing?: boolean;

  @ApiPropertyOptional({
    description: 'Include the employee’s existing groups on this reader',
  })
  @IsBoolean()
  @IsOptional()
  include_existing_groups?: boolean;
}
