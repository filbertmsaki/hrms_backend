import { BadRequestException } from '@nestjs/common';
import { maskAccountNumber } from '../../../common/crypto/field-encryption';

export function maskEmployeeNumber(value: string): string {
  const characters = value.replace(/[^a-z0-9]/gi, '');
  return '••••' + (characters.length > 4 ? characters.slice(-4) : '');
}

export function updatedEmployeeNumber(value: string, current?: string): string {
  const trimmed = value.trim();
  if (!/[•*]/.test(trimmed)) return trimmed;
  if (
    current !== undefined &&
    (maskEmployeeNumber(current) === trimmed ||
      maskAccountNumber(current) === trimmed)
  )
    return current;
  throw new BadRequestException(
    'Enter the complete number or leave it unchanged.',
  );
}
