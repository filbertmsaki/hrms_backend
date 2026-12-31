/**
 * Countries the holiday catalog can load. `googleCalendarId` is Google's
 * public holiday calendar for that country; the offline fallback uses the
 * same ISO code with the date-holidays package.
 */
export const HOLIDAY_CATALOG_COUNTRIES = [
  { code: 'TZ', name: 'Tanzania', google: 'en.tz' },
  { code: 'KE', name: 'Kenya', google: 'en.ke' },
  { code: 'UG', name: 'Uganda', google: 'en.ug' },
  { code: 'RW', name: 'Rwanda', google: 'en.rw' },
  { code: 'BI', name: 'Burundi', google: 'en.bi' },
  { code: 'CD', name: 'DR Congo', google: 'en.cd' },
  { code: 'ZM', name: 'Zambia', google: 'en.zm' },
  { code: 'MW', name: 'Malawi', google: 'en.mw' },
  { code: 'MZ', name: 'Mozambique', google: 'en.mz' },
  { code: 'ET', name: 'Ethiopia', google: 'en.et' },
  { code: 'SS', name: 'South Sudan', google: 'en.ss' },
] as const;

export type HolidayImportCountry =
  (typeof HOLIDAY_CATALOG_COUNTRIES)[number]['code'];

export const holidayImportCountries: readonly HolidayImportCountry[] =
  HOLIDAY_CATALOG_COUNTRIES.map((country) => country.code);

export function holidayCatalogCountry(code: string) {
  return HOLIDAY_CATALOG_COUNTRIES.find((country) => country.code === code);
}
