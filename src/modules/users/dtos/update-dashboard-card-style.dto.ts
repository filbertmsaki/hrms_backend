import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class UpdateDashboardCardStyleDto {
  @ApiProperty({
    enum: [
      'alliance-navy',
      'alliance-royal',
      'alliance-red',
      'alliance-gold',
      'alliance-cloud',
      'alliance-blue',
      'tomato',
      'ocean',
      'forest',
      'plum',
      'coral',
      'midnight',
      'berry',
      'neutral',
      'white',
    ],
  })
  @IsString()
  @IsNotEmpty()
  @IsIn([
    'alliance-navy',
    'alliance-royal',
    'alliance-red',
    'alliance-gold',
    'alliance-cloud',
    'alliance-blue',
    'tomato',
    'ocean',
    'forest',
    'plum',
    'coral',
    'midnight',
    'berry',
    'neutral',
    'white',
  ])
  palette: string;

  @ApiProperty({
    enum: ['none', 'orbit', 'waves', 'confetti', 'arches', 'sprigs'],
  })
  @IsString()
  @IsNotEmpty()
  @IsIn(['none', 'orbit', 'waves', 'confetti', 'arches', 'sprigs'])
  artwork: string;

  @ApiProperty({ enum: ['classic', 'split', 'minimal'], required: false })
  @IsOptional()
  @IsIn(['classic', 'split', 'minimal'])
  layout?: 'classic' | 'split' | 'minimal';

  @ApiProperty({
    enum: ['reference', 'aurora', 'geometric', 'glow', 'lavender', 'original'],
    required: false,
  })
  @IsOptional()
  @IsIn(['reference', 'aurora', 'geometric', 'glow', 'lavender', 'original'])
  background?:
    | 'reference'
    | 'aurora'
    | 'geometric'
    | 'glow'
    | 'lavender'
    | 'original';
}
