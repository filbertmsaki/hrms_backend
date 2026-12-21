/**
 * Shared HR document standard, taken from the Leave Application PDF
 * (modules/hr/leave/services/leave-pdf.service.ts): A4, the same margins,
 * built-in Helvetica faces, monochrome-with-navy tokens, a page-1-only
 * letterhead, a footer with "Page i of N" on every page, and the
 * authorization block with the verification QR in an 80% / 20% split.
 *
 * New document generators (employee letters first) build on these helpers so
 * every HRMS PDF looks the same. The leave PDF keeps its own copy for now and
 * is covered by its own tests; it can move onto this kit without changes to
 * its output.
 */
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

/** Monochrome design tokens for office printing (same as the leave PDF). */
export const HR_DOC_TOKENS = {
  ink: '#111111',
  text: '#333333',
  muted: '#666666',
  navy: '#1d385f',
  navySoft: '#e8eef5',
  labelBg: '#f0f3f7',
  border: '#c1cddd',
  white: '#FFFFFF',
} as const;

/**
 * Company PDF standard: a 1 inch (25.4 mm) margin on every side of every
 * page, for every PDF the system produces. Letterheads, running headers,
 * body text and footers all stay inside this frame.
 */
export const PDF_PAGE_MARGIN = 72;
/** pdfkit `margins` for a document that needs no header/footer bands. */
export const PDF_STANDARD_MARGINS = {
  top: PDF_PAGE_MARGIN,
  bottom: PDF_PAGE_MARGIN,
  left: PDF_PAGE_MARGIN,
  right: PDF_PAGE_MARGIN,
} as const;
/** The HR documents' frame is the company standard. */
export const HR_DOC_PAGE_INSET = PDF_PAGE_MARGIN;
/** Height kept free above the bottom inset for the footer (rule + 2 lines). */
export const HR_DOC_FOOTER_BAND = 34;
/** pdfkit margins of the body text area inside the frame. */
export const HR_DOC_A4_MARGINS = {
  top: HR_DOC_PAGE_INSET,
  bottom: HR_DOC_PAGE_INSET + HR_DOC_FOOTER_BAND,
  right: HR_DOC_PAGE_INSET,
  left: HR_DOC_PAGE_INSET,
};

/** Authorization facts 80% | QR 20%. */
export const HR_DOC_AUTH_INFO_SHARE = 0.8;
/** ≈ 2.3 cm printed — reliable for phone cameras. */
export const HR_DOC_QR_MIN = 66;
const QR_PAD = 6;
const QR_CAPTION = 14;
/** Footer: rule, then two 10 pt lines ending on the bottom inset. */
const FOOTER_TEXT_TOP = 18;

export type HrDocBranding = {
  companyName: string;
  /** PNG/JPEG bytes of the company logo, if any. */
  logo?: Buffer | null;
  address?: string | null;
  branchName?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  /** Italic line under the company name (contracts). */
  tagline?: string | null;
  /** Legal identifiers, e.g. "Registration No. 123 · TIN 456" (contracts). */
  identifiers?: string | null;
};

/** Reads letterhead fields from Company.metadata the same way the leave PDF does. */
export function brandingFromCompanyMetadata(
  companyName: string,
  metadata: Record<string, unknown> | null | undefined,
): Omit<HrDocBranding, 'logo'> & {
  logoUrl: string | null;
  timezone: string | null;
} {
  const meta = metadata ?? {};
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = meta[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
  };
  return {
    companyName,
    address: pick('address', 'company_address'),
    phone: pick('phone', 'company_phone'),
    email: pick('email', 'company_email'),
    website: pick('website'),
    logoUrl: pick('logo_url'),
    timezone: pick('timezone'),
  };
}

export type HrDocHandle = {
  doc: PDFKit.PDFDocument;
  /** Resolves with the PDF bytes after `doc.end()`. */
  finished: Promise<Buffer>;
};

const logoCache = new Map<string, { at: number; data: Buffer | null }>();

/**
 * Reads a company logo through `read` (FilesService.readManagedFile) and
 * keeps it for ten minutes; a failed read is cached as "no logo" so one bad
 * path does not slow every document.
 */
export async function loadHrDocLogo(
  url: string | null | undefined,
  read: ((url: string) => Promise<Buffer | null>) | null | undefined,
): Promise<Buffer | null> {
  if (!url || !read) return null;
  const hit = logoCache.get(url);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.data;
  let data: Buffer | null = null;
  try {
    data = await read(url);
  } catch {
    data = null;
  }
  if (logoCache.size > 200) logoCache.clear();
  logoCache.set(url, { at: Date.now(), data });
  return data;
}

/** "8 Dec 2026, 14:05" in the timezone (ISO fallback for a bad zone). */
export function formatHrGeneratedAt(date: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

/** A4 document with the standard margins and buffered pages (for footers). */
export function createHrA4Document(info: {
  title: string;
  author: string;
  subject: string;
  /** Overrides, e.g. a deeper bottom margin for a contract initials band. */
  margins?: Partial<typeof HR_DOC_A4_MARGINS>;
  protection?: { userPassword: string; ownerPassword: string };
}): HrDocHandle {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { ...HR_DOC_A4_MARGINS, ...info.margins },
    bufferPages: true,
    ...(info.protection && { pdfVersion: '1.7ext3', ...info.protection }),
    info: { Title: info.title, Author: info.author, Subject: info.subject },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  return { doc, finished };
}

export function hrDocFrame(doc: PDFKit.PDFDocument) {
  const left = doc.page.margins.left;
  return { left, width: doc.page.width - left - doc.page.margins.right };
}

export function hrDocUsableHeight(doc: PDFKit.PDFDocument) {
  return doc.page.height - doc.page.margins.top - doc.page.margins.bottom;
}

/** Starts a new page when `needed` points do not fit below the cursor. */
export function hrDocEnsureSpace(
  doc: PDFKit.PDFDocument,
  needed: number,
): void {
  if (doc.y + needed > doc.page.height - doc.page.margins.bottom) doc.addPage();
}

/**
 * Page-1 letterhead: navy top rule, logo, company name, location and contact
 * on the left; label/value rows (reference, date …) on the right. Optional
 * centred title with the double rule. Leaves the cursor below it.
 */
export function drawHrLetterhead(
  doc: PDFKit.PDFDocument,
  brand: HrDocBranding,
  meta: Array<[string, string]>,
  title?: string,
): void {
  const C = HR_DOC_TOKENS;
  const { left, width } = hrDocFrame(doc);
  const top = HR_DOC_PAGE_INSET;
  doc.rect(0, 0, doc.page.width, 6).fill(C.navy);

  let textX = left;
  let logoBottom = top;
  if (brand.logo) {
    try {
      doc.image(brand.logo, left, top, { fit: [48, 48] });
      textX = left + 58;
      logoBottom = top + 48;
    } catch {
      // Unsupported image formats are skipped rather than failing the PDF.
    }
  }

  const metaW = 168;
  const nameW = width - metaW - 12 - (textX - left);
  doc
    .font('Helvetica-Bold')
    .fontSize(12.5)
    .fillColor(C.navy)
    .text(brand.companyName.toUpperCase(), textX, top + 2, {
      width: nameW,
      characterSpacing: 0.3,
    });
  if (brand.tagline?.trim())
    doc
      .font('Helvetica-Oblique')
      .fontSize(8)
      .fillColor(C.text)
      .text(brand.tagline.trim(), textX, doc.y + 1, { width: nameW });
  const location = [brand.branchName, brand.address]
    .filter((v) => v && v.trim())
    .join('  ·  ');
  if (location)
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor(C.text)
      .text(location, textX, doc.y + 2, { width: nameW });
  const contact = [brand.phone, brand.email, brand.website]
    .filter(Boolean)
    .join('  ·  ');
  if (contact)
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(C.muted)
      .text(contact, textX, doc.y + 1, { width: nameW });
  if (brand.identifiers?.trim())
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(C.muted)
      .text(brand.identifiers.trim(), textX, doc.y + 1, { width: nameW });
  const leftBottom = Math.max(doc.y, logoBottom);

  const mx = left + width - metaW;
  let my = top + 1;
  for (const [label, value] of meta) {
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(C.muted)
      .text(label, mx, my, { width: 58, lineBreak: false });
    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor(C.ink)
      .text(value, mx + 58, my - 0.5, {
        width: metaW - 58,
        align: 'right',
        lineBreak: false,
      });
    my += 13;
  }

  let y = Math.max(leftBottom, my) + 10;
  if (title) {
    doc
      .font('Helvetica-Bold')
      .fontSize(13)
      .fillColor(C.navy)
      .text(title.toUpperCase(), left, y, {
        width,
        align: 'center',
        characterSpacing: 1.4,
      });
    y = doc.y + 4;
  }
  doc
    .moveTo(left, y)
    .lineTo(left + width, y)
    .lineWidth(1.2)
    .strokeColor(C.navy)
    .stroke();
  doc
    .moveTo(left, y + 2.5)
    .lineTo(left + width, y + 2.5)
    .lineWidth(0.5)
    .strokeColor(C.navy)
    .stroke();
  doc.x = left;
  doc.y = y + 16;
}

/**
 * Footer on every buffered page, inside the bottom of the 1 inch frame:
 * company name and reference on the left, generated time and "Page i of N"
 * on the right. Call after all content.
 */
export function drawHrFooters(
  doc: PDFKit.PDFDocument,
  opts: {
    companyName: string;
    referenceLabel: string;
    generatedLabel: string;
    extraPages?: number;
    /** Right-hand page label; defaults to "Page i of N". */
    pageLabel?: (page: number, total: number) => string;
  },
): void {
  const C = HR_DOC_TOKENS;
  const range = doc.bufferedPageRange();
  const total = range.count + Math.max(0, opts.extraPages ?? 0);
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const { left, width } = hrDocFrame(doc);
    const savedBottom = doc.page.margins.bottom;
    // Anchored to the page frame, not the body margin, so documents with a
    // deeper body margin (contract initials) keep the same footer position.
    const y = doc.page.height - HR_DOC_PAGE_INSET - FOOTER_TEXT_TOP;
    doc.page.margins.bottom = -doc.page.height;
    doc
      .moveTo(left, y - 5)
      .lineTo(left + width, y - 5)
      .lineWidth(0.6)
      .strokeColor(C.border)
      .stroke();
    doc
      .font('Helvetica-Bold')
      .fontSize(7.5)
      .fillColor(C.navy)
      .text(opts.companyName, left, y, {
        width: width * 0.6,
        lineBreak: false,
        ellipsis: true,
      });
    doc
      .font('Helvetica')
      .fontSize(7)
      .fillColor(C.muted)
      .text(opts.referenceLabel, left, y + 10, {
        width: width * 0.6,
        lineBreak: false,
      })
      .text(opts.generatedLabel, left + width * 0.4, y, {
        width: width * 0.6,
        align: 'right',
        lineBreak: false,
      })
      .text(
        opts.pageLabel
          ? opts.pageLabel(i - range.start + 1, total)
          : `Page ${i - range.start + 1} of ${total}`,
        left + width * 0.4,
        y + 10,
        {
          width: width * 0.6,
          align: 'right',
          lineBreak: false,
        },
      );
    doc.page.margins.bottom = savedBottom;
  }
}

/** Grid and table geometry, the same as the leave application form. */
export const HR_DOC_GRID = {
  labelSize: 7.5,
  valueSize: 8.5,
  cellPad: 5,
  rowMin: 18,
  headingHeight: 16,
  sectionGap: 8,
  /** Label column share of the full width in a label/value grid. */
  labelShare: 0.2,
} as const;

export const HR_DOC_NOT_RECORDED = 'Not recorded';

/**
 * Navy section band with the title in white capitals. Moves to the next page
 * with `keepWith` points (its first row) when both do not fit here.
 */
export function drawHrSectionHeading(
  doc: PDFKit.PDFDocument,
  title: string,
  keepWith: number,
): void {
  const C = HR_DOC_TOKENS;
  const G = HR_DOC_GRID;
  hrDocEnsureSpace(
    doc,
    G.headingHeight +
      Math.min(keepWith, hrDocUsableHeight(doc) - G.headingHeight),
  );
  const { left, width } = hrDocFrame(doc);
  const y = doc.y;
  doc.rect(left, y, width, G.headingHeight).fill(C.navy);
  doc
    .font('Helvetica-Bold')
    .fontSize(G.valueSize)
    .fillColor(C.white)
    .text(title.toUpperCase(), left + 7, y + 4.5, {
      width: width - 14,
      characterSpacing: 0.6,
      lineBreak: false,
    });
  doc.x = left;
  doc.y = y + G.headingHeight;
}

/** Thin border box in the document's border colour. */
export function hrDocBox(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  doc
    .rect(x, y, w, h)
    .lineWidth(0.5)
    .strokeColor(HR_DOC_TOKENS.border)
    .stroke();
}

/** Vertical rule in the border colour. */
export function hrDocVline(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  h: number,
): void {
  doc
    .moveTo(x, y)
    .lineTo(x, y + h)
    .lineWidth(0.5)
    .strokeColor(HR_DOC_TOKENS.border)
    .stroke();
}

export type HrGridCell = { label: string; value: string; strong?: boolean };
export type HrGridRow = HrGridCell[];

function hrGridRowHeight(
  doc: PDFKit.PDFDocument,
  row: HrGridRow,
  width: number,
): number {
  const G = HR_DOC_GRID;
  const labelW = width * G.labelShare;
  const cellW = row.length === 1 ? width : width / 2;
  return Math.max(
    G.rowMin,
    ...row.map((cell) => {
      doc.font('Helvetica-Bold').fontSize(G.labelSize);
      const lh = doc.heightOfString(cell.label, {
        width: labelW - 2 * G.cellPad,
      });
      doc
        .font(cell.strong ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(cell.strong ? 9 : G.valueSize);
      const vh = doc.heightOfString(cell.value || ' ', {
        width: cellW - labelW - 2 * G.cellPad,
      });
      return Math.max(lh, vh) + 2 * G.cellPad;
    }),
  );
}

/**
 * Bordered label/value grid (the leave form's "Employee Information"). Two
 * cells per row use 20/30/20/30 columns; one cell spans the row with the
 * same 20% label column. Rows never split across pages. `HR_DOC_NOT_RECORDED`
 * values are set in muted italics.
 */
export function drawHrGrid(doc: PDFKit.PDFDocument, rows: HrGridRow[]): void {
  const C = HR_DOC_TOKENS;
  const G = HR_DOC_GRID;
  const { left, width } = hrDocFrame(doc);
  const labelW = width * G.labelShare;
  const half = width / 2;
  for (const row of rows) {
    const h = hrGridRowHeight(doc, row, width);
    hrDocEnsureSpace(doc, h);
    const y = doc.y;
    const cellW = row.length === 1 ? width : half;
    row.forEach((cell, i) => {
      const x = left + i * half;
      doc.rect(x, y, labelW, h).fill(C.labelBg);
      doc
        .font('Helvetica-Bold')
        .fontSize(G.labelSize)
        .fillColor(C.text)
        .text(cell.label, x + G.cellPad, y + G.cellPad, {
          width: labelW - 2 * G.cellPad,
        });
      const muted = cell.value === HR_DOC_NOT_RECORDED;
      doc
        .font(
          cell.strong
            ? 'Helvetica-Bold'
            : muted
              ? 'Helvetica-Oblique'
              : 'Helvetica',
        )
        .fontSize(cell.strong ? 9 : G.valueSize)
        .fillColor(muted ? C.muted : C.ink)
        .text(cell.value, x + labelW + G.cellPad, y + G.cellPad, {
          width: cellW - labelW - 2 * G.cellPad,
        });
      hrDocBox(doc, x, y, cellW, h);
      hrDocVline(doc, x + labelW, y, h);
    });
    doc.x = left;
    doc.y = y + h;
  }
  doc.y += G.sectionGap;
}

/** Section band followed by its grid, kept with the first row. */
export function drawHrGridSection(
  doc: PDFKit.PDFDocument,
  title: string,
  rows: HrGridRow[],
): void {
  const { width } = hrDocFrame(doc);
  drawHrSectionHeading(
    doc,
    title,
    rows.length ? hrGridRowHeight(doc, rows[0], width) : 0,
  );
  drawHrGrid(doc, rows);
}

/** Small muted italic note under a section. */
export function drawHrNote(doc: PDFKit.PDFDocument, text: string): void {
  const { left, width } = hrDocFrame(doc);
  doc.font('Helvetica-Oblique').fontSize(7);
  hrDocEnsureSpace(doc, doc.heightOfString(text, { width }) + 4);
  doc.fillColor(HR_DOC_TOKENS.muted).text(text, left, doc.y, { width });
  doc.x = left;
  doc.y += HR_DOC_GRID.sectionGap;
}

/** Verification QR as PNG bytes, same settings as the leave PDF. */
export function hrDocQrPng(url: string): Promise<Buffer> {
  return QRCode.toBuffer(url, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 360,
    color: { dark: '#000000', light: '#FFFFFF' },
  });
}

/**
 * Authorization block: signature facts on the left (80%), verification QR on
 * the right (20%), kept together on one page. `render` draws the left side
 * inside the given box and returns its height; it is measured first (on a
 * throw-away pass) so the whole block moves to the next page if needed.
 */
export async function drawHrAuthorizationWithQr(
  doc: PDFKit.PDFDocument,
  opts: {
    verificationUrl?: string | null;
    /** Height the left side needs at the given width (measured before drawing). */
    measure: (width: number) => number;
    /** Draws the left side at (x, y) with the given width. */
    render: (x: number, y: number, width: number) => void;
  },
): Promise<void> {
  const C = HR_DOC_TOKENS;
  const { left, width } = hrDocFrame(doc);
  const hasQr = !!opts.verificationUrl;
  const infoWidth = hasQr ? width * HR_DOC_AUTH_INFO_SHARE : width;
  const qrWidth = width - infoWidth;
  const infoHeight = opts.measure(infoWidth - 12);
  const qrSize = hasQr
    ? Math.max(HR_DOC_QR_MIN, Math.min(qrWidth - 2 * QR_PAD, 100))
    : 0;
  const blockHeight = Math.max(
    infoHeight,
    hasQr ? qrSize + QR_CAPTION + QR_PAD : 0,
  );
  // Keep the signature and the QR together (unless the block is taller than a page).
  if (blockHeight <= hrDocUsableHeight(doc)) hrDocEnsureSpace(doc, blockHeight);
  const top = doc.y;
  opts.render(left, top, infoWidth - 12);
  if (hasQr) {
    const qr = await hrDocQrPng(opts.verificationUrl!);
    const qx = left + infoWidth;
    doc.image(qr, qx + (qrWidth - qrSize) / 2, top, {
      width: qrSize,
      height: qrSize,
    });
    doc
      .font('Helvetica-Bold')
      .fontSize(7.5)
      .fillColor(C.navy)
      .text('Scan to Verify', qx, top + qrSize + 3, {
        width: qrWidth,
        align: 'center',
        lineBreak: false,
      });
  }
  doc.x = left;
  doc.y = top + blockHeight;
}

type Run = { text: string; bold: boolean; italic: boolean };

/** Splits `**bold**` and `_italic_` (the shared Textarea's formatting) into runs. */
function inlineRuns(text: string): Run[] {
  const runs: Run[] = [];
  const pattern = /(\*\*[^*]+\*\*|_[^_]+_)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last)
      runs.push({
        text: text.slice(last, match.index),
        bold: false,
        italic: false,
      });
    const token = match[0];
    if (token.startsWith('**'))
      runs.push({ text: token.slice(2, -2), bold: true, italic: false });
    else runs.push({ text: token.slice(1, -1), bold: false, italic: true });
    last = match.index + token.length;
  }
  if (last < text.length)
    runs.push({ text: text.slice(last), bold: false, italic: false });
  return runs.length ? runs : [{ text, bold: false, italic: false }];
}

function fontFor(run: Run) {
  if (run.bold && run.italic) return 'Helvetica-BoldOblique';
  if (run.bold) return 'Helvetica-Bold';
  if (run.italic) return 'Helvetica-Oblique';
  return 'Helvetica';
}

/**
 * Letter body from the shared Textarea markup: paragraphs (blank line),
 * `- ` bullets, `1. ` numbered items, `**bold**`, `_italic_`. Paragraphs are
 * never split across pages when they fit on one; long ones flow naturally.
 */
export function drawHrRichText(
  doc: PDFKit.PDFDocument,
  body: string,
  opts: { fontSize?: number; lineGap?: number; paragraphGap?: number } = {},
): void {
  const C = HR_DOC_TOKENS;
  const size = opts.fontSize ?? 10.5;
  const lineGap = opts.lineGap ?? 2.5;
  const paragraphGap = opts.paragraphGap ?? 8;
  const { left, width } = hrDocFrame(doc);
  const blocks = body.replace(/\r\n/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((line) => line.trim() !== '');
    if (!lines.length) continue;
    for (const raw of lines) {
      const bullet = /^\s*-\s+(.*)$/.exec(raw);
      const numbered = /^\s*(\d+)\.\s+(.*)$/.exec(raw);
      const indent = bullet || numbered ? 16 : 0;
      const marker = bullet ? '•' : numbered ? `${numbered[1]}.` : '';
      const text = bullet ? bullet[1] : numbered ? numbered[2] : raw;
      const runs = inlineRuns(text);
      const plain = runs.map((r) => r.text).join('');
      doc.font('Helvetica').fontSize(size);
      const height = doc.heightOfString(plain, {
        width: width - indent,
        lineGap,
      });
      if (height <= hrDocUsableHeight(doc)) hrDocEnsureSpace(doc, height);
      const y = doc.y;
      if (marker)
        doc
          .font('Helvetica')
          .fontSize(size)
          .fillColor(C.ink)
          .text(marker, left, y, { width: indent, lineBreak: false });
      doc.x = left + indent;
      doc.y = y;
      runs.forEach((run, i) => {
        doc
          .font(fontFor(run))
          .fontSize(size)
          .fillColor(C.ink)
          .text(
            run.text,
            i === 0 ? left + indent : undefined,
            i === 0 ? y : undefined,
            {
              width: width - indent,
              lineGap,
              align: indent ? 'left' : 'justify',
              continued: i < runs.length - 1,
            },
          );
      });
      doc.x = left;
      doc.y += lineGap;
    }
    doc.y += paragraphGap;
  }
}

/**
 * Same markup and pagination as `drawHrRichText`, but safe for inline
 * `**bold**` / `_italic_` runs inside a paragraph: pdfkit's justified
 * `continued` text breaks the line after each run and drops spaces, so
 * paragraphs with mixed runs are set left-aligned and plain paragraphs stay
 * justified. Used by the employee letters PDF.
 */
export function drawHrRichTextFlow(
  doc: PDFKit.PDFDocument,
  body: string,
  opts: { fontSize?: number; lineGap?: number; paragraphGap?: number } = {},
): void {
  const C = HR_DOC_TOKENS;
  const size = opts.fontSize ?? 10.5;
  const lineGap = opts.lineGap ?? 2.5;
  const paragraphGap = opts.paragraphGap ?? 8;
  const { left, width } = hrDocFrame(doc);
  const blocks = body.replace(/\r\n/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((line) => line.trim() !== '');
    if (!lines.length) continue;
    for (const raw of lines) {
      const bullet = /^\s*-\s+(.*)$/.exec(raw);
      const numbered = /^\s*(\d+)\.\s+(.*)$/.exec(raw);
      const indent = bullet || numbered ? 16 : 0;
      const marker = bullet ? '•' : numbered ? `${numbered[1]}.` : '';
      const text = bullet ? bullet[1] : numbered ? numbered[2] : raw;
      const runs = inlineRuns(text);
      const plain = runs.map((r) => r.text).join('');
      const textWidth = width - indent;
      doc.font('Helvetica').fontSize(size);
      const height = doc.heightOfString(plain, { width: textWidth, lineGap });
      if (height <= hrDocUsableHeight(doc)) hrDocEnsureSpace(doc, height);
      const y = doc.y;
      if (marker)
        doc
          .font('Helvetica')
          .fontSize(size)
          .fillColor(C.ink)
          .text(marker, left, y, { width: indent, lineBreak: false });
      const align = indent || runs.length > 1 ? 'left' : 'justify';
      doc.x = left + indent;
      doc.y = y;
      runs.forEach((run, i) => {
        doc.font(fontFor(run)).fontSize(size).fillColor(C.ink);
        const options = {
          width: textWidth,
          lineGap,
          align,
          continued: i < runs.length - 1,
        } as const;
        if (i === 0) doc.text(run.text, left + indent, y, options);
        else doc.text(run.text, options);
      });
      doc.x = left;
      doc.y += lineGap;
    }
    doc.y += paragraphGap;
  }
}
