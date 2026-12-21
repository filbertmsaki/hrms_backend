import { IsInt, IsString, MaxLength, Min } from 'class-validator';

export class LinkUnlinkedPersonDto {
  @IsInt()
  @Min(1)
  device_id: number;

  @IsString()
  @MaxLength(100)
  employee_no: string;

  @IsInt()
  @Min(1)
  employee_id: number;
}
