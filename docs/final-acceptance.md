# Step 5.6 — Final development verification (v0.9.4)

## Automated results

All 26 Node.js test cases passed locally using synthetic data (Node.js 24, Python 3 PDF renderer, OpenSSL and Poppler). No production data, real provider or public network was used.

| Area | Automated coverage |
| --- | --- |
| Access | Password/OTP, SMS/email contact selection, expiry, session revocation, request origin, role/branch boundaries, inaccessible internal source/database files |
| Masters and booking | Branch/employee/party/vehicle master, company-wide IDs, NAG/weight/fixed-rate, PAID/TO-PAY/CREDIT, 20 concurrent two-branch bookings submitted twice, idempotency and Owner-approved edit history |
| CREDIT | Destination/default tariff, minimum, Owner-only amount/price, operational booking by staff, API/manifest/PDF/report redaction, pending price after approved changes |
| Movement | Load, barcode-number input API, outscan, dispatch, inscan, destination branch and vehicle position, shortage/damage, exception review, delivery and private POD |
| Accounting | Integer paise calculation, configured GST calculation, invoices, allocations, party ledgers, cash/bank/journal/contra, trial balance, posted P&L, outstanding and role restrictions |
| HR | Joining documents, attendance/leave, salary snapshots, partial advance and pending balance, no new loan, fuel and delivery reimbursement, salary slip PDF, simulated WhatsApp acceptance/failure/retry |
| Reporting / printing | A4/A5/thermal formats, document text checks, role-scoped reports and CSV/PDF, chart data and fiscal/operational dates |
| Security / recovery | Authenticated encrypted backup, wrong key/tamper rejection and restore without overwriting; cross-module restore validates shipment, actor, invoice/receipt and counts; restored sessions/challenges cleared |
| Deployment and UI | Local actual production-mode process, synthetic HTTPS proxy with hostname verification, private env templates, health, graceful shutdown; source syntax, unique static IDs, all referenced client scripts/CSS served and source/database paths denied |

The additional cross-module regression creates 21 bookings (20 unique bookings submitted twice concurrently and one CREDIT), approves an edit, applies Owner-only pricing, dispatches and receipts a shipment between synthetic branches, records POD, posts GST invoice and partial collection, checks reports and restores encrypted backup. The concurrency case checks correctness, **not** max throughput or production capacity. PDF tests verify generated output and selected extracted text, not physical printer output. UI asset validation is a static/source check, not a visual or interactive browser test.

## Acceptance gates before a live rollout

Complete on the actual Hostinger KVM 2 VPS (or separately isolated staging) only after purchase approval, actual ownership of timexlogistics.in and DNS/TLS configuration. Keep a synthetic database for staging; do not use real employee or party information until privacy/access controls and storage encryption are verified.

- [ ] VPS provisioned, firewall locked down, public HTTPS certificate valid and auto-renewal tested, app hostname correct, TCP 3000 not exposed, service restart and local health confirmed.
- [ ] Encrypted data volume, independent offsite encrypted backups, backup monitoring, retention and restore rehearsal; recovery key in separate secure custody.
- [ ] Official SMS/email provider/gateway, required DLT arrangements, verified sender domain, real OTP delivery on registered devices. Official WhatsApp Business document gateway, approved template, recipient consent, actual receipt on a synthetic/consenting test account; do not treat acceptance as handset delivery.
- [ ] Desktop Chrome/Edge, mobile Android/iOS and tablet Safari: actual layout, light/dark, sidebar/bottom navigation, forms, role-specific menus, login/logout, password change and OTP.
- [ ] Branch users: create/modify masters according to authorization, book all payment modes and rate types. Disconnect while editing; save is rejected, with no new browser draft or final number. Reconnect and submit, verify actual database confirmation; simulate a lost response and retry the same booking ID, generating only one final number. Older queued drafts remain recoverable; no offline login or offline creation.
- [ ] Owner-approved change: visible pending request (original stays intact); staff cannot approve; after Owner action the request is no longer pending and historical decision/actor is retained.
- [ ] CREDIT: verify staff and manager cannot see or edit amounts/rates via every UI, JSON, report and PDF; Owner applies selected party/location/kg minimum rules.
- [ ] Print real sample billets/manifests on A4, A5 and 58/80 mm thermal devices; verify logo, page breaks, margins and Code128 scanning. Test USB/Bluetooth keyboard scanner with branch Manager and Staff IDs; confirm obvious duplicate/wrong-branch rejection. Scanner is keyboard-style, not camera-based.
- [ ] Shipments: load, outscan, dispatch, inscan, shortage/damage, owner/manager exception review, pending delivery, signature/POD upload and secure download.
- [ ] Owner/accountant approve actual GST rules, invoicing, receipts, ledgers, cash/bank, balance sheet, outstanding and branch P&L. Test opening balances and reconcile sample invoices. Automated GST arithmetic is not confirmation of legal/tax or accounting suitability.
- [ ] Owner/HR approve actual payroll divisor, attendance rules, advance recovery, delivery fuel, pending balance and salary slip/WhatsApp. Confirm staff only see own salary and personal files. Review statutory payroll requirements separately; no automatic PF/ESI/tax or accounting-posting integration.
- [ ] Virus/malware scanning and retention of POD/HR uploads, service hardening, operational monitoring and performance/load acceptance with actual expected branches, users and volumes.
- [ ] Owner signs off each critical flow; record any failed case and fix/retest before enabling real data. Reconcile recovery scenarios and review software limitations in README.

Browser executable and Nginx were unavailable in the development environment. Real browser, hardware, live messaging/TLS, storage and deployment gates remain unchecked; the development version is not a fully accepted production release.


## Read-only release configuration preflight

Run `npm run release-preflight -- pilot` only for an explicitly approved Owner-only private pilot on an already initialized empty database. Run `npm run release-preflight -- full` on the intended full production database, after migration reconciliation. The command reads the restricted production environment and existing SQLite database in read-only mode; it does not create directories, migrate, import, send OTP/messages or deploy. No secret, phone number, email, employee identity, domain or customer records are printed. Exit 2 means a configuration check is blocked. Even when every automatic check passes, liveReady is always false: the operator must complete the manual acceptance gates above and actual HTTPS, OTP, backup, migration and device tests. Do not treat configuration presence as provider verification.
