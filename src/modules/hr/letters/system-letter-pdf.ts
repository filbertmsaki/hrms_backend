import type { FilesService } from '../../files/files.service';
import { brandingFromCompanyMetadata } from '../../../common/pdf/hr-document-kit';
import { LetterPdfService } from './letter-pdf.service';
import {
  DEFAULT_LETTER_TIMEZONE,
  formatLetterDate,
  isoDateInTimezone,
} from './letter-rules';

/**
 * A letter the system issues on its own (movement, exit and legacy
 * template letters): no approval, no verification QR, printed as final in
 * the same business-letter layout as the Letters module.
 */
export type SystemLetter = {
  company: { name: string; metadata?: unknown } | null;
  referenceNo: string;
  letterTypeLabel: string;
  recipient: {
    name: string;
    employeeNo?: string | null;
    addressLines?: Array<string | null | undefined>;
  };
  salutation?: string;
  subject: string;
  body: string;
  closing?: string;
  signatoryName?: string | null;
  signatoryTitle?: string | null;
  includeAcknowledgement?: boolean;
  /** Fixed letter date (yyyy-mm-dd), e.g. frozen at approval; default today. */
  issueDate?: string | null;
  now?: Date;
};

/** "1 December 2026" for a yyyy-mm-dd value, in the company timezone. */
export function systemLetterDate(
  value: string | null | undefined,
  timezone = DEFAULT_LETTER_TIMEZONE,
): string {
  return value ? formatLetterDate(value.slice(0, 10), timezone) : '';
}

export async function renderSystemLetterPdf(
  letter: SystemLetter,
  filesService?: FilesService | null,
): Promise<Buffer> {
  const companyName = letter.company?.name?.trim() || 'The Company';
  const brand = brandingFromCompanyMetadata(
    companyName,
    (letter.company?.metadata ?? null) as Record<string, unknown> | null,
  );
  const timezone = brand.timezone || DEFAULT_LETTER_TIMEZONE;
  const now = letter.now ?? new Date();
  return new LetterPdfService(filesService ?? undefined).render({
    branding: {
      companyName: brand.companyName,
      address: brand.address,
      phone: brand.phone,
      email: brand.email,
      website: brand.website,
      identifiers: brand.identifiers,
    },
    logoUrl: brand.logoUrl,
    timezone,
    referenceNo: letter.referenceNo,
    dateLabel: formatLetterDate(
      letter.issueDate?.slice(0, 10) || isoDateInTimezone(now, timezone),
      timezone,
    ),
    letterTypeLabel: letter.letterTypeLabel,
    recipient: {
      name: letter.recipient.name,
      employeeNo: letter.recipient.employeeNo ?? null,
      addressLines: (letter.recipient.addressLines ?? []).filter(
        (line): line is string => !!line && line.trim() !== '',
      ),
    },
    salutation: letter.salutation ?? '',
    subject: letter.subject,
    body: letter.body,
    closing: letter.closing ?? 'Yours sincerely,',
    signatoryName: letter.signatoryName?.trim() || 'Authorised Signatory',
    signatoryTitle:
      letter.signatoryTitle?.trim() ||
      `For and on behalf of ${brand.companyName}`,
    includeAcknowledgement: letter.includeAcknowledgement ?? false,
    verificationUrl: null,
    final: true,
    generatedAt: now,
  });
}
