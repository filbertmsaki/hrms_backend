import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { PDFDocument as PdfLibDocument, rgb, StandardFonts } from 'pdf-lib';
import {
  HR_DOC_A4_MARGINS,
  HR_DOC_GRID,
  HR_DOC_NOT_RECORDED,
  HR_DOC_PAGE_INSET,
  HR_DOC_TOKENS,
  HrGridRow,
  createHrA4Document,
  drawHrFooters,
  drawHrGridSection,
  drawHrLetterhead,
  drawHrNote,
  drawHrSectionHeading,
  hrDocEnsureSpace,
  hrDocFrame,
} from '../../../common/pdf/hr-document-kit';
import { ContractSection } from './entities/employment-contract.entity';
import { ContractRenderContext } from './contract-templates.service';
import { formatLegalDate, titleCaseIfFlat } from './contract-format';

/** Where a party signs, in PDF points with a top-left origin (pdfkit). */
export type SignatureBox = {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type SignatureLayout = {
  employer: SignatureBox;
  employee: SignatureBox;
};

export type ContractPdfInput = {
  title: string;
  referenceNo: string;
  version: number;
  contractTypeLabel: string;
  /**
   * New layout (redesigned drafts): the header carries company identity
   * only (full details are in the parties clause) and the title line drops
   * the contract type (it is in the Particulars). Older contracts keep the
   * classic layout.
   */
  compact?: boolean;
  /** Company logo (PNG/JPEG), printed centred at the top of page 1. */
  logo?: Buffer | null;
  /** Company tagline, printed in italics under the company name. */
  tagline?: string | null;
  startDate: string;
  endDate: string | null;
  particulars: Array<[string, string]>;
  sections: ContractSection[];
  context: ContractRenderContext;
  draft: boolean;
};

export type SignatureStamp = {
  party: 'COMPANY' | 'EMPLOYEE';
  kind: 'TYPED' | 'DRAWN';
  text?: string;
  png?: Buffer;
  name: string;
  title: string | null;
  signedAt: Date;
};

export type CertificateEntry = {
  party: string;
  name: string;
  title: string | null;
  method: string;
  verification: string;
  signedAt: Date;
  ip: string | null;
  documentSha256: string | null;
};

/** Points reserved above the standard footer for the initials boxes. */
const INITIALS_BAND = 26;
/** Running header (title – employee) at the top of the frame, pages 2+. */
const RUNNING_HEADER_BAND = 22;
/** Body margins: the kit frame plus the running header and initials bands. */
const CONTRACT_MARGINS = {
  top: HR_DOC_A4_MARGINS.top + RUNNING_HEADER_BAND,
  bottom: HR_DOC_A4_MARGINS.bottom + INITIALS_BAND,
};
const BOX_HEIGHT = 110;
const BODY_SIZE = 10;
const FONT = {
  regular: 'Helvetica',
  bold: 'Helvetica-Bold',
  italic: 'Helvetica-Oblique',
};

/**
 * Particulars as label/value grid rows: two short facts share a row (the
 * leave form's 20/30/20/30 columns); long values take the full width.
 */
export function pairParticulars(rows: Array<[string, string]>): HrGridRow[] {
  const short = ([, value]: [string, string]) => value.trim().length <= 34;
  const out: HrGridRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const [label, value] = rows[i];
    const next = rows[i + 1];
    if (short(rows[i]) && next && short(next)) {
      out.push([
        { label, value },
        { label: next[0], value: next[1] },
      ]);
      i++;
    } else out.push([{ label, value }]);
  }
  return out;
}

/** Title and party in small italics above a rule, on continuation pages. */
function drawRunningHeader(doc: PDFKit.PDFDocument, textValue: string) {
  const { left, width } = hrDocFrame(doc);
  const top = HR_DOC_PAGE_INSET;
  doc
    .font('Helvetica-Oblique')
    .fontSize(7.5)
    .fillColor(HR_DOC_TOKENS.muted)
    .text(textValue, left, top, {
      width,
      align: 'right',
      lineBreak: false,
    });
  doc
    .moveTo(left, top + 11)
    .lineTo(left + width, top + 11)
    .lineWidth(0.5)
    .strokeColor(HR_DOC_TOKENS.border)
    .stroke();
}

/**
 * Splits clause text into bold defined terms (“the Employer” in quotes, i.e.
 * where the term is defined) and italic statute names written in full.
 */
export function richSegments(
  textValue: string,
): Array<{ text: string; font: string }> {
  const pattern =
    /([“"]the (?:Employer|Employee)[”"]|\bIN WITNESS WHEREOF\b)|((?:[A-Z][A-Za-z’'.-]*\s+(?:(?:and|of|the|on|for|in|&)\s+)*)+Act(?:,?\s*\d{4})?(?:\s*\(Cap\.?\s*\d+[A-Z]?\))?)/g;
  const out: Array<{ text: string; font: string }> = [];
  let last = 0;
  for (const match of textValue.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > last)
      out.push({ text: textValue.slice(last, start), font: FONT.regular });
    out.push({
      // Typographic quotes around defined terms, as in the title block.
      text: match[1]
        ? match[0].replace(/^"/, '“').replace(/"$/, '”')
        : match[0],
      font: match[1] ? FONT.bold : FONT.italic,
    });
    last = start + match[0].length;
  }
  if (last < textValue.length)
    out.push({ text: textValue.slice(last), font: FONT.regular });
  return out.length ? out : [{ text: textValue, font: FONT.regular }];
}

/**
 * Clause body → paragraphs (numbered 1.1, 1.2 when there are several) and
 * list items ("a) …", "(b) …", "- …"), shown as (a), (b).
 */
export function clauseBlocks(
  bodyText: string,
): Array<{ kind: 'para' | 'item'; text: string }> {
  return bodyText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const item = /^(?:\(?[a-z]\)|\(?[ivx]+\)|[-•*])\s+(.*)$/i.exec(line);
      return item
        ? { kind: 'item' as const, text: item[1] }
        : { kind: 'para' as const, text: line };
    });
}

export function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/** "13 November 2026, 15:06" in East Africa Time. */
function eatFull(date: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Dar_es_Salaam',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute}`;
}

@Injectable()
export class ContractDocumentService {
  /**
   * Renders the contract (preview/draft or the frozen base document) on the
   * shared HR document kit: the standard letterhead with the contract title,
   * parties, particulars grid, numbered clauses with hanging indents, an
   * execution page, initials on every page and the standard footer.
   *
   * The signature boxes keep the inner geometry that `stampSignature`
   * relies on (label at +6, signing area from +20, name at h-42, title at
   * h-30, date at h-18), so stored layouts of earlier documents still work.
   */
  async renderContract(
    input: ContractPdfInput,
  ): Promise<{ buffer: Buffer; layout: SignatureLayout }> {
    const C = HR_DOC_TOKENS;
    const { legal } = input.context;
    const employerName = input.context.companyName;
    const employeeName = titleCaseIfFlat(input.context.employeeName);
    const { doc: pdf, finished } = createHrA4Document({
      title: `${input.title} ${input.referenceNo}`,
      author: employerName,
      subject: `${input.title} – ${employeeName}`,
      margins: CONTRACT_MARGINS,
    });
    const { left, width } = hrDocFrame(pdf);
    const right = left + width;
    const body = { size: BODY_SIZE, lineGap: 2.4 };
    const ensure = (height: number) => hrDocEnsureSpace(pdf, height);

    /** Body text with defined terms in bold and statutes in italics. */
    const rich = (
      textValue: string,
      x: number,
      w: number,
      options: { align?: 'justify' | 'center' | 'left'; size?: number } = {},
    ) => {
      const parts = richSegments(textValue);
      const size = options.size ?? body.size;
      pdf.fontSize(size).fillColor(C.ink);
      if (options.align === 'center') {
        // pdfkit cannot centre mixed-font runs; place short lines by hand.
        const widths = parts.map((part) =>
          pdf.font(part.font).widthOfString(part.text),
        );
        let cursor = x + (w - widths.reduce((a, b) => a + b, 0)) / 2;
        const y = pdf.y;
        parts.forEach((part, i) => {
          pdf.font(part.font).text(part.text, cursor, y, { lineBreak: false });
          cursor += widths[i];
        });
        pdf.x = left;
        pdf.y = y + pdf.currentLineHeight(true) + body.lineGap;
        return;
      }
      // pdfkit stretches word gaps when a justified line mixes fonts, so
      // mixed paragraphs are set left-aligned (as in the letters PDF).
      const align = options.align ?? (parts.length > 1 ? 'left' : 'justify');
      parts.forEach((part, i) => {
        pdf.font(part.font);
        const opts = {
          width: w,
          align,
          lineGap: body.lineGap,
          continued: i < parts.length - 1,
        };
        if (i === 0) pdf.text(part.text, x, pdf.y, opts);
        else pdf.text(part.text, opts);
      });
      pdf.x = left;
    };

    // ── Letterhead and title ──────────────────────────────────────
    const issued = formatLegalDate(input.context.values.issue_date);
    const meta: Array<[string, string]> = [
      ['Reference', input.referenceNo],
      ['Version', String(input.version)],
    ];
    if (issued) meta.push(['Date of issue', issued]);
    drawHrLetterhead(
      pdf,
      {
        companyName: employerName,
        logo: input.logo ?? null,
        tagline: input.tagline,
        address: legal.address,
        phone: legal.phone,
        email: legal.email,
        identifiers: [
          legal.registration_number
            ? `Registration No. ${legal.registration_number}`
            : null,
          legal.tin ? `TIN ${legal.tin}` : null,
        ]
          .filter(Boolean)
          .join('  ·  '),
      },
      meta,
      input.title,
    );

    // ── Parties ("BETWEEN … AND …") ───────────────────────────────
    const centred = (textValue: string, size = body.size) =>
      pdf
        .font(FONT.bold)
        .fontSize(size)
        .fillColor(C.ink)
        .text(textValue, left, pdf.y, { width, align: 'center' });
    pdf.y += 4;
    centred('BETWEEN', 9);
    pdf.y += 6;
    centred(employerName.toUpperCase());
    rich('(hereinafter referred to as “the Employer”)', left, width, {
      align: 'center',
      size: 9.5,
    });
    pdf.y += 6;
    centred('AND', 9);
    pdf.y += 6;
    centred(employeeName.toUpperCase());
    rich('(hereinafter referred to as “the Employee”)', left, width, {
      align: 'center',
      size: 9.5,
    });
    pdf.y += 16;

    // ── Particulars of employment ─────────────────────────────────
    const rows = input.particulars.filter(
      ([, value]) => !!value && value.trim() !== '' && value.trim() !== '-',
    );
    if (rows.length)
      drawHrGridSection(
        pdf,
        'Particulars of Employment',
        pairParticulars(rows),
      );

    // ── Clauses: 1. HEADING → 1.1 sub-clause → (a) paragraph ──────
    pdf.y += 8;
    const NUM = 28; // clause number column
    const SUB = 32; // sub-clause number column
    const ITEM = 24; // (a) paragraph column
    const lineHeight =
      pdf.font(FONT.regular).fontSize(body.size).currentLineHeight(true) +
      body.lineGap;
    input.sections.forEach((section, index) => {
      const n = index + 1;
      const blocks = clauseBlocks(section.body);
      const numbered = blocks.filter((b) => b.kind === 'para').length > 1;
      const heading = section.heading.toUpperCase();
      // Keep the heading with (at least) the first two lines of text.
      pdf.font(FONT.bold).fontSize(body.size);
      const headingHeight = pdf.heightOfString(heading, {
        width: width - NUM,
      });
      pdf.font(FONT.regular);
      const first = blocks[0]
        ? Math.min(
            pdf.heightOfString(blocks[0].text, {
              width: width - NUM - (numbered ? SUB : 0),
              lineGap: body.lineGap,
            }),
            lineHeight * 2,
          )
        : 0;
      ensure(headingHeight + 4 + first);
      const top = pdf.y;
      pdf
        .font(FONT.bold)
        .fontSize(body.size)
        .fillColor(C.navy)
        .text(`${n}.`, left, top, { width: NUM, lineBreak: false });
      pdf.text(heading, left + NUM, top, {
        width: width - NUM,
        characterSpacing: 0.3,
      });
      pdf.fillColor(C.ink);
      pdf.y += 4;
      let sub = 0;
      let item = 0;
      for (const block of blocks) {
        ensure(lineHeight * 2);
        const y = pdf.y;
        if (block.kind === 'para') {
          item = 0;
          if (numbered) {
            sub++;
            pdf
              .font(FONT.regular)
              .fontSize(body.size)
              .fillColor(C.ink)
              .text(`${n}.${sub}`, left + NUM, y, {
                width: SUB,
                lineBreak: false,
              });
            pdf.y = y;
            rich(block.text, left + NUM + SUB, width - NUM - SUB);
          } else rich(block.text, left + NUM, width - NUM);
        } else {
          const indent = left + NUM + (numbered ? SUB : 0);
          const label = `(${String.fromCharCode(97 + (item++ % 26))})`;
          pdf
            .font(FONT.regular)
            .fontSize(body.size)
            .fillColor(C.ink)
            .text(label, indent, y, { width: ITEM, lineBreak: false });
          pdf.y = y;
          rich(block.text, indent + ITEM, right - indent - ITEM);
        }
        pdf.y += 5; // after each paragraph
      }
      pdf.y += 7;
    });

    // ── Execution (never split) ───────────────────────────────────
    const gap = 24;
    const col = (width - gap) / 2;
    const SEAL = 58;
    const WITNESS = 104;
    pdf.font(FONT.bold).fontSize(9);
    const employerLabel = `Signed for and on behalf of ${employerName}`;
    const employeeLabel = 'Signed by the Employee';
    const labelHeight = Math.max(
      pdf.heightOfString(employerLabel, { width: col }),
      pdf.heightOfString(employeeLabel, { width: col }),
    );
    const executionHeight =
      HR_DOC_GRID.headingHeight +
      40 +
      labelHeight +
      6 +
      BOX_HEIGHT +
      10 +
      SEAL +
      12 +
      WITNESS;
    if (pdf.y + executionHeight > pdf.page.height - pdf.page.margins.bottom)
      pdf.addPage();
    else pdf.y += 6;
    drawHrSectionHeading(pdf, 'Execution', executionHeight);
    pdf.y += 8;
    rich(
      'IN WITNESS WHEREOF the parties have executed this Contract on the dates indicated below.',
      left,
      width,
      { align: 'left' },
    );
    pdf.y += 12;

    const columnTop = pdf.y;
    const boxTop = columnTop + labelHeight + 6;
    const page = pdf.bufferedPageRange().count - 1;
    const layout: SignatureLayout = {
      employer: { page, x: left, y: boxTop, width: col, height: BOX_HEIGHT },
      employee: {
        page,
        x: left + col + gap,
        y: boxTop,
        width: col,
        height: BOX_HEIGHT,
      },
    };
    const line = (x: number, y: number, w: number) =>
      pdf
        .save()
        .moveTo(x, y)
        .lineTo(x + w, y)
        .lineWidth(0.6)
        .strokeColor(C.ink)
        .stroke()
        .restore();
    const block = (
      box: SignatureBox,
      heading: string,
      name: string,
      detail: string,
    ) => {
      pdf
        .font(FONT.bold)
        .fontSize(9)
        .fillColor(C.navy)
        .text(heading, box.x, columnTop, { width: box.width });
      pdf
        .save()
        .lineWidth(0.6)
        .strokeColor(C.border)
        .rect(box.x, box.y, box.width, box.height)
        .stroke()
        .restore();
      const inner = { x: box.x + 8, width: box.width - 16 };
      pdf
        .font(FONT.italic)
        .fontSize(7.5)
        .fillColor(C.muted)
        .text('Signature', inner.x, box.y + 6, inner);
      line(inner.x, box.y + box.height - 46, inner.width);
      pdf.font(FONT.regular).fontSize(8.5).fillColor(C.ink);
      pdf.text(`Name: ${name}`, inner.x, box.y + box.height - 42, inner);
      pdf.text(detail, inner.x, box.y + box.height - 30, inner);
      pdf.text(
        'Date: ______________________',
        inner.x,
        box.y + box.height - 18,
        inner,
      );
    };
    block(
      layout.employer,
      employerLabel,
      input.context.signatoryName ?? '______________________',
      input.context.signatoryTitle
        ? `Designation: ${input.context.signatoryTitle}`
        : 'Designation: _______________',
    );
    block(
      layout.employee,
      employeeLabel,
      employeeName,
      input.context.employeeNo
        ? `Employee No.: ${input.context.employeeNo}`
        : 'Employee No.: _______________',
    );

    // Company seal / stamp space under the employer block.
    const sealTop = boxTop + BOX_HEIGHT + 10;
    pdf
      .save()
      .lineWidth(0.6)
      .dash(3, { space: 2 })
      .strokeColor(C.border)
      .rect(left, sealTop, col, SEAL)
      .stroke()
      .undash()
      .restore();
    pdf
      .font(FONT.italic)
      .fontSize(7.5)
      .fillColor(C.muted)
      .text('Company seal / stamp', left, sealTop + SEAL / 2 - 4, {
        width: col,
        align: 'center',
      });

    // Witness sections, aligned across both columns.
    const witnessTop = sealTop + SEAL + 12;
    for (const x of [left, left + col + gap]) {
      pdf
        .font(FONT.bold)
        .fontSize(8.5)
        .fillColor(C.ink)
        .text('In the presence of (Witness):', x, witnessTop, { width: col });
      const fields = ['Signature', 'Name', 'Address / Occupation', '', 'Date'];
      fields.forEach((label, i) => {
        const y = witnessTop + 18 + i * 17;
        let start = x;
        if (label) {
          pdf.font(FONT.regular).fontSize(8.5).fillColor(C.text);
          pdf.text(`${label}:`, x, y, { width: col, lineBreak: false });
          start = x + pdf.widthOfString(`${label}:`) + 4;
        }
        line(start, y + 9, x + col - start);
      });
    }

    // ── Running header, initials and draft mark on every page ─────
    const range = pdf.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      pdf.switchToPage(i);
      const savedTop = pdf.page.margins.top;
      const savedBottom = pdf.page.margins.bottom;
      pdf.page.margins.top = 0;
      pdf.page.margins.bottom = 0;
      const pageHeight = pdf.page.height;
      if (i > range.start)
        drawRunningHeader(pdf, `${input.title} – ${employeeName}`);
      // Initials boxes for both parties, right-aligned above the footer.
      const initialsY = pageHeight - savedBottom + 8;
      const boxW = 46;
      const boxH = 15;
      pdf.font(FONT.regular).fontSize(7.5).fillColor(C.muted);
      const employeeX = right - boxW;
      const employeeLabelX = employeeX - pdf.widthOfString('Employee') - 5;
      const employerX = employeeLabelX - 14 - boxW;
      const employerLabelX = employerX - pdf.widthOfString('Employer') - 5;
      const initialsLabelX =
        employerLabelX - pdf.widthOfString('Initials:') - 10;
      pdf.text('Initials:', initialsLabelX, initialsY + 4, {
        lineBreak: false,
      });
      pdf.text('Employer', employerLabelX, initialsY + 4, { lineBreak: false });
      pdf.text('Employee', employeeLabelX, initialsY + 4, { lineBreak: false });
      pdf
        .save()
        .lineWidth(0.6)
        .strokeColor(C.border)
        .rect(employerX, initialsY, boxW, boxH)
        .rect(employeeX, initialsY, boxW, boxH)
        .stroke()
        .restore();
      if (input.draft) {
        pdf.save();
        pdf
          .rotate(-35, { origin: [pdf.page.width / 2, pageHeight / 2] })
          .font(FONT.bold)
          .fontSize(96)
          .fillColor('#808080')
          .fillOpacity(0.13)
          .text('DRAFT', 0, pageHeight / 2 - 50, {
            width: pdf.page.width,
            align: 'center',
            lineBreak: false,
          });
        pdf.restore();
        pdf.fillOpacity(1);
      }
      pdf.fillColor(C.ink);
      pdf.page.margins.top = savedTop;
      pdf.page.margins.bottom = savedBottom;
    }
    drawHrFooters(pdf, {
      companyName: employerName,
      referenceLabel: `Ref. ${input.referenceNo}  ·  Version ${input.version}`,
      generatedLabel: input.draft ? 'Draft – Confidential' : 'Confidential',
    });
    pdf.end();
    return { buffer: await finished, layout };
  }

  /**
   * Draws one party's signature into its box. The input file is never
   * modified; a new buffer is returned.
   */
  async stampSignature(
    source: Buffer,
    layout: SignatureLayout,
    stamp: SignatureStamp,
  ): Promise<Buffer> {
    const pdf = await PdfLibDocument.load(source);
    const box = stamp.party === 'COMPANY' ? layout.employer : layout.employee;
    const page = pdf.getPage(Math.min(box.page, pdf.getPageCount() - 1));
    const height = page.getHeight();
    // Area between the heading and the name line.
    const area = {
      x: box.x + 8,
      y: height - (box.y + box.height - 46),
      width: box.width - 16,
      height: box.height - 66,
    };
    if (stamp.kind === 'DRAWN') {
      if (!stamp.png) throw new BadRequestException('Signature image missing');
      const image = await pdf.embedPng(stamp.png);
      const scale = Math.min(
        area.width / image.width,
        area.height / image.height,
        1,
      );
      page.drawImage(image, {
        x: area.x,
        y: area.y,
        width: image.width * scale,
        height: image.height * scale,
      });
    } else {
      const font = await pdf.embedFont(StandardFonts.TimesRomanItalic);
      const textValue = (stamp.text ?? stamp.name).slice(0, 100);
      let size = 22;
      while (size > 10 && font.widthOfTextAtSize(textValue, size) > area.width)
        size -= 1;
      page.drawText(textValue, {
        x: area.x,
        y: area.y + 8,
        size,
        font,
        color: rgb(0.05, 0.15, 0.45),
      });
    }
    // Replace the blank "Date: ____" line with the signing date and time.
    const small = await pdf.embedFont(StandardFonts.Helvetica);
    page.drawRectangle({
      x: box.x + 4,
      y: height - (box.y + box.height - 4),
      width: box.width - 8,
      height: 15,
      color: rgb(1, 1, 1),
    });
    const dateLine = `Date: ${eatFull(stamp.signedAt)} EAT (signed electronically)`;
    let dateSize = 8.5;
    while (
      dateSize > 6.5 &&
      small.widthOfTextAtSize(dateLine, dateSize) > area.width
    )
      dateSize -= 0.5;
    page.drawText(dateLine, {
      x: area.x,
      y: height - (box.y + box.height - 10.5),
      size: dateSize,
      font: small,
      color: rgb(0.15, 0.15, 0.15),
    });
    return Buffer.from(await pdf.save());
  }

  /** Appends a signature certificate page listing every signing act. */
  async appendCertificate(
    source: Buffer,
    details: {
      referenceNo: string;
      version: number;
      title: string;
      companyName: string;
      employeeName: string;
      baseSha256: string | null;
      entries: CertificateEntry[];
    },
  ): Promise<Buffer> {
    const pdf = await PdfLibDocument.load(source);
    return this.writeCertificate(pdf, details);
  }

  /** Stand-alone certificate, used when an uploaded scan cannot be opened. */
  async renderCertificate(
    details: Parameters<ContractDocumentService['appendCertificate']>[1],
  ): Promise<Buffer> {
    return this.writeCertificate(await PdfLibDocument.create(), details);
  }

  private async writeCertificate(
    pdf: PdfLibDocument,
    details: Parameters<ContractDocumentService['appendCertificate']>[1],
  ): Promise<Buffer> {
    const source = await PdfLibDocument.load(
      await this.certificatePdf(details),
    );
    const pages = await pdf.copyPages(source, source.getPageIndices());
    for (const page of pages) pdf.addPage(page);
    return Buffer.from(await pdf.save());
  }

  /**
   * Signature certificate on the HR document kit: running header, centred
   * title, document facts and one grid per signing act, standard footer
   * labelled "Signature certificate".
   */
  private async certificatePdf(
    details: Parameters<ContractDocumentService['appendCertificate']>[1],
  ): Promise<Buffer> {
    const C = HR_DOC_TOKENS;
    const employeeName = titleCaseIfFlat(details.employeeName);
    const { doc, finished } = createHrA4Document({
      title: `Signature certificate ${details.referenceNo}`,
      author: details.companyName,
      subject: `${details.title} – ${employeeName}`,
      margins: { top: CONTRACT_MARGINS.top },
    });
    const { left, width } = hrDocFrame(doc);
    const savedTop = doc.page.margins.top;
    doc.page.margins.top = 0;
    drawRunningHeader(doc, `${details.title} – ${employeeName}`);
    doc.page.margins.top = savedTop;

    doc.y = savedTop + 4;
    doc
      .font('Helvetica-Bold')
      .fontSize(13)
      .fillColor(C.navy)
      .text('SIGNATURE CERTIFICATE', left, doc.y, {
        width,
        align: 'center',
        characterSpacing: 1.4,
      });
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor(C.text)
      .text(
        `${details.title}  ·  Reference No. ${details.referenceNo}  ·  Version ${details.version}`,
        left,
        doc.y + 3,
        { width, align: 'center' },
      );
    const ruleY = doc.y + 5;
    doc
      .moveTo(left, ruleY)
      .lineTo(left + width, ruleY)
      .lineWidth(1.2)
      .strokeColor(C.navy)
      .stroke()
      .moveTo(left, ruleY + 2.5)
      .lineTo(left + width, ruleY + 2.5)
      .lineWidth(0.5)
      .strokeColor(C.navy)
      .stroke();
    doc.x = left;
    doc.y = ruleY + 16;

    const documentRows: HrGridRow[] = [
      [
        { label: 'Employer', value: details.companyName },
        { label: 'Employee', value: employeeName },
      ],
    ];
    if (details.baseSha256)
      documentRows.push([
        { label: 'Original document SHA-256', value: details.baseSha256 },
      ]);
    drawHrGridSection(doc, 'Document', documentRows);

    const humanize = (value: string) => {
      const text = value
        .replace(/_/g, ' ')
        .toLowerCase()
        .replace(/\b(otp|sms|pin|ip|id)\b/g, (word) => word.toUpperCase());
      return text.charAt(0).toUpperCase() + text.slice(1);
    };
    details.entries.forEach((entry, index) => {
      const rows: HrGridRow[] = [
        [
          { label: 'Name', value: entry.name, strong: true },
          { label: 'Title', value: entry.title || HR_DOC_NOT_RECORDED },
        ],
        [
          { label: 'Method', value: humanize(entry.method) },
          { label: 'Verification', value: humanize(entry.verification) },
        ],
        [
          { label: 'Signed', value: `${eatFull(entry.signedAt)} EAT` },
          { label: 'IP address', value: entry.ip || HR_DOC_NOT_RECORDED },
        ],
      ];
      if (entry.documentSha256)
        rows.push([
          { label: 'Document signed (SHA-256)', value: entry.documentSha256 },
        ]);
      drawHrGridSection(
        doc,
        `${index + 1}. ${entry.party === 'COMPANY' ? 'Employer' : 'Employee'} signature`,
        rows,
      );
    });
    drawHrNote(
      doc,
      'Each signature was applied to the document identified by its SHA-256 fingerprint above. Any change to the signed pages changes the fingerprint and can be detected.',
    );

    drawHrFooters(doc, {
      companyName: details.companyName,
      referenceLabel: `Ref. ${details.referenceNo}  ·  Version ${details.version}`,
      generatedLabel: 'Confidential',
      pageLabel: (page, total) =>
        total > 1
          ? `Signature certificate ${page} of ${total}`
          : 'Signature certificate',
    });
    doc.end();
    return finished;
  }
}
