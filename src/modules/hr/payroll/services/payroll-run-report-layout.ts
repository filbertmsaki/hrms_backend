import type ExcelJS from 'exceljs';

export const payrollReportFont = { name: 'Tahoma', size: 10 };
export const payrollReportMoneyFormat = '#,##0.00;(#,##0.00);0.00';
export const payrollReportMoneyWidth = 18;
export const payrollReportHeaderFill: ExcelJS.FillPattern = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF1F4E78' },
};
const defaultRowHeight = 15;
const maximumTitleWidth = 124;
const amountFormat = new Intl.NumberFormat('en', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const headerRule: Partial<ExcelJS.Border> = {
  style: 'thin',
  color: { argb: 'FFB7C9DA' },
};
const tableRule: Partial<ExcelJS.Border> = {
  style: 'thin',
  color: { argb: 'FF64748B' },
};
const headerBorder = cellBorder(headerRule);
const tableBorder = cellBorder(tableRule);
const textAlignment: Partial<ExcelJS.Alignment> = {
  horizontal: 'left',
  vertical: 'middle',
  wrapText: true,
};

function cellBorder(rule: Partial<ExcelJS.Border>): Partial<ExcelJS.Borders> {
  return { top: rule, bottom: rule, left: rule, right: rule };
}

export function createPayrollReportSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  pageSetup?: Partial<ExcelJS.PageSetup>,
) {
  return workbook.addWorksheet(name, {
    views: [{ state: 'normal', showGridLines: true }],
    properties: { defaultRowHeight },
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      showGridLines: false,
      margins: {
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        header: 0,
        footer: 0,
      },
      ...pageSetup,
    },
  });
}

function fitWrappedRow(row: ExcelJS.Row, text: string, width: number) {
  // Estimate lines in Excel's digit-width units using Tahoma's proportional text.
  const capacity = Math.max(1, width - 1);
  const space = 0.55;
  let lines = 0;
  for (const paragraph of text.split(/\r\n?|\n/)) {
    lines++;
    let used = 0;
    for (const word of paragraph.match(/\S+/g) ?? []) {
      const narrowGlyphs = word.match(/[Iijlfrt.,:;!']/g)?.length ?? 0;
      const wideGlyphs = word.match(/[MWmw@%\u2E80-\u9FFF]/g)?.length ?? 0;
      const length =
        word.length * 0.95 - narrowGlyphs * 0.4 + wideGlyphs * 0.45;
      if (used && used + space + length > capacity) {
        lines++;
        used = 0;
      }
      const continuationLines = Math.ceil(length / capacity) - 1;
      lines += continuationLines;
      used += length - continuationLines * capacity + (used ? space : 0);
    }
  }
  const height = Math.min(409, lines * defaultRowHeight);
  if (height > (row.height ?? defaultRowHeight)) row.height = height;
}

export function stylePayrollReportTitles(
  sheet: ExcelJS.Worksheet,
  firstColumn: number,
  lastColumn: number,
  lines: readonly string[],
) {
  // Center wide registers within the first visible section so the title
  // stays near the opening columns regardless of the component count.
  let titleEnd = firstColumn;
  let width = sheet.getColumn(firstColumn).width ?? 12;
  for (let column = firstColumn + 1; column <= lastColumn; column++) {
    const nextWidth = sheet.getColumn(column).width ?? 12;
    if (width + nextWidth > maximumTitleWidth) break;
    width += nextWidth;
    titleEnd = column;
  }

  lines.forEach((value, index) => {
    if (!value) return;
    const row = sheet.getRow(index + 1);
    if (titleEnd > firstColumn) {
      sheet.mergeCells(row.number, firstColumn, row.number, titleEnd);
    }
    const cell = row.getCell(firstColumn);
    cell.value = value;
    cell.font = {
      ...payrollReportFont,
      bold: index === 0,
      color: { argb: index === 0 ? 'FF1F4E78' : 'FF475569' },
    };
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      wrapText: true,
    };
    fitWrappedRow(row, value, width);
  });
}

export function stylePayrollReportText(
  cell: ExcelJS.Cell,
  row: ExcelJS.Row,
  width: number,
) {
  cell.alignment = textAlignment;
  if (typeof cell.value === 'string') {
    fitWrappedRow(row, cell.value, width);
  }
}

function outlineMergedCell(
  row: ExcelJS.Row,
  column: number,
  columnCount: number,
  rule: Partial<ExcelJS.Border>,
) {
  const cell = row.getCell(column);
  const endsMerge =
    column === columnCount || row.getCell(column + 1).master !== cell.master;
  // Separate the borders while keeping the interior of the merged cell clear.
  cell.style = {
    ...cell.style,
    border: {
      top: rule,
      bottom: rule,
      left: cell.master === cell ? rule : undefined,
      right: endsMerge ? rule : undefined,
    },
  };
}

export function stylePayrollReportGrandTotal(
  row: ExcelJS.Row,
  columnCount: number,
  darkBackground = false,
) {
  const rule: Partial<ExcelJS.Border> = {
    ...(darkBackground ? headerRule : tableRule),
    style: 'medium',
  };
  const border = cellBorder(rule);
  for (let column = 1; column <= columnCount; column++) {
    const cell = row.getCell(column);
    if (darkBackground) cell.fill = payrollReportHeaderFill;
    if (cell.isMerged) {
      outlineMergedCell(row, column, columnCount, rule);
    } else {
      cell.border = border;
    }
  }
}

function fitAmountColumns(sheet: ExcelJS.Worksheet, headerRow: number) {
  const widths = sheet.columns.map((column) => column.width ?? 12);
  sheet.eachRow((row, index) => {
    if (index <= headerRow) return;
    row.eachCell((cell, column) => {
      if (cell.numFmt !== payrollReportMoneyFormat) return;
      const value = cell.result ?? cell.value;
      if (typeof value !== 'number') return;
      const width = amountFormat.format(value).length + (value < 0 ? 2 : 1);
      widths[column - 1] = Math.max(widths[column - 1], width);
    });
  });
  widths.forEach((width, index) => {
    sheet.getColumn(index + 1).width = width;
  });
  return widths;
}

export function stylePayrollReportTable(
  sheet: ExcelJS.Worksheet,
  headerRow: number,
) {
  const header = sheet.getRow(headerRow);
  const widths = fitAmountColumns(sheet, headerRow);
  sheet.pageSetup.printTitlesRow = `1:${headerRow}`;
  header.eachCell((cell, column) => {
    cell.fill = payrollReportHeaderFill;
    cell.font = {
      ...payrollReportFont,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    };
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      wrapText: true,
    };
    cell.border = headerBorder;
    fitWrappedRow(header, cell.text, widths[column - 1]);
  });

  const lastRow = sheet.rowCount;
  const columnCount = widths.length;
  for (let index = 1; index <= lastRow; index++) {
    const row = sheet.getRow(index);
    for (let column = 1; column <= columnCount; column++) {
      const cell = row.getCell(column);
      if (!cell.border) {
        if (cell.isMerged) {
          outlineMergedCell(row, column, columnCount, tableRule);
        } else {
          cell.border = index === headerRow ? headerBorder : tableBorder;
        }
      }
      if (index <= headerRow || cell.value === null || cell.master !== cell) {
        continue;
      }
      cell.font ??= payrollReportFont;
      if (typeof cell.value === 'string') {
        stylePayrollReportText(cell, row, widths[column - 1]);
      } else {
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      }
    }
  }
}
