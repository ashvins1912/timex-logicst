# TimeX Logistics — requirements baseline

## Finalized Step 1
- Single company, TimeX Logistics; multiple branches.
- One company-wide sequential bilty number, not independent branch serials.
- Booking modes: NAG (packages), weight, and fixed rate.
- Bilty printing: all requested size options; exact sizes and layouts to be confirmed during print implementation.
- Full accounting system, including double-entry ledgers and GST billing.
- Online and offline booking, with owner approval required for booking changes.
- Manifest management and PDF printing, consignment tracking.

## Finalized Step 2
- Golden Brown + Black + White; light and dark modes.
- Left sidebar on desktop, bottom navigation on mobile.
- Dashboard with all reports and graphs as their modules become available.
- Employee ID, password and OTP login.
- HR: staff records, attendance and salary.
- Offline bilty: temporary unique ID, reconciled to the final company-wide number only on successful online sync.

## Delivery stages
1. Foundation (implemented): authentication, OTP delivery adapter, branch-aware dashboard, initial database, responsive UI.
2. Masters (partly implemented): branch and employee master UI, company-wide permanent employee IDs, Owner/Admin/Staff permissions, account activation, transfers, password reset and first-login password rotation, basic audit events. Routes, account recovery and richer audit reporting are later work. Party and vehicle masters are delivered in Step 4.3.
3. Booking and offline sync (implemented for an open, previously authenticated browser tab): branch party and vehicle masters, IndexedDB outbox, idempotent client ID, transactional central sequence, NAG/weight/fixed-rate charges, payment-mode labels, approval queue and audit log. Offline IDs are never final references. Full offline reload and live browser testing remain pending.
4. Bilty and manifest PDF (Step 4.4 implemented): approved logo, A4/A5/58 mm/80 mm printing, vehicle manifest, loading, outscan, dispatch, destination inscan; Step 4.5 implements internal shipment tracking, receipt exceptions, delivery and POD.
5. Accounts and GST (Step 4.6 foundation implemented): double-entry vouchers, chart of accounts, freight invoices, explicit receipt allocation, branch P&L and account reports. Statutory configuration, purchases, reconciliations, return filing and accounting acceptance remain pending.
6. HR: attendance and payroll.
7. Reporting, security review, deployment, backups, training and acceptance testing.

Technology decision for this first milestone: Node.js 24 and SQLite for simple local testing. Evaluate a managed transactional database before multi-branch production rollout. Identity/OTP provider, actual branch names, hosting and printer acceptance still need confirmation. Do not use this foundation for live operational/accounting data until later stages and acceptance tests are complete.

## Step 4.2 implementation decisions
- ID format: TX-000001 onward, globally sequential and independent of branch, designation or role. Existing IDs are preserved, including when a staff member transfers.
- Owner manages all branches and non-owner employees. Admin manages Staff employees within the Admin's assigned active branch. Staff has no master write or employee-list permission. Branch status is preserved instead of deletion.
- Registered OTP contacts are assigned by authorized managers; real contact verification and OTP provider integration must be completed before live usage.
- Employee Master holds basic employment identity and access fields. Sensitive onboarding documents, attendance, salary and banking fields belong to the later HR module.


## Step 4.3 implementation decisions
- Party master is branch-scoped; party code unique within a branch, vehicle registration unique across the company. Admin and Owner manage masters; Staff can read their own branch masters and book. Vehicle selection is optional until manifest.
- Freight = NAG × rate, kg × rate or fixed amount, plus optional other charges. Decimal kilograms and rounded integer paise. No GST tax computation or ledger posting at this step. PAID/TO-PAY/CREDIT is a booking label.
- Final bilty serials start at 1 or the highest existing number plus 1. Draft UUID and original capture time are retained. Final booking date is the server date in India at successful sync.
- Local durable queue stores booking IDs, destination, goods, charges and draft data on a trusted browser. It is not encrypted or a substitute for a server backup. Automatic sync is attempted while online and authenticated; manual sync can retry flagged drafts. No unauthenticated/fully offline login. Server-side retries validated; actual offline browser flow still needs device testing.
- Owner approves or rejects every booking edit; branch, final bilty number and initial sync identity never change. Historical party details are snapshotted. Legacy unextended consignments remain viewable but cannot be edited through this UI.

## Step 4.4 implementation decisions
- Use the selected TimeX black-road logo with company name on bilty and manifest PDFs. A4/A5 portrait, 58/80 mm grayscale thermal, A4 landscape manifest. Barcode encodes the final bilty number; manual and keyboard-scanner entry supported.
- Manifest number M-000001 onward is company-wide. Vehicle capacity and current branch are enforced. A draft assignment locks a consignment against edits; draft cancellation releases it.
- Loading then outscan of every item precedes dispatch. Destination inscan requires exact package count; receipt completion updates vehicle location. All scans are audited and replay-safe. One leg per consignment; transfers and split delivery remain deferred. Shortage, damage and delivery/POD are implemented in Step 4.5. Manifest processing is online only.

## Step 4.5 implementation decisions
- Internal bilty/barcode tracking with branch-scoped access, movement history and paginated pending/delivered/exception reports. No live GPS; later customer tracking uses a separate private-code endpoint (see README).
- Record actual received NAG (including zero), damaged NAG and discrepancy reason. Owner or destination Admin may resolve with final confirmed counts and a required note; original receipt remains intact. Closed zero-count exception is never a delivery.
- One final delivery for actual confirmed received quantity with mandatory PDF/JPEG/PNG POD (3 MB maximum after image compression), receiver, date/time and employee audit. POD is stored in the database with a SHA-256 hash and served as private attachment; malware scanning and retention still need production design. No split delivery, transfers, returns or financial adjustment.
- Schema v5 backfills existing full-count receipts. Test fixtures only; hardware and live browser acceptance remain pending.

## Step 4.6 implementation decisions
- Branch-scoped double-entry chart of accounts, exact paise arithmetic, immutable vouchers with Owner-only reversal, confirmed debtor and explicit actual receipt. PAID/TO-PAY/CREDIT do not stand for accounting settlement. No fabricated opening data or automatic posting of existing bookings.
- Owner-approved branch GST profile with rate, FCM/RCM/exempt, local tax type and manually confirmed place of supply. Company FY invoice serial, GST review PDF with shipment fields, duplicate invoice prevention and billed-booking lock. GST legal eligibility, IRN, returns, credit/debit notes and other compliance require review and later integration.
- Trial balance, party/general ledger, cash/bank books, invoice-wise outstanding, GST register, balance-sheet view, branch P&L and branch comparison. Invoice allocation on individual receipt only; advanced reconciliation, opening advance adjustment, purchases, period closing, statutory statements and cross-branch elimination are deferred.
- Accounting restricted to Owner only (v0.6.2), including mixed reports; Owner controls tax setup and reversal. Schema v6 migration, synthetic tests and PDF review only.

## Step 4.6 tariff enhancement (v0.6.1)
- CREDIT party-specific location/default rate, weight/NAG/fixed basis, minimum freight per bilty; extra charges added after minimum. Active specific destination takes precedence over default. No invented rates.
- Owner alone maintains rates and fills or views CREDIT amounts. Manager/Staff select the designated credit billing party and book with pending pricing, without financial fields. Server validates revision and blocks mismatch. Old bookings and invoice values preserved, offline stale quotes require explicit review before retry.
- Schema v7 and tests cover party/destination matching, minimum and above-minimum weights, fixed/NAG modes, branch access, changed rate rejection, idempotent replay, owner edit and designated invoice party.

## Step 4.6 CREDIT privacy (v0.6.2)
- Owner-only tariff entry and viewing, CREDIT amount entry and viewing, invoice, accounts and mixed report access.
- Staff/Manager can book and sync without price, then perform logistical operations. Owner sets price separately, including after dispatch; pending pricing blocks invoicing.
- Server-side redaction in booking/edit/manifest responses and PDF; aggregate suppression. Schema v8 retains prior amounts; prior downloaded documents are not revocable.

## Step 4.7 HR management (v0.7.0)
- Employee ID-linked joining record, two references, acknowledgment names, owner verification and private categorized document uploads.
- Owner and branch Manager attendance for authorized staff; self-view attendance, paid/unpaid leave request, manager/owner decision with attendance conflict checks.
- Owner-only salary setup and payroll finalization, salary advance/loan disbursement and outstanding, manual monthly recovery, bonus and deductions, immutable salary snapshot and employee-private A4 salary slip PDF, actual payment reference.
- All eligible calendar dates must be recorded; calendar-day pro-rata is the current development policy. Real payroll rules, statutory deductions, leave accrual, reversals, biometric attendance, account voucher integration, storage protection and production acceptance are deferred. No actual data prefilled.

## Step 4.7 update (v0.7.1)
- Employee/vehicle fuel register with fuel amount, litres, odometer and reference; company expense default, explicit recoverable fuel advance option (Owner only).
- Owner-recorded direct partial advance/loan repayments and salary deductions, outstanding and duplicate/over-recovery validation.
- Finalized salary slip month-end opening, issues, direct payments, payroll debit and pending advance/loan balances; separate fuel summary. Prior slip snapshots preserved. Schema v10.

## Step 4.7 update (v0.7.2)
- Remove new loan and loan deduction options/UI/API; preserve historical loan data only. Owner-selected partial advance installments, explicit final installment following earlier recovery, pending advance balance on new payment slip.
- Employee verified WhatsApp number and consent; automatic private PDF submission on recording paid salary, Owner retry, stable delivery idempotency key and status. Deployment requires confidential WhatsApp Business provider adapter and credentials; actual provider delivery not connected. Schema v11.

## Step 4.7 update (v0.7.3)
- Owner-managed delivery staff fuel expense register with employee/branch, date, route, optional personal/other vehicle and distance, receipt/reference and actual expense amount; separately paid or payroll reimbursement.
- Separate from salary advance and Vehicle Fuel Register. Paid expense is informational; unpaid reimbursement adds to total payment only, not net salary or advance. New payment slip/WhatsApp PDF includes expense split and total, and prevents double reimbursement after finalization. Schema v12.

## Step 4.8 — Reports & analytics (v0.8.0)
- Dashboard-linked branch/date reports and charts: booking, status, payment modes, both party sides, vehicles, delivery, shortage/damage, employee activity, posted P&L, invoice outstanding, salary and delivery fuel.
- Operational date basis explicitly labeled; booking cohorts use current status, outstanding uses selected end date, payroll uses finalized month end. Owner-only financial metrics and exports including all CREDIT figures. Staff see their branch operations and own employee activity.
- Server-scoped CSV and branded landscape PDF; date/row caps and client table pagination. Real data and hardware/browser acceptance, backups, rollout, production security review remain pending.

## Step 4.9 — Backup and security (v0.9.0)
- Owner-only encrypted manual backup/download, automatic daily backup when running and configured, administrative session revocation and filtered audit history.
- Authenticated archive and safe restore CLI into new file, clearing old sessions; never overwrite a live database. Schema v13.
- Production configuration rejects missing HTTPS origin, OTP provider/secrets, private backup directory and invalid key/schedule. Live disk encryption, independent offsite storage, retention, malware scanning, disaster-recovery rehearsal and live acceptance remain deployment responsibilities.

## Step 5.1 — Cloud VPS deployment preparation (v0.9.1)
- Provider-neutral systemd service, private environment example and Nginx HTTPS reverse-proxy template; no cloud purchase or DNS change.
- Local minimal database health check, graceful SIGTERM shutdown, explicit absolute persistent DB path in production and opt-in trusted loopback proxy client-IP rate limiting.
- Production-like startup/shutdown and proxy tests with synthetic settings. VPS/domain, real certificate, actual OTP/WhatsApp providers, encrypted disk/offsite backup storage and browser/hardware acceptance must be completed before live data.

## Step 5.3 — Domain and SSL preparation
- Hostinger KVM 2 selected; proposed dedicated employee app subdomain, DNS A-record procedure, HTTP-only ACME bootstrap, HTTPS redirect and renewal webroot.
- No domain or VPS purchased; final domain availability, live DNS, certificate issuance/renewal and acceptance tests pending.

## Step 5.4 — Selected-host deployment rehearsal (v0.9.2)
- Owner chose preferred domain timexlogistics.in; proposed app.timexlogistics.in employee hostname. Generate host-specific templates into a new private directory without overwriting or network effects.
- Isolated HTTPS proxy rehearsal checks hostname rejection, secure cookies, origin, role limits, encrypted backup and logout. Real Nginx/DNS/certificates/OTP, hosting payment and live browser acceptance remain pending.

## Step 5.5 — SMS/email OTP and official WhatsApp Business preparation (v0.9.3)
- Registered primary and optional alternate OTP contact; login channel choice only with a valid password; contact changes revoke existing sessions/challenges. Schema v14; backup restore compatibility maintained.
- Owner-only messaging configuration status, validated HTTPS gateway contracts, explicit OTP acknowledgement and stable confidential WhatsApp PDF outbox idempotency.
- Provider choice/setup, SMS DLT onboarding where required, sending email domain verification, official WhatsApp Business gateway and approved document template, real message delivery and handset confirmation remain pending.

## Step 5.6 — Final development verification (v0.9.4)
- All 26 local automated tests pass, including concurrent duplicate-safe multi-branch booking and end-to-end workflow to encrypted recovery, and UI asset/source-path checks.
- No schema or business-policy changes. Final live acceptance and owner sign-off remain pending; see docs/final-acceptance.md.

## Operational date cutoff
- Booking and manifest dates change daily at 02:00 AM IST (including month/year boundaries); 00:00–01:59 belongs to the prior operating date. Store actual event times separately. Report defaults follow the operative clock: booking/manifest reports keep the 2 AM cutoff; calendar-based delivery, receipt and financial reports include actual IST dates. Employee activity includes both the operational booking date and actual scan/delivery dates so new events do not disappear between midnight and 2 AM. Explicit date filters are unchanged.


### Step 4 continuation — Booking Details search
- Booking Details queries run on the server before pagination and include exact numeric bilty lookup (including zero-padded search input), booking business date, payment type and booking status, combined with the existing branch permissions. Users can page through historical records rather than search only the latest 250. UI includes a 50-record page and matched NAG, PAID booking amount and TO-PAY booking amount; these are not actual collection balances. CREDIT values are never included in these booking totals.
- Existing bilty serials and booking data are unchanged. Exact preservation of leading zeros on import, courier namespaces (81/82/83/84 and staff-specific serial prefixes), actual source migration, and real phone verification remain pending; no AppSheet or production change.


### Courier serial development
- Courier families: BLUE DART 81, BLUE DART RTO 82, DTDC 83, DTDC RTO 84. Owner configures an immutable 01–99 employee lane; server appends a 5-digit serial. No manual number field or assignment while offline. The existing idempotent temporary ID is reused on retry. SQLite transaction locks numbering and global unique constraint prevents duplicate bilties.
- The regular company-wide series stays separate. Courier records do not enter booked PAID/TO-PAY totals. Weight and NAG are retained; rate is pending and no charge is posted. Courier tariff/billing remains a separate next step.
- No production issuance before a reconciled migration. Preserve original displayed identifiers, verify staff lanes with the saved AppSheet mapping, reject collisions and seed last-issued serials including removed numbers before go-live. The current AppSheet remains authoritative.

### Private migration preflight
- Run `node migration-preflight.js PRIVATE_EXPORT.json` on a **private local export**, never commit the export. Format is JSON object with `bookings` array (`row,id,bilty,type,source,dest,from`) and `courierMapping` array (`id,family,bilty`). IDs and displayed bilty numbers **must be strings**, not Excel-coerced numbers.
- The read-only tool returns exit 2 for blockers or warnings; `--details` shows row/ID/number references for authorized operator reconciliation. It reports duplicate immutable IDs, duplicate exact bilty text, numeric-key collisions (e.g. padded vs unpadded), reserved-series conflicts, absent routes, mismatches and lower bounds for each issued courier lane. It does not save or change any records. No party, address, phone or monetary details are printed.
- Current integer primary bilty representation cannot safely import padded identifiers. Final migration must store original text as the authoritative printed/scan/search identifier, with immutable source booking ID and an explicit collision resolution process. Separate current AppSheet source snapshots, mapping history and unconfirmed historical billing; do not invent a new bilty or change delivered/collection state. Sequence lower bounds include mapped historical numbers; do not seed production until cutover is authorized and the source is frozen/reconciled.

### Exact legacy bilty identifiers (schema v16)
- `consignments.bilty_no` now preserves either a generated integer or an exact text identifier; a unique expression index compares visible identifier text. The same numeric digits with different leading zeroes remain distinct. Source Booking IDs have their own unique mapping table; no record is imported or rewritten by the schema change.
- Exact search is authoritative. Older convenience lookup with a prefixed zero is allowed only when no exact stored identifier exists and the matching generated bilty is numeric. Tracking and scans resolve the identifier to the immutable consignment ID and then apply existing branch checks. PDF and barcode use exact displayed text. Manifest snapshot results are joined back to the immutable consignment, rather than coercing text through the old integer-affinity snapshot column.
- New regular and courier numbers ignore nonnumeric legacy text and reserve existing digit-based numbers. Full migration still requires resolving exact duplicates, route blanks, historical billing validation, and verified cutover; no live numbering from two apps simultaneously.


### Private trial migration staging
- Export the exact 38-column To-Pay Bookings schema and 5-column Courier Bilty Number Mapping schema. Preserve each source row, including displayed text plus raw user-entered and effective values for each cell. Capture the snapshot time and both headers; do not fetch external POD images or treat URLs as instructions.
- `node migration-stage.js PRIVATE_SNAPSHOT.json PRIVATE_TRIAL.sqlite` loads only into a private 0700 staging directory/database. It refuses an existing operational database. The snapshot schema is `{capturedAt,headers,rows:[{row,cells:[[formattedValue,userEnteredValue,effectiveValue],...]}],mapping:{headers,rows}}`.
- Source Station blanks stay blank in the source payload and NULL in the staging source column; no guessed branch. Preserve duplicate exact displayed billties as separate source rows, flag them and hold them from operational promotion. Staging is never exposed to staff. Source ID, displayed bilty, payment and delivery state remain exact. Row hashes and full raw-cell readback verify every staged value. Identical snapshot retries are idempotent.
- Run `node migration-review.js PRIVATE_TRIAL.sqlite [snapshot hash] [--details]` locally against the verified private trial. It read-only checks row checksums and returns counts for missing source/parties, date and quantity issues, courier KG, historical PAID payment/actor evidence, delivered TO-PAY receipt evidence and held collection reconciliation. Optional details contain only source row numbers and review codes, no customer data. Keep the original raw values untouched; default dates on pending shipments are not proof of delivery. Even unflagged rows require approved party/branch mappings and historical billing reconciliation before production; no cash, invoice or rate is fabricated.
- A passed trial validates the copy and source counts, not production readiness. Re-export and re-reconcile current data before any approved cutover. Only operationally authorized branch mappings, exact duplicate resolution, complete financial/party mapping, secured role checks and a freeze of existing issuance can permit production migration. Never commit user snapshots, databases, or generated private reports.
