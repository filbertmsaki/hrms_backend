import { Type } from 'class-transformer';
import {
  IsDateString,
  IsDefined,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Base64FileDto } from '../../../files/dtos/base64-file.dto';

/** Metadata an employee may change on a document they uploaded themselves. */
export class UpdateMyEmployeeDocumentDto {
  @IsString()
  @IsOptional()
  @MaxLength(50)
  type?: string;

  @IsString()
  @IsOptional()
  @MaxLength(150)
  title?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  notes?: string;

  /** Stored in the document metadata; an empty string clears it. */
  @IsOptional()
  @ValidateIf((_, value) => value !== '')
  @IsDateString()
  expiry_date?: string;
}

/** New file for a document the employee uploaded; the old file is archived. */
export class ReplaceMyEmployeeDocumentDto {
  @IsDefined()
  @Type(() => Base64FileDto)
  @ValidateNested()
  file: Base64FileDto;
}
