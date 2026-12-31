# Company access and issuer branding

## Android and desktop

In the native app, open **Settings → Company and organization**. The company list comes from the signed-in account's active memberships. An organization overview is available for current appointments. It includes the authorized company directory and, where the workforce reporting grant is enabled, month-to-date workforce totals. A directory-only company displays its name with a **Directory access** label.

A company switch obtains a new access and refresh token, discards the previous profile and company data, then opens the dashboard. The web dashboard and Electron share the account-menu company switch. The Electron smoke test exercises both the organization directory and the selected company's permissions.

## Approve public sign-in branding

Record the company's legal name, registered address, phone, email and registration details in its existing legal settings. A platform administrator can open **Companies → Edit company → Public sign-in branding** to publish or withdraw the brand. Enter an approved logo path under `/uploads/`, a public support email if needed, and an approval reference. The panel uses `GET` and `PATCH /api/companies/:id/sign-in-branding` and checks the current settings version before saving.

Share `/login?company=<company-slug>` for web and Electron or `hrms://login?company=<company-slug>` for Android. A build intended to open a specific company sign-in by default can set `EXPO_PUBLIC_SIGN_IN_COMPANY` to its approved slug. Company sign-in uses the specified company for membership checks and two-factor authentication. The public branding response contains the approved name, legal name, logo and support email. Set `enabled` to `false` to withdraw a published brand.

The organization's workforce reporting and appointment controls continue to use their authenticated endpoints. Account emails use the intended company's issuer when a company is part of the request. HR notification templates use the originating workflow company. Letters, payslips and leave forms resolve the issuer from the owning company's legal settings. Use approved logo assets in the existing company and contract settings.

## Verification

- Use test accounts in two companies with different roles. In Android, switch from Settings and compare the active company, profile, permissions, and organization directory. Open the workspace again after changing an appointment to check the current roster.
- Run the Electron smoke test with `PLAYWRIGHT_ELECTRON=1` and `PLAYWRIGHT_BASE_URL=http://electron-fixture.test`. Select the test named **Electron switches companies and reloads the selected membership grants**.
- Use two company brands and compare their login and recovery screens, account email templates, and generated documents. Use a test mail transport for verification.
