# Weekly and fortnightly payroll

## Set up a live calendar

1. Apply the pending payroll migrations, including `1799000061000-AddPayrollCycleScheduleDefaults`, with the normal backend migration process. Deploy the matching frontend and backend releases together.
2. In **Payroll → Setup → General**, use **Calendar days** for proration. Under **Calendar schedule defaults**, set each frequency’s payment and cutoff days. Day 1 is the first day of a weekly or fortnightly period. You can choose Weekly or Fortnightly as the starting frequency for new calendars. Under **First live payroll period**, set the earliest period start you intend to open for a new payroll setup. Existing companies can keep their established opening date.
3. In **Statutory**, create a version of PAYE and the pension scheme that applies to the employees. Configure the taxable or pensionable base, employee and employer rates where applicable, thresholds or ceiling, and the weekly and fortnightly methods you will use. Repeat for any other applicable statutory schemes. Enter the authority or approved policy in **Legal reference**, submit the version and have an authorized reviewer approve it. Choose an effective date that covers the first scheduled wage payment. Schedule a new month-to-date rule version for the first payment of a new month.
4. In **Calendars**, create and activate the desired calendar using complete 7- or 14-day periods. Enable **Follow General Settings for scheduled periods** on calendars that should inherit the company days. A calendar with custom days keeps its own schedule until you enable inheritance. Updates apply to scheduled periods, including future extensions. Review adjusted dates for holidays, weekends and manual overrides. Assign the calendar to each employee in **Payroll Enrollment**, complete enrollment approval and confirm eligible wages, applicable pension membership and payment details. Enter base salary and recurring salary structure amounts on a monthly basis.
5. In **Payroll Processing**, open the first live period, calculate and review gross pay, PAYE, pension, employer costs and net pay. Complete the configured review and approval stages, then lock the run. Locking records the statutory amounts and publishes a separate payslip for each employee and run. Reconcile the salary payments and close the period before processing the next one.

**Month to date** uses the scheduled payment date to select the approved version and determine the withholding month. Each run applies the version’s rates, bands and ceiling to the cumulative eligible base and deducts the statutory amounts booked in earlier locked runs. The month starts over when the scheduled payment date enters a new month. **Per pay run** calculates each run on its own eligible base and uses the configured per-run ceiling or progressive bands. Percentage schemes use the approved version’s employee and employer rates.

The salary share uses actual days in each wage month. A fortnight spanning two months earns a share of each month’s contractual salary. Payroll rounds the cumulative wage-month amounts at each pay boundary and pays the difference. The last wage date retains any contractual fractional amount that would otherwise be lost. For example, the calendar shares of a TZS 620,001 basic salary still total TZS 620,001 with whole-shilling rounding. A company can continue to process locked payroll from before the rounding change with the recorded amounts. Start the new rounding method at a wage-month boundary if earlier installments in that month have already been locked.

## Salary paid in a later month

1. In **Payroll Processing → Reconciliation**, record the actual transaction date and evidence. You can also allocate the transaction from the bank statement. The verified salary counts toward closing the run. Its locked payslip keeps the original earnings and deductions and displays the actual payment date.
2. After the full salary is verified, a Finance user with payment confirmation permission who did not record the payments opens **Review withholding months**. Assign the eligible base and statutory amounts for each scheme using the approved calculation or authority evidence. Allocate PAYE to verified payment months. Other schemes can use the scheduled month when their approved treatment calls for it. For a change to previously booked total deductions or employer contributions, complete the existing statutory correction process first. Enter its reference in the withholding review.
3. The next affected payroll uses the approved allocations in its month-to-date calculation. The original run continues to show its booked amounts for audit. A pending review blocks calculation for that employee in the affected months. If a later payroll is already locked, reconcile the affected returns and enter the later payroll reconciliation reference before approving the review. To reverse a reviewed salary payment before later payroll is locked, withdraw the withholding review first.

For Mainland employment income, the withholding obligation is tied to the employer’s payment. Use the approved treatment applicable to each scheme, including pension and employer-only schemes. [Income Tax Act, section 104](https://www.trab.go.tz/uploads/documents/en-1776865642-THE%20INCOME%20TAX%20ACT.pdf#page=109)

## Fictional employees

The examples use synthetic demonstration rules in TZS. Both employees earn a monthly basic salary of **620,000** without other earnings or deductions. The sample pension is **5% employee** and **8% employer**, with a **300,000** month-to-date ceiling. Employee pension reduces the PAYE base. Sample PAYE is zero up to **200,000** of month-to-date taxable pay, then **10%** of the excess. Use approved jurisdiction-specific rules for real payroll.

| Employee | Wage dates in 2027 | Withholding month | Gross | Employee pension | Employer pension | PAYE | Net |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Asha, weekly | 4–10 Jan | January | 140,000 | 7,000 | 11,200 | 0 | 133,000 |
| Asha, weekly | 11–17 Jan | January | 140,000 | 7,000 | 11,200 | 6,600 | 126,400 |
| Asha, weekly | 18–24 Jan | January | 140,000 | 1,000 | 1,600 | 13,900 | 125,100 |
| Bakari, fortnightly | 11–24 Jan | January | 280,000 | 14,000 | 22,400 | 6,600 | 259,400 |
| Bakari, fortnightly | 25 Jan–7 Feb | February | 295,000 | 14,750 | 23,600 | 8,025 | 272,225 |
| Bakari, fortnightly | 8–21 Feb | February | 310,000 | 250 | 400 | 30,975 | 278,775 |

Asha’s second run raises January taxable pay to 266,000. The payroll withholds 6,600. In the third run, only 20,000 of pensionable earnings remains below the pension ceiling, so employee pension drops to 1,000.

Bakari’s second fortnight includes seven days at 20,000 per day in January and seven days at 620,000 ÷ 28 in February. The run pays 295,000 gross in February. January’s booked PAYE and pension are outside the new withholding month.

Run the fictional scenarios without a database from `backend`:

```powershell
npm test -- --runInBand --runTestsByPath src/modules/hr/payroll/services/payroll-submonthly.spec.ts
```

## Negative net pay and carry-forward

In **Payroll → Setup → General**, select **Carry forward** for negative net salary. Under **Deduction carry-forward**, select Staff Finance, approved payroll recoveries, or both. Enter the minimum take-home pay in the company payroll currency. If both sources are enabled, choose which to collect first.

Staff loan and advance installments use their existing account balances. Other eligible amounts, including an approved salary overpayment, use the **Payroll Deductions** register. The case must be approved and its approved category must allow carry-forward. Existing category caps, protected pay, consent and installment schedules still apply. PAYE, statutory pension and ordinary payroll deductions remain in their existing calculation paths.

For example, an employee has TZS 100,000 available after other deductions, an approved recovery of TZS 30,000, and a staff loan installment of TZS 70,000. With approved recoveries first and a TZS 20,000 minimum, payroll applies TZS 30,000 to the recovery and TZS 50,000 to the loan. The remaining TZS 20,000 stays on the Staff Finance schedule. Payroll shows each deferral in the run and the **Deferred Deductions** worksheet. Review or correct any negative net pay that remains after eligible deferrals.

## Storage

| Table | Change |
| --- | --- |
| `statutory_scheme_versions` | `pay_cycle_rules` stores approved calculation methods, per-run ceilings and per-run bands by frequency. |
| `payroll_runs` | Employee results store the version, withholding month, method and eligible base on each statutory line. |
| `published_payslips` | Internal payslips are unique by company, run and employee. Imported payslips retain one record per company, employee and month. |
| `payroll_payment_month_reviews` | Stores reviewed withholding allocations, their source transactions and Finance evidence. |
| `payroll_settings` | `carry_forward_rules` stores eligible sources, collection order and minimum take-home pay. Existing recovery ledgers retain uncollected balances. |

Existing payroll tables and monthly payslips remain in place. After publishing multiple internal payslips in a month, the former one-payslip-per-month constraint cannot be restored without first reconciling that data.
