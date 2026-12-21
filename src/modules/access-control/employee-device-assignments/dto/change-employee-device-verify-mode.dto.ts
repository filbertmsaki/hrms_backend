import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString } from 'class-validator';
import { SELECTABLE_USER_VERIFY_MODES } from '../../../hikvision/helpers/user-verify-mode.helper';

export class ChangeEmployeeDeviceVerifyModeDto {
  @ApiProperty({ enum: SELECTABLE_USER_VERIFY_MODES, example: 'cardOrFpOrPw' })
  @IsString()
  @IsIn(SELECTABLE_USER_VERIFY_MODES)
  user_verify_mode!: string;
}
