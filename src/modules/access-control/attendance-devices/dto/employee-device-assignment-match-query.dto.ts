import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class EmployeeDeviceAssignmentMatchQueryDto {
  @ApiProperty({ example: 12, description: 'Attendance device ID' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  deviceId: number;

  @ApiProperty({ example: 34, description: 'Employee ID' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  employeeId: number;

  @ApiPropertyOptional({
    example: '00000072',
    description: 'Exact device user number',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  deviceEmployeeNo?: string;
}
