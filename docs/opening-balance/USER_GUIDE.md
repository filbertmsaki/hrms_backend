# Payroll opening balances

Use **Payroll → Opening balances** to bring in prior payroll totals when the company starts payroll in HRMS mid-year. Use the last day before go-live as the cutoff. Include employees who left during the tax year when they have historical figures to report.

## Prepare a draft

1. Choose **New batch** and select the first live payroll period. The cutoff comes from that period.
2. Select **Download with employees** to fill in employee numbers, names, and available verified identifiers and pension details. Use **Download template** for the blank workbook.
3. Enter the cumulative amounts from the legacy payroll register on **Opening_Balances**, starting at row 5. Enter explicit zeros for required amounts that were zero. Add separate records on **Loans** and **Leave**. Keep the sheet names and row 4 headers. Review the upload results in HRMS with **Status** available in the downloadable error report.
4. Select **Import from Excel** and upload the workbook. Review the detected sheets, results and preview. Download the error workbook for cell-level issues and upload the corrected file. Choose **Replace draft values**, **Only add new employees**, or **Validate only**. Use **Skip employees with row errors** only when you intend to complete those employee records later.
5. For manual entry, filter the employee list to **Not loaded**, choose **Add**, and enter earnings, deductions and employer contributions. Add loan and leave rows where needed. The summary and checks update as you work. Explain changes to saved records and select **Save & validate**.

## Reconcile and lock

1. Open the batch review. Validate the draft and check the employee coverage and months covered. Explain warnings with the source register or other evidence, then **Submit for review**.
2. A separate reviewer enters the amounts from the filings or register and identifies each source. Compare the differences to the company tolerance and record an explanation for material variances.
3. A separate approver checks the timeline, filing totals and supporting evidence. Use **Return to preparer** with a comment when corrections are needed. To finish, record the review comment, confirm the lock, and select **Approve & lock**.
4. Check balances and the first scheduled loan deductions in the relevant employee records. Correct a locked batch with a reviewed reversal and replacement.

Payroll uses the locked opening YTD with processed payroll runs. Opening YTD never creates a salary payment, payslip, or bank file. Use the statutory report’s opening reconciliation amounts alongside the verified filing totals. A cumulative opening figure crossing report periods needs additional source detail for allocation by month or half-year.

For HESLB, use the reference on the employee’s verified payroll membership. Other loans use the matching Staff Finance account reference. The next eligible payroll reads the opening loan installment through its normal deductions. Review accounts with repayments after cutoff before reversing the original loan opening.

## Carry forward unpaid obligations

Open **Payroll → Opening balances → Opening obligations**. Finance prepares one obligations batch per company. Download a JSON example, enter verified source references and independent counts and amounts by type and currency, validate the file, and submit it for independent approval. Use the company’s first live date in the `cutover_on` field. The file supports unpaid statutory liabilities, held wages, historical arrears, employee recoveries, and opening general ledger lines. Post balanced debits and credits that reconcile to the affected liability and receivable accounts.

After posting, use the existing payroll workflows to release wages, pay arrears, and collect recoveries. Use **Record remittance** on an opening statutory liability to enter a verified payment or reverse one. The workspace shows outstanding balances and can download the source, posting and remittance evidence. Historical YTD belongs in the Excel import. For a historical draft containing YTD, download its evidence, reject it, and submit the YTD and obligation rows in their respective imports.

## Go-live settings

An authorized company administrator enables the workflow for the selected first live period after data reconciliation. That period requires an effective locked batch or an explicit **No opening balances needed** waiver and reason. The company keeps the rollout flag disabled until Finance has verified the migrated totals, resolved source gaps and approved rollout.
