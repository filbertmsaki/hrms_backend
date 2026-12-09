import type ExcelJS from 'exceljs';

export const payrollReportFont = { name: 'Tahoma', size: 10 };
export const payrollReportMoneyFormat = '#,##0.00;(#,##0.00);0.00';
export const payrollReportMoneyWidth = 25;
export const payrollReportHeaderFill: ExcelJS.FillPattern = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF1F4E78' },
};
const headerRow = 5;
const maximumTitleWidth = 124;
const titleColors = ['FF1F4E78', 'FF1F4E78', 'FF475569', 'FF475569'];
const titleSizes = [16, 11, 10, 10];
const titleHeights = [34, 25, 20, 20];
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
  indent: 1,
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
    properties: { defaultRowHeight: 17 },
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: '1:5',
      showGridLines: false,
      margins: {
        top: 0.35,
        bottom: 0.35,
        left: 0.35,
        right: 0.35,
        header: 0.15,
        footer: 0.15,
      },
      ...pageSetup,
    },
  });
}

function wrappedHeight(text: string, width: number, size: number) {
  // Excel column widths count default-font digits. Allow for padding and
  // wider glyphs, then account for word wrapping and explicit line breaks.
  const capacity = Math.max(1, Math.floor(((width - 3) * 9) / size));
  let lines = 0;
  for (const paragraph of text.split(/\r\n?|\n/)) {
    lines++;
    let used = 0;
    for (const word of paragraph.match(/\S+/g) ?? []) {
      if (used && used + 1 + word.length > capacity) {
        lines++;
        used = 0;
      }
      lines += Math.floor((word.length - 1) / capacity);
      used += ((word.length - 1) % capacity) + (used ? 2 : 1);
    }
  }
  return Math.min(409, lines * (size + 3) + 4);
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
    const size = titleSizes[index];
    cell.value = value;
    cell.font = {
      ...payrollReportFont,
      size,
      bold: index < 2,
      color: { argb: titleColors[index] },
    };
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      wrapText: true,
    };
    row.height = Math.max(
      row.height ?? 0,
      titleHeights[index],
      wrappedHeight(value, width, size),
    );
  });
}

export function stylePayrollReportText(
  cell: ExcelJS.Cell,
  row: ExcelJS.Row,
  width: number,
) {
  cell.alignment = textAlignment;
  if (typeof cell.value === 'string') {
    row.height = Math.max(
      row.height ?? 17,
      wrappedHeight(cell.value, width, payrollReportFont.size),
    );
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

export function stylePayrollReportTable(sheet: ExcelJS.Worksheet) {
  const header = sheet.getRow(headerRow);
  const widths = sheet.columns.map((column) => column.width ?? 12);
  header.height = 26;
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
    header.height = Math.max(
      header.height,
      Math.min(
        409,
        wrappedHeight(cell.text, widths[column - 1], payrollReportFont.size) +
          5,
      ),
    );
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
        cell.alignment = { horizontal: 'right', vertical: 'middle', indent: 1 };
      }
    }
  }
}
