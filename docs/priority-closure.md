# TimeX priority closure and release acceptance

Scope: free/eligible trial, no activation of paid services. Existing owner login is retained. OTP remains temporarily disabled by explicit owner decision; do not represent production identity assurance as complete.

## Internal technical controls

- Owner setup registration has been removed; existing owner is managed through authenticated password and contact maintenance. No bootstrap credentials are stored in code.
- PostgreSQL schema v29: additive period-close, bank reconciliation and explicitly approved GitHub identity tables; transactional migration and metadata health check. Deploy a v28-compatible profile endpoint first, then the v29 release with production migration enabled. Migration rejects unsupported versions and is idempotent.
- Accounting: owner-only forward period close; balance validation and database constraint prevent new historical vouchers. Signed, exact-paise, non-mutating manual bank statement matches; unique matched entry and audit trail. Tax filing, statutory payroll and automated bank feeds are not represented as certified.
- Uploads: 3 MB binary cap, canonical Base64, bounded JSON, decoded/compressed single-frame images and authenticated chunked download for prior larger objects. Optional scanner uses digest-bound positive verdict and fails closed when enabled. A PDF signature alone is not antivirus validation.
- Operational reliability: request correlation IDs, redacted error codes, transient DB 503 responses, bounded connection/lock/statement timeouts, no unsafe automatic write replay. The synchronous compatibility adapter and advisory lock remain deliberately serialized for correctness.
- Booking drafts: locally persisted per authenticated employee, bounded to 100, explicit old-draft warning and confirmed local discard for unresolved drafts. Offline relaunch or privileged login without the server remains deliberately unsupported; reconnect and authenticate before replay. Keep devices trusted; do not clear storage with unresolved drafts.
- Recovery: encrypted consistent export including BLOB attachments, independent restore verification and optional authenticated HTTPS offsite write/readback. No production data uploaded through tests. An external storage provider and independent key are required for live scheduling; a local encrypted archive is not an offsite backup.
- Optional GitHub App login: PKCE S256, signed expiring state, atomic one-use callback, numeric provider identity allowlist, owner-password-gated account mapping, session revocation, and existing OTP policy. No GitHub access-token persistence or automatic user creation.

## Verification gates

Run Node 24, Python dependencies and required PDF fonts. Run `npm test`, `npm run build`, `npm audit --omit=dev --audit-level=high`, and `TIMEX_DISPOSABLE_DB=yes npm run test:postgres:matrix` with a disposable localhost PostgreSQL service. The matrix creates and drops independent temporary databases, never a production database. It covers operational modules, scoped authorization, accounting, migration/recovery, concurrent booking and lock recovery. Use actual production deployment logs and health endpoint to validate successful migration. Browser acceptance and live owner-only actions require authorized test credentials; never enter owner secrets into repository or logs.

## External activation (not enabled by this release)

| Item | Required before activation |
|---|---|
| Email/SMS OTP | Approved sender/gateway, real delivery to verified owner and staff contact, successful login/degraded-provider test; only then set TIMEX_DISABLE_LOGIN_OTP=false and redeploy. Rotate API keys previously shared in chat. |
| GitHub | Register GitHub App, callback `https://<stable-host>/api/auth/github/callback`, set TIMEX_GITHUB_CLIENT_ID, TIMEX_GITHUB_CLIENT_SECRET, TIMEX_GITHUB_LOGIN=true in production; owner explicitly links verified numeric identity in Security & backup. Validate with a test employee first. |
| WhatsApp | Official provider onboarding, consent, approved outbound adapter, real verification of accepted and delivered salary PDF. |
| Independent backup | Provide private authenticated HTTPS PUT/GET object endpoint, retention and independent encryption key. Configure GitHub environment production-backup secrets TIMEX_BACKUP_DATABASE_URL (read-only direct URL), TIMEX_BACKUP_KEY, TIMEX_BACKUP_STORE_URL, TIMEX_BACKUP_STORE_TOKEN, variable TIMEX_BACKUP_ENABLED=true; run manually once and verify real independent restoration before scheduling. |
| Malware scanning | Approved private scanner and data processing authorization; set TIMEX_REQUIRE_DOCUMENT_SCAN=true, TIMEX_DOCUMENT_SCAN_URL and TIMEX_DOCUMENT_SCAN_TOKEN. POST stored bytes with X-Content-SHA256; return JSON {clean:boolean,sha256:string}. Test clean, rejected, unavailable and timeout scenarios. |
| Statutory controls | Accountant validates applicable GST registrations, tax treatment, e-invoicing/filing, payroll calculations/deductions and reconciliations before operational acceptance. |
| Commercial deployment | Verify hosting eligibility and production limits; retain free tier only for eligible non-commercial trial. No upgrade authorized. |
| Physical operations | Verify thermal printer, scanner, real provider deliveries and branch devices with synthetic records before business use. |

No promise of zero defects, production scale, verified live message delivery, statutory compliance, or commercial readiness is made by test success. 
