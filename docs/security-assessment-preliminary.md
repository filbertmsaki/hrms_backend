# Preliminary security assessment — 1 December 2026

## Current local remediation status

**Production sign-off remains open.** The findings below this update describe the original assessment. The current changes and the verification evidence apply to the local worktrees.

| Controls | Local evidence | Remaining work |
|---|---|---|
| SEC-01 SQL injection | Source contains parameterized queries and raw SQL. | Complete the review of dynamic queries and identifier construction. |
| SEC-02 XSS | The inspected Pages Router theme script uses a static string. | Review rendering sinks, rich text, uploaded content and the effective CSP. |
| SEC-03, SEC-11, SEC-13 CSRF and sessions | Secure HttpOnly cookies hold signed credentials in web cookie mode. Chromium exercised legacy cleanup, sign-in, refresh, company switching, reload, a second tab and logout using application transport and storage code with a synthetic issuer. HTTP tests cover origin checks and cookie binding. | Test the final build with database-backed authentication, MFA, SSO, password changes and WebSocket reconnect. Verify a deployed HTTPS origin before rollout. |
| SEC-04 Uploads | Targeted scanner-failure and server-side session checks passed. | Verify a real scanner, private downloads and storage permissions. |
| SEC-05, SEC-09, SEC-10 Object access, permissions and tenant isolation | Permission and list-scope unit tests passed. PostgreSQL tenant, role and leave authorization suites exist. | Run the suites on the changed revision. Verify endpoint coverage, database roles and any applicable RLS policies. |
| SEC-06, SEC-20 Throttling, proxies and HTTPS | Anonymous limits use the resolved client address. Explicit proxy networks and the public Nginx forwarding-header change are in the local worktree. | Verify deployed ingress, direct backend reachability, TLS and headers. Throttling uses per-process storage. Check instance count and shared enforcement if multiple workers serve traffic. |
| SEC-07, SEC-08 Passwords and MFA | Password helper uses bcrypt cost 10. Two-factor policy tests passed. | Verify enrollment, recovery, replay protections and revocation across the deployed clients. |
| SEC-12, SEC-14 Secrets and defaults | Reviewed all 16 remaining backend matches against their historical source. Three empty environment assignments matched the following variable names. Four were holiday keys, four were API examples, two were upstream documentation badges, and three were test fixtures. Both history rescans returned zero. Backend exceptions identify the specific commit, path, rule and line. | Verify deployed secret provisioning independently. These historical matches identified no deployed credential to rotate. |
| SEC-15 CORS | Cookie requests have a separate exact-origin check. | Verify effective origins and preflights for deployed clients. |
| SEC-16 Integrations | Source references payroll and employee-finance webhook integrations. | Inventory inbound and outbound operations and verify authentication, signatures and replay protection where applicable. |
| SEC-17, SEC-18 Diagnostics and logs | The local startup policy rejects enabled application debugging and API docs in production. Device secret-redaction tests passed. | Verify public artifacts, source-map exposure, exception handling and deployed log redaction and retention. |
| SEC-19 Dependencies and release checks | The backend and frontend production dependency graphs returned zero npm audit findings. Targeted transitive updates address glob, minimatch and uuid. ExcelJS workbook round-trip and TypeORM and mailer glob discovery passed. The production deployment workflow enforces dependency, history and static-analysis checks. | Run the hosted release checks on the revision selected for deployment. |

The latest targeted run passed 70 backend tests in 10 suites. The frontend session and authentication checks passed 23 tests in two files. All five CI policy tests passed. The frontend history rescan returned zero findings after limiting the exception to the two reviewed browser storage names. The real Chromium checks ran against synthetic accounts and an isolated local issuer. Full regression and production build results for this revision remain outstanding. The assessment and legal drafts remain local.

## Initial assessment


Production readiness: **NOT APPROVED**. This is an initial, incomplete assessment, not evidence that the 20 controls have been fully audited. Existing uncommitted work in both repositories was preserved. No production system was tested or modified.

## Findings

- **High — anonymous rate limit bypass (SEC-06).** `backend/src/common/guards/user-aware-throttler.guard.ts` previously combined the caller's IP with a newly generated cookie. A client could omit or discard the cookie to obtain a new bucket, bypassing limits on public authentication endpoints including `POST /auth/login` and `POST /auth/2fa/complete-login`. The guard now keys anonymous requests on the IP resolved by Express. A real HTTP integration test shows the third request receives 429 even if the cookie changes or is omitted. This does not establish distributed enforcement or correct production proxy configuration; shared-IP users may share a limit.
- **High — browser-readable authentication credentials (SEC-13).** `frontend/src/lib/session-client.ts` passes both access and refresh tokens into `auth-session-store.ts`, which persists the session through local storage. Other modules directly read token keys. A script running in the origin can read these credentials. A complete cookie-based redesign must cover all clients, login, refresh, logout and CSRF before this can pass.
- **High — production security gate incomplete (SEC-19 and release gate).** Existing backend CI runs lint, typecheck, unit tests and database regression checks, but a complete gate including dependency and secret scans, SAST, DAST, configuration validation and the requested 20-control evidence has not been established. Existing CI is not proof of deployment security.
- **Undetermined — distributed rate limiting and proxy trust (SEC-06/20).** The inspected throttler uses the Nest default storage and the application enables one trusted proxy hop when configured. The actual production topology, network boundaries and multi-instance behavior have not been verified.

## Control register

Statuses are conservative. PARTIAL means only the listed evidence has been reviewed; BLOCKED means required verification or implementation remains. N/A has not been assigned without a complete applicability assessment. Frontend (FE), backend (BE), database (DB), and test evidence marked unverified have not been validated for that control.

| ID | Control | Initial status and finding | Remediation | FE / BE / DB verification | Test evidence | Final |
|---|---|---|---|---|---|---|
| SEC-01 | SQL injection | Unassessed; queries and parameters need full review | None | Unverified / unverified / unverified | None | BLOCKED |
| SEC-02 | XSS | Unassessed; dynamic content and CSP need review | None | Unverified / unverified / unverified | None | BLOCKED |
| SEC-03 | CSRF | Unassessed; authentication architecture requires review | None | Unverified / unverified / unverified | None | BLOCKED |
| SEC-04 | File uploads | Partial: production configuration requires malware scanning; coverage and enforcement not verified | None | Unverified / unverified / unverified | None | PARTIAL |
| SEC-05 | BOLA / IDOR | Unassessed across endpoints and tenants | None | Unverified / unverified / unverified | Existing test files not executed | BLOCKED |
| SEC-06 | Rate limiting | High: anonymous cookie bucket bypass; multi-instance behavior unverified | IP-based anonymous tracker | Unverified / targeted HTTP test / unverified | 1 HTTP integration test passed | PARTIAL |
| SEC-07 | Password hashing | Partial: bcrypt helper uses cost 10; workflows and policies not verified | None | Unverified / unverified / unverified | None | PARTIAL |
| SEC-08 | MFA | Partial: MFA modules exist; bypass, recovery and replay protections unverified | None | Unverified / unverified / unverified | None | PARTIAL |
| SEC-09 | Permissions | Partial: guards exist; coverage and service-layer authorization unverified | None | Unverified / unverified / unverified | Existing test files not executed | PARTIAL |
| SEC-10 | Tenant isolation / RLS | Unassessed; searched migrations for RLS policy declarations without matches; database roles and live policies not inspected | None | Unverified / unverified / unverified | Existing test files not executed | BLOCKED |
| SEC-11 | JWT / sessions | Partial: JWT bearer validation and session checks exist; full lifecycle and claims unverified | None | Unverified / unverified / unverified | None | PARTIAL |
| SEC-12 | Secrets | Unassessed; backend environment files inspected only for Git tracking, not contents; full history and integrations need scanning | None | Unverified / unverified / unverified | None | BLOCKED |
| SEC-13 | Browser token storage | High: access and refresh tokens persisted in local storage | None | Known failure / unverified / unverified | Code inspection | FAIL |
| SEC-14 | Default credentials | Partial: production validates access and refresh secret lengths and distinctness; provisioning unverified | None | Unverified / unverified / unverified | None | PARTIAL |
| SEC-15 | CORS | Partial: backend has an origin allowlist and production requires configured origins; behavior unverified | None | Unverified / unverified / unverified | None | PARTIAL |
| SEC-16 | Webhooks | Unassessed; integration inventory and signature verification required | None | Unverified / unverified / unverified | None | BLOCKED |
| SEC-17 | Debug and source maps | Unassessed; production artifacts and endpoint exposure need review | None | Unverified / unverified / unverified | None | BLOCKED |
| SEC-18 | Sensitive logs | Unassessed; logging and infrastructure need full review | None | Unverified / unverified / unverified | None | BLOCKED |
| SEC-19 | Dependencies | Unassessed; npm audit attempted for both projects but did not return during assessment | None | Unverified / unverified / unverified | Scans incomplete | BLOCKED |
| SEC-20 | Headers and HTTPS | Partial: backend configures Helmet; actual production HTTPS, headers and proxy boundaries unverified | None | Unverified / unverified / unverified | None | PARTIAL |

## Evidence and remaining work

- Executed: backend `npm test -- --runInBand user-aware-throttler.guard.spec.ts`: 1 suite, 1 test passed. This uses a real local Nest HTTP server and in-memory throttler; it is not a multi-instance or deployment test.
- The initial version of the new test failed because of a Supertest import mismatch; corrected and rerun successfully.
- A full endpoint-by-endpoint authorization and injection audit, tenant integration tests against an isolated PostgreSQL database, frontend and backend regression tests, production build inspection, SAST, DAST, secret/history scanning, dependency scanning, and actual deployment configuration validation remain outstanding.
- Verify proxy hop counts and prevent direct backend access before relying on `req.ip`; deploy shared rate-limit storage and verify cross-instance behavior. No claims are made about infrastructure or external credential rotation.
- Implement a fail-closed release gate only after the controls and their real integration evidence exist. No migrations were applied and no production deployment was performed.
