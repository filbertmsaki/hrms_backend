# Payroll opening balances audit

## Supported workflows

| Area | Current entry point | Ownership |
| --- | --- | --- |
| Employee YTD, loans and leave | Payroll → Opening balances | HR prepares, Finance reviews, and a separate approver locks the batch |
| Outstanding payroll obligations | Payroll → Opening balances → Opening obligations | Finance validates the source controls, posts the opening journal and tracks settlement |
| Employee history | My Finance → Salary history and Payslips | Payroll reporting combines opening evidence with eligible payroll records |
| Opening accounting | Payroll ledger and statutory reminders | Finance follows balances through journals, verified receipts and reversals |

The workbook download offers a blank template, an employee-prefilled template and a batch export. The importer validates employee numbers, company access, cutoff, required amounts, duplicate entries and monetary precision. Derived totals recalculate on the server. Loans and leave post through the existing payroll and HR ledgers when a batch locks. Opening obligations support statutory liabilities, held wages, arrears, recoveries and opening GL entries.

## Data flow

```mermaid
flowchart LR
    Excel[Opening balance workbook] --> Prep[Draft and validation]
    Prep --> Review[Independent review]
    Review --> Locked[Locked employee balances]
    Locked --> YTD[Payroll YTD]
    Locked --> Ledger[Loan and leave ledgers]
    Reported[Preserved historical payroll totals] --> YTD
    Runs[Processed payroll] --> YTD
    YTD --> Reporting[Payslips and payroll reports]
    Obligations[Verified opening obligations] --> Posting[Accounting and payroll posting]
    Posting --> Paid[Wage releases, remittances and collections]
```

## Code and data ownership

- [Employee balances and validation](../../src/modules/hr/payroll/opening-balances/opening-balance.service.ts) own drafts, employee lookups and company-scoped rules. The other opening balance services handle Excel, review and posting.
- [Payroll YTD](../../src/modules/hr/payroll/opening-balances/payroll-ytd.ts) reads locked employee balances, reported payroll totals, processed payroll, independent paid settlements and eligible statements. Coverage dates prevent overlapping amounts from being counted twice.
- [Opening obligations](../../src/modules/hr/payroll/opening-balances/opening-obligation.service.ts) validates source controls and maintains the link to the posted operational records and journals. Remittance reversals retain the original payment and its correcting entry.
- [Opening balance schema](../../src/database/migrations/1799000250001-CreatePayrollOpeningBalances.ts) defines employee balances, period settings, locks, imports, audit history and reported totals. [Opening obligation schema](../../src/database/migrations/1799000180001-CreatePayrollOpeningObligations.ts) defines operational batches, lines, remittances and their links to payroll.

Reported payroll totals retain the employee, currency, period, and exact aggregate amounts available from approved payroll records. Totals crossing a statutory reporting window need independently verified source detail for allocation. The system cannot infer an exact statutory breakdown from a combined historical amount.
