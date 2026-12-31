# Intercompany transfer workflows

Open **Movements → Intercompany**, then open the case. Source HR approves the request and receiving HR accepts it against the verified receiving employee profile. Finance reviewers use **Company workflow handoffs** to review local records and follow the links into their existing company workflows. Each Finance reviewer records the company’s decision and approval reference before the source company completes the case.

| Workflow | Company records checked |
| --- | --- |
| Leave | Local leave balances, or the exit leave settlement and encashment items associated with the completed source separation. Source Leave must resolve an exit leave draft before completion. Approved leave amounts can remain pending in the local payroll or final settlement workflow. |
| Loans and advances | Local accounts and exit recoveries for the linked source separation. Outstanding accounts and recovery records remain with the issuing company. |
| Wage holds and releases | The local payroll hold and release records and any active hold on the employee payroll profile. Outstanding payments and subsequent releases remain with the company that recorded the hold. |
| Final settlement | The settlement for the linked source separation, or verified legacy final salary and closed settlement items. Where a final settlement is due, a draft, submitted, rejected, or void settlement prevents completion. An approved settlement can remain in the source payment workflow. |
| Payroll enrollment | A legal-employer change or same-employer transfer requires source payroll to end before the receiving effective date and a receiving enrollment approved for that date with no overlap. During a secondment the source remains the payroll employer and the host cannot have an overlapping paid enrollment. |

For a legal-employer change or separation and rehire, select the completed source offboarding record with a last working day before the receiving start date. Record the final settlement decision alongside the other Finance decisions. Completion rechecks both companies after obtaining the payroll lifecycle locks and records the final evidence and employment history in each company. Process local payments, recoveries, leave adjustments, and enrollment changes in the corresponding company workflows.

`GET /api/intercompany-employment-handoffs/:id/workflows` requires company-wide intercompany Finance access and returns only the caller’s company records. The source reviewer sees the category of any receiving-side blocker. Completed transfers show their recorded workflow evidence alongside links to the owning company’s current workflows. Historical transfers completed before workflow evidence was recorded retain their original approvals and history.

PostgreSQL fixtures cover secondments, same-employer transfers, employer changes, and separation and rehire. They check that a host payroll overlap and an unapproved source settlement block completion, that each company sees only its local records, and that completed evidence preserves the recorded status after later workflow changes. [PostgreSQL scenarios](../test/leave-http-authorization.e2e-spec.ts)
