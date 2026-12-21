import ExcelJS from 'exceljs';
import { createFilingTemplateWorkbook } from './statutory-filing-template';

const employer = {
  name: 'Example Employer',
  address: 'Example Address',
  tin: '001123456',
  phone: '+255 700 000 000',
  email: 'payroll@example.com',
  companyRegistrationNumber: '00099',
};
const report = { employer, month: '2027-01', runNo: 'STAT-1' };
const fundMember = [
  '2026-12',
  'Example Employee',
  '0002',
  '00123456',
  135,
  0,
  20,
];

async function reopen(workbook: ExcelJS.Workbook) {
  const saved = new ExcelJS.Workbook();
  await saved.xlsx.load(await workbook.xlsx.writeBuffer());
  return saved;
}

describe('statutory filing templates', () => {
  it('fills the TRA PAYE template using typed values and keeps the reconciliation formulas', async () => {
    const workbook = await reopen(
      await createFilingTemplateWorkbook({
        ...report,
        rows: [
          [
            'Example Employee',
            '0002',
            '012345678',
            'PRIMARY_EMPLOYMENT',
            'RESIDENT',
            'TZ_MAINLAND',
            null,
            100,
            50,
            150,
            0,
            15,
            135,
            0,
          ],
        ],
        verifiedAmounts: [150, 135, 0],
      }),
    );
    const cover = workbook.getWorksheet('Filing details')!;
    const employees = workbook.getWorksheet('PAYE employees')!;
    expect(cover.getCell('C9').value).toBe('001123456');
    expect(cover.getCell('C15').value).toBe('STAT-1');
    expect(cover.getCell('C16').value).toBe('00099');
    expect(cover.getCell('C13').formula).toContain('YEAR(C12)');
    expect(cover.getCell('H9').value).toBe(0);
    expect(cover.getCell('G9').formula).toContain('O7:O1006');
    expect(employees.getCell('D7').value).toBe('012345678');
    expect(employees.getCell('E7').dataValidation.type).toBe('list');
    expect(employees.getCell('O7').value).toBe(0);
    expect(employees.getCell('P7').formula).toContain('Review TIN');
    expect(employees.views[0]).toMatchObject({ state: 'frozen', ySplit: 6 });
  });

  it.each(['NSSF', 'PSSSF', 'ZSSF'] as const)(
    'fills the %s employer and contribution details without changing the payment month',
    async (fund) => {
      const workbook = await reopen(
        await createFilingTemplateWorkbook({
          ...report,
          registration: {
            fund,
            registration_number: '00034',
            region_code: '01',
            employer_vote_number: '00012',
          },
          rows: [fundMember],
          verifiedAmounts: [0, 20, 20],
        }),
      );
      const cover = workbook.getWorksheet('Filing details')!;
      const details = workbook.getWorksheet('Fund members')!;
      expect(cover.getCell('C12').value).toBe('2027-01');
      expect(cover.getCell('C13').value).toBe(fund);
      expect(cover.getCell('C16').value).toBe('00034');
      expect(cover.getCell('C17').value).toBe('01');
      expect(details.getCell('B7').value).toBe('2026-12');
      expect(details.getCell('E7').value).toBe('00123456');
      expect(details.getCell('G7').value).toBe(0);
      expect(details.getCell('I7').formula).toContain('SUM(G7:H7)');
      if (fund === 'PSSSF') {
        expect(cover.getCell('C18').value).toBe('00012');
        expect(details.getCell('J7').formula).toContain('I7/F7');
      } else {
        expect(cover.getCell('C18').value).toBeNull();
      }
      expect(
        workbook.getWorksheet('Field guide')!.getColumn('D').values,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            hyperlink: expect.stringMatching(/^https:/),
          }),
        ]),
      );
    },
  );

  it('extends formulas and reconciliation ranges beyond the blank template capacity', async () => {
    const rows = Array.from({ length: 1001 }, (_, index) => [
      ...fundMember.slice(0, 3),
      `Member${index + 1}`,
      ...fundMember.slice(4),
    ]);
    const workbook = await reopen(
      await createFilingTemplateWorkbook({
        ...report,
        registration: { fund: 'PSSSF', registration_number: '00034' },
        rows,
        verifiedAmounts: [0, 20020, 20020],
      }),
    );
    const detail = workbook.getWorksheet('Fund members')!;
    expect(detail.getCell('E1007').value).toBe('Member1001');
    expect(detail.getCell('I1007').formula).toContain('G1007:H1007');
    expect(detail.getCell('K1007').formula).toContain('B1007:H1007');
    const cover = workbook.getWorksheet('Filing details')!;
    expect(cover.getCell('G9').formula).toContain('I7:I1007');
    expect(cover.getCell('G13').formula).toContain('K7:K1007');
  });
});
