import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Workbook, type Worksheet } from 'exceljs';
import { Readable } from 'node:stream';
import { PaymentBatchResultDto } from '../dto/payroll-payment-batch.dto';

const required = [
  'line_reference',
  'kind',
  'paid_on',
  'bank_reference',
  'evidence',
];
const optional = [
  'amount',
  'original_reference',
  'statement_id',
  'line_number',
];

/** Import normalized bank results using the same validation as single receipts. */
export async function parsePayrollBankResults(csv: string) {
  let sheet: Worksheet;
  try {
    sheet = await new Workbook().csv.read(Readable.from([csv]), {
      map: (value: string) => value.trim(),
    });
  } catch {
    throw new BadRequestException(
      'The bank result file is not a readable CSV.',
    );
  }
  const columns = new Map<string, number>();
  sheet.getRow(1).eachCell((cell, column) => {
    const key = cell.text.replace(/^\uFEFF/, '').toLowerCase();
    if (![...required, ...optional].includes(key) || columns.has(key))
      throw new BadRequestException(
        'Use the supported, unique bank result column names.',
      );
    columns.set(key, column);
  });
  if (required.some((field) => !columns.has(field)))
    throw new BadRequestException(
      'Required bank result columns: ' + required.join(', ') + '.',
    );
  if (sheet.rowCount > 101)
    throw new BadRequestException('Import up to 100 bank outcomes at a time.');
  const items: PaymentBatchResultDto[] = [];
  sheet.eachRow((row, index) => {
    if (index === 1) return;
    const record = Object.fromEntries(
      [...columns].flatMap(([column, position]) => {
        const value = row.getCell(position).text;
        if (!value) return [];
        return [
          [
            column,
            ['statement_id', 'line_number'].includes(column) &&
            /^\d+$/.test(value)
              ? Number(value)
              : value,
          ],
        ];
      }),
    );
    const dto = plainToInstance(PaymentBatchResultDto, record);
    if (validateSync(dto).length)
      throw new BadRequestException(
        'Invalid bank result in row ' + index + '.',
      );
    items.push(dto);
  });
  if (!items.length)
    throw new BadRequestException('The file contains no bank outcomes.');
  return items;
}
