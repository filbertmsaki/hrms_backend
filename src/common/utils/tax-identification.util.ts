export function taxIdentificationDigits(value?: string | null): string | null {
  if (!value || !/^[0-9\s-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, '');
  return digits.length === 9 ? digits : null;
}
