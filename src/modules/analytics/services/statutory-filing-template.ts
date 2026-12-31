import { ConflictException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { join } from 'node:path';
import type { StatutoryFundRegistrationDto } from '../dto/analytics.dto';
import { APP_NAME } from '../../../config/app-brand';

export type FilingRegistration = Omit<
  StatutoryFundRegistrationDto,
  'scheme_code'
>;

type FilingTemplateInput = {
  employer: {
    name: string;
    address: string | null;
    tin: string | null;
    phone: string | null;
    email: string | null;
    companyRegistrationNumber: string | null;
  };
  registration?: FilingRegistration;
  month: string;
  runNo: string;
  rows: ExcelJS.CellValue[][];
  verifiedAmounts: [number, number, number];
};

const templateFirstRow = 7;
const templateLastRow = 1006;
const excelLastRow = 1048576;

function extendSchedule(
  detail: ExcelJS.Worksheet,
  cover: ExcelJS.Worksheet,
  lastRow: number,
) {
  if (lastRow <= templateLastRow) return;
  const pattern = /\b([A-Z]+\$?)1006\b/g;
  const extendRange = (range: string) =>
    range.replace(pattern, (_, column: string) => `${column}${lastRow}`);
  const prototype = detail.getRow(templateLastRow);
  for (let row = templateLastRow + 1; row <= lastRow; row++) {
    const target = detail.getRow(row);
    target.height = prototype.height;
    prototype.eachCell({ includeEmpty: true }, (cell, col) => {
      const next = target.getCell(col);
      next.style = cell.style;
      const validation = cell.dataValidation;
      if (validation) next.dataValidation = validation;
    });
  }
  prototype.eachCell((cell) => {
    if (cell.formula) {
      const column = cell.address.replace(/\d+$/, '');
      detail.fillFormula(`${cell.address}:${column}${lastRow}`, cell.formula);
    }
  });

  const model: ExcelJS.WorksheetModel & {
    conditionalFormattings?: ExcelJS.ConditionalFormattingOptions[];
  } = detail.model;
  for (const formatting of model.conditionalFormattings ?? []) {
    formatting.ref = extendRange(formatting.ref);
  }
  for (const address of ['G7', 'G8', 'G9', 'G12', 'G13']) {
    const cell = cover.getCell(address);
    cell.value = { formula: extendRange(cell.formula) };
  }
}

export async function createFilingTemplateWorkbook({
  employer,
  registration,
  month,
  runNo,
  rows,
  verifiedAmounts,
}: FilingTemplateInput) {
  const lastRow = templateFirstRow + rows.length - 1;
  if (lastRow > excelLastRow) {
    throw new ConflictException(
      'This schedule exceeds the Excel worksheet row limit.',
    );
  }
  const authority = registration?.fund ?? 'TRA_PAYE';
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(
    join(
      __dirname,
      '../assets/statutory-filing',
      `${authority}_Tanzania_HRMS_Template.xlsx`,
    ),
  );
  const cover = workbook.getWorksheet('Filing details')!;
  const detail = workbook.getWorksheet(
    registration ? 'Fund members' : 'PAYE employees',
  )!;
  const guide = workbook.getWorksheet('Field guide')!;
  workbook.creator = APP_NAME;
  workbook.calcProperties.fullCalcOnLoad = true;

  cover.getCell('C7').value = employer.name;
  cover.getCell('C8').value = employer.address;
  cover.getCell('C9').value = employer.tin;
  cover.getCell('C10').value = employer.phone;
  cover.getCell('C11').value = employer.email;
  cover.getCell('C12').value = month;
  cover.getCell('C15').value = runNo;
  cover.getCell('C16').value = registration
    ? registration.registration_number
    : employer.companyRegistrationNumber;
  if (registration)
    cover.getCell('C17').value = registration.region_code ?? null;
  if (registration?.fund === 'PSSSF') {
    cover.getCell('C18').value = registration.employer_vote_number ?? null;
  }
  verifiedAmounts.forEach((amount, index) => {
    cover.getCell(7 + index, 8).value = amount;
  });
  cover.getCell('F10').value = 'Verified HRMS totals are prefilled.';
  // Clear blank-template caches so Excel recalculates them using the exported data.
  for (const address of [
    'C13',
    'G7',
    'G8',
    'G9',
    'I7',
    'I8',
    'I9',
    'G12',
    'G13',
    'G14',
    'G15',
  ]) {
    const cell = cover.getCell(address);
    if (cell.formula) cell.value = { formula: cell.formula };
  }

  extendSchedule(detail, cover, lastRow);
  rows.forEach((values, index) => {
    const row = detail.getRow(templateFirstRow + index);
    values.forEach((value, column) => {
      row.getCell(2 + column).value = value;
    });
  });
  guide.getCell('C7').value = 'Review employer data';
  guide.getCell('D7').value =
    'HRMS fills the company details and report reference. Complete the payment or control reference and preparer where applicable.';
  guide.getCell('C8').value = 'Review verified rows';
  guide.getCell('D8').value =
    'HRMS fills the schedule using the verified statutory report for the selected payment month.';
  if (lastRow > templateLastRow) {
    guide.getColumn('B').eachCell((cell) => {
      if (cell.text.includes('rows 7–1006')) {
        cell.value = cell.text.replace('rows 7–1006', `rows 7–${lastRow}`);
      }
    });
  }
  return workbook;
}
