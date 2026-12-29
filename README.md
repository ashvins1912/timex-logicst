# TimeX-logistics-

[React + PostgreSQL deployment, cost limits and portable exports](docs/vercel.md) · Run `npm run dev:react` for the React workspace after local setup. The original SQLite deployment remains available.
TimeX Logistics – Multi Branch Transport, Booking, Tracking, Account and HR Management Software.

## Monorepo structure (v1.0.0)

This repository is organized as an **npm workspaces monorepo** with clear separation between the backend API, React UI, database layer, shared domain logic, PDF renderer, deployment config, and tests:

```text
apps/
  api/        # Node.js HTTP server, route handlers, services, CLI tools, static assets
  web/        # React 19 UI (esbuild bundler, local dev server, Workbook Data Hub)
packages/
  db/         # SQLite/PostgreSQL schema (v30), migrations, cloud adapters, one-time workbook seeder
  shared/     # Shared validators and domain helpers (bilty IDs, pricing, dates, location scope)
  pdf/        # Python PDF generator (print_pdf.py)
api/          # Thin Vercel serverless shims (index.js, render.py)
config/       # timex.properties.json and VPS/Nginx/systemd templates
docs/         # Architecture, operations, billing, HR, and deployment documentation
tests/        # Automated unit, integration, RBAC, and workbook preset tests
```

## One-time Excel workbook extraction & preset seeding

Extract all operational sheets from `TimeX_To-Pay_Booking_Test.xlsx` (69 sheets, 6,876 archived rows, normalized `workbook_bookings`, `workbook_routes`, `workbook_vehicle_gps`, `workbook_staff_attendance`, `workbook_billing_rates`, `workbook_cash_deposits`, plus core `branches`, `vehicles`, and `parties`) and preset the database **once only** (atomic & idempotent via `workbook_presets` lock):

```sh
# Seed SQLite (TIMEX_DB or data/timex.sqlite)
npm run db:seed -- /path/to/TimeX_To-Pay_Booking_Test.xlsx

# Seed PostgreSQL (requires DATABASE_URL and migrated schema v30)
npm run db:seed -- /path/to/TimeX_To-Pay_Booking_Test.xlsx --postgres

# Check preset lock status
npm run db:seed:status
```

Re-running `npm run db:seed` returns `{ "skipped": true, "reason": "already_preset" }` without duplicating or overwriting any data. You can also set `TIMEX_AUTO_PRESET_FILE` on server boot to apply a workbook preset once automatically. Raw `.xlsx` files, extracted JSON bundles, and SQLite databases are gitignored to prevent leaking customer/operational data.

### Workbook Data API & React Hub

- `GET /api/meta` — App version, schema version (`30`), DB dialect, and preset status.
- `GET /api/workbook/status` — Preset fingerprint, lock status, and table row counts.
- `GET /api/workbook/overview` — Booking volume, NAG/weight totals, payment modes, top destinations, daily trend, attendance breakdown, and Owner-only finance totals.
- `GET /api/workbook/bookings` — Filterable, paginated register across all imported bookings (CREDIT amounts redacted for non-owners).
- `GET /api/workbook/routes` — Route mappings and latest vehicle GPS snapshots.
- `GET /api/workbook/attendance` — Filterable, paginated staff attendance records.
- `GET /api/workbook/rates` & `GET /api/workbook/deposits` — Owner-only billing rates, courier minimums, and cash deposits.
- `GET /api/workbook/sheets` & `GET /api/workbook/sheets/:name` — Paginated archive explorer across all 69 sheets (owner-only guard on finance sheets).
- Open **Workbook Data** in the React workspace to explore every dataset with tabs, search, filters, charts, and pagination.

## Step 4.6: Double-entry accounting and GST freight billing
Node.js 24, SQLite, responsive HTML/CSS/JavaScript; no external npm dependencies. Employee ID + hashed password + one-time code sign-in, protected dashboard, 8-hour sessions, logout, branch-scoped reporting, light/dark themes, desktop sidebar and mobile bottom navigation. The initial database is empty, not populated with invented company information. Branch and employee management is now available in the authenticated workspace.

### Local development
1. Install Node.js 24 and Python 3. Install PDF dependencies with `python3 -m pip install -r requirements-pdf.txt` (use a virtual environment if needed). Hindi PDF fields require Pillow with RAQM and the Noto Sans Devanagari font (set `TIMEX_DEVANAGARI_FONT` if not installed at its default Linux path). Set `TIMEX_PYTHON` to the Python executable if needed. Install Poppler (`pdftotext`) for PDF privacy tests. Run `npm test`.
2. Create the first owner from a private terminal. Supply a unique employee ID, owner name, registered OTP contact and a strong password through environment variables (do not commit credentials). Example Bash:
   ```sh
   export TIMEX_OWNER_ID='TX-OWNER'
   export TIMEX_OWNER_NAME='Owner'
   export TIMEX_OWNER_OTP_DESTINATION='your-registered-contact'
   read -rs -p 'Owner password (12+ characters): ' TIMEX_OWNER_PASSWORD; echo
   export TIMEX_OWNER_PASSWORD
   npm run create-owner
   unset TIMEX_OWNER_PASSWORD
   ```
3. Start locally using `TIMEX_DEV_OTP=1 npm start`. Visit http://127.0.0.1:3000. Sign in using the owner credentials; during local testing only, the OTP appears in the private server terminal. No live SMS/email is sent in this mode.
4. For a production deployment, set NODE_ENV=production, TIMEX_OTP_SECRET (random 32+ characters), TIMEX_OTP_WEBHOOK (HTTPS URL) and TIMEX_OTP_WEBHOOK_TOKEN. The webhook must deliver JSON {destination,channel,code,expiresInSeconds} to the employee's verified contact and respond with HTTP success and JSON {"accepted":true} only on provider acceptance. See docs/messaging.md. It is not connected to a provider yet. Serve via an HTTPS reverse proxy; port 3000 binds to loopback and sessions use Secure cookies in production. Do not expose the development server or console. Review proxy rate limits, backups, account provisioning/recovery, auditing and deployment security before using real business data.
5. TIMEX_DB can override the local database path; data/ is intentionally excluded from Git.

### Branch and employee management (v0.2)
- Sign in as the owner. Open **Branches** to create a location with a unique immutable code, name, city/state, address/phone and active status. Editing and activation/deactivation are supported; inactive branches remain available for historical owner reporting. Deactivate or transfer all active employees before deactivating a branch.
- Open **Employee Master** to create an Admin or Staff account. The server assigns a permanent company-wide ID in the form TX-000001, TX-000002, etc. Provide a name, branch, designation, joining date, registered email or international-format mobile number for OTP, and a unique temporary password at least 12 characters long. Convey credentials securely; never email or commit passwords. On first OTP-verified sign-in, employees must replace their temporary password, then sign in again.
- Owner can create/edit/deactivate Admin and Staff accounts in any branch, transfer employees and reset passwords. The single bootstrap Owner cannot be modified through the master UI. Admin can view their branch and manage Staff in that branch only; they cannot create or modify an Admin, transfer a Staff member to another branch, or change branches. Staff can view only their own branch dashboard and change their own password. Server APIs enforce all boundaries independently of navigation.
- Employee activation, role, OTP contact, branch changes and password resets revoke existing sessions and pending OTPs. Password changes are also audited and invalidate sessions. Records are never hard-deleted. Master changes record actor, action, target and time in SQLite; an audit viewer and before/after history are future work.
- Existing v0.1 databases migrate in place on startup (schema version 2). Legacy employee roles become Staff. Existing IDs and references remain unchanged; a legacy Staff account without an active assigned branch cannot sign in until an Owner assigns one. Back up the database before upgrading. Use the tested single-process local server for this development phase.

### Party, vehicles and bilty booking (v0.3)
- Owner and branch Admin manage branch party records (unique code within branch, name, city, address, phone, optional GSTIN format-only field) and vehicles (company-unique registration, vehicle type, capacity in kg, active/inactive). Staff may read their branch masters for booking, but cannot change them. Branch and master identifiers are immutable; disable obsolete records rather than deleting them. Receiving a completed manifest updates the vehicle’s current branch.
- Open **Bilty booking** while online to load active branches and parties. Select consignor, consignee, destination, goods, optional vehicle, packages (NAG), weight in kg, rate basis, rate in rupees, other charges and payment mode (PAID/TO-PAY/CREDIT). Both parties must belong to the booking branch. Owner may book in any active branch; Admin/Staff only in their own.
- Calculation: NAG × rate, weight in kg × rate per kg, or a fixed freight amount. Weight uses thousandths of a kg; monetary arithmetic uses integer paise, with freight rounded half-up to the nearest paisa. Other charges are added to freight. Amounts are explicitly **exclusive of GST**; accounting vouchers, GST billing and explicit receipt allocation are available in v0.6; freight booking itself does not post revenue or cash. Payment mode is an operational label, not proof of payment.
- A single SQLite transaction creates the consignment and allocates the next company-wide bilty number, starting after the highest existing number. Numbers are never assigned offline. Booking date is the server's operational India date at sync (2:00 AM IST cutoff); original draft capture time is stored separately. Party details and vehicle registration are snapshotted for later printing.
- Offline: after successful online sign-in and loading the booking context, keep the authenticated app tab open. New bookings are first written to a durable IndexedDB outbox on that browser, each with a UUID temporary reference (TMP-...). Reconnection and periodic retries submit drafts to the server with the same ID; use Sync now to reattempt any flagged error. A lost response can safely be retried: identical ID + creator + payload returns the original bilty. A changed payload or creator is rejected. No duplicate final number or booking is made. The server revalidates branch access/master status, so rejected drafts stay in the queue. Re-enable a valid master or contact an owner if access has changed. Do not manually rebook until checking whether the first attempt succeeded.
- Queued drafts are private to the application UI's employee ID but stored locally without device encryption. Use a trusted, dedicated device/browser profile and secure it; clearing browser data destroys unsynced drafts. Reopening or signing in requires a connection; no offline login or full offline reload, and offline drafts cannot sync while signed out. On re-login with the same employee, the persistent queue resumes. Live offline browser behavior has not yet been visually/end-to-end tested; server idempotency and numbering are covered by automated tests.
- Existing synced bookings are not directly editable. Select **Request edit**, provide changes and a reason. Only the Owner may approve/reject in **Approvals**. The original booking stays unchanged until approval, which updates it without renumbering; old/proposed data and decisions remain in the database. The initial booking request's idempotency key remains valid after approved edits.
- The dashboard now reflects actual synced bookings and branch totals. Lists show the latest 250 bookings/approval requests for the selected scope; future pagination/reporting will expand history.
- Existing 0.2 databases migrate to schema version 3, retaining all IDs and balances; back up first. No real employee, branch, party or vehicle records have been added. Live OTP provider, production deployment, production tax configuration, accounting acceptance and HR remain pending.

### Bilty printing and manifest (v0.4)
- Open **Bilty booking** and choose A4, A5, Thermal 58 mm or Thermal 80 mm to open an authenticated PDF with the TimeX black-road logo, company name, final bilty number and Code 128 barcode. The PDF is generated directly by the server; print it or save it in your PDF viewer. Thermal output is grayscale with content-dependent paper length. English and Hindi fields are supported; unsupported scripts are rejected explicitly. Individual printer hardware and browser print settings require acceptance testing.
- **Shipment Inscan / Outscan**: on the Manifest page, choose the scan direction and scan the final bilty barcode with a keyboard-style USB/Bluetooth scanner, or type its number. The server automatically resolves its assigned manifest. Branch managers (Admin) and Staff operate within their own branch; the Owner operates company-wide. Inscan requires actual NAG confirmation. Existing loading/dispatch and duplicate protections apply.
- Open **Manifest**. Choose the origin, destination branch and available vehicle; select synced, unassigned consignments with positive weight and no pending edit request. Total weight cannot exceed the vehicle capacity. Each draft receives a company-wide manifest number; cancelling a draft releases those bookings. Assigned bookings cannot be edited.
- At the origin: scan or enter each final bilty number to record loading, then outscan. Dispatch becomes available only after all bilties are loaded and outscanned. The destination branch can access incoming manifests after dispatch; scan each bilty and enter its actual package count. Actual received and damaged NAG are required for discrepancies, repeated identical scans are idempotent, and all receipt scans complete the manifest and move the vehicle to the destination branch.
- Owner has company-wide access; Admin and Staff operate only within their branch. The manifest PDF is A4 landscape with repeated headers, vehicle and branch details, consignment totals, status and signature fields. Scan events record actor, time and branch.
- This phase supports one manifest leg per consignment, exact-count receipt, manual input or a keyboard barcode scanner. Shortage/damage and delivery/POD are now supported as described below. Transit/reloading, cancellation after loading, split delivery and camera scanning remain future work. Offline booking sync remains as in v0.3; manifest and scan operations are online only.
- Existing databases migrate to schema version 4 without renumbering old bookings. Back up before upgrading. The automated tests cover workflow permissions, duplicate scans, capacity, migrations and PDF generation. No physical printer or live multi-branch operational testing has been completed.

### Tracking, delivery and POD (v0.5)
- Open **Tracking** and enter or scan the final bilty number. Movement history records booking, manifest creation, loading, outscan, dispatch, inscan, exception resolution and delivery, with branch, employee ID and timestamps (displayed in IST). Owner can search company-wide; Admin and Staff can view shipments booked by their own branch or dispatched to it. This is authenticated internal tracking, not live GPS.
- **Customer tracking**: the separate `/track` page requires exact printed bilty number plus a private 20-character code. In Bilty booking, authorized outgoing-branch staff or Owner can issue a code, replace it or revoke it. A code appears once, is stored only as a hash, and expires after 90 days. Share it privately with the customer; no automatic messages are sent. Public results contain only bilty, destination, confirmed operational status and timestamp when known. No vehicle/GPS, staff, party, amounts or POD data appear. Rate limits apply; old codes stop working after rotation/revocation. This page is not deployed until the HTTPS server goes live.
- Reports: Pending delivery (including open exceptions), Shortage / damage (original discrepancy retained after review), Delivered and All shipments. Reports are server-filtered and paginated 100 per page. Dashboard metrics continue to be attributed to the booking branch, while Tracking includes assigned destination shipments. Open/closed exceptions are shown separately.
- Inscan accepts received NAG from 0 to booked NAG and damaged NAG from 0 to received NAG. If any shortage or damage occurs, a reason is mandatory; identical retries are safe, changed receipt data is rejected. All consignments must be accounted for (including zero-count exception receipts) before completing a vehicle manifest. Its completion does not imply delivery or full receipt.
- Owner or destination Admin (Branch Manager) can resolve an exception with actual final counts and a required explanation, after investigation. Original receipt counts remain unchanged and the correction is audited. A final zero receipt closes the exception without delivery. A positive settled count permits delivery of the confirmed quantity, including damage only after explicit review and receiver acknowledgment. This is operational exception review, not a financial loss adjustment, insurance claim or accounting settlement.
- Owner, destination Admin and destination Staff may finalize one delivery after inscan and resolution of any exception. Enter receiver name, actual delivered NAG (must match confirmed received count), optional remarks and a mandatory signed POD file. Accepted formats are PDF, JPEG or PNG, maximum 3 MB after client image compression. Server checks basic file signature, file size and base64 validity, stores bytes and SHA-256 hash in SQLite, and serves an authenticated attachment download (not inline). Add malware scanning, retention policy and encrypted backup before production; authentication is not an antivirus scan. No public POD access or file replacement, split delivery or return workflow at this stage.
- Server saves delivery, file and audit record atomically, rejects repeated delivery and records shortage/damage histories. If a response is lost, search the bilty before retrying. Shipping and delivery operations remain online-only.
- Schema version 5 migrates prior exact-count inscans to full-count receipts, preserving all final numbers and manifest history. Branches with pending delivery or unresolved receipt cannot be deactivated. Tests use synthetic records; browser/physical hardware testing and production deployment remain pending.

### Accounting and GST billing (v0.6 development foundation)
- **Accounts** and **GST billing** are restricted to Owner only as of v0.6.2 (including combined reports, to prevent disclosure of private CREDIT amounts). Admin and Staff can still use operational booking and scans. Owner can access any branch, create ledgers, post vouchers, bill consignments, compare branch profit/loss, configure GST and reverse non-invoice vouchers.
- A branch chart of accounts contains Cash, Bank, Freight Income, tax liabilities, major expenses, capital and one ledger per party. Create additional cash/bank accounts or general asset/liability/equity/income/expense ledgers. This is a single-company branch accounting system; it is not a copy of Tally or a complete ERP. Add a verified opening journal for non-bank/cash balances and use suitable receipt/payment against opening equity for opening cash/bank. The system creates no invented balances or entries during migration.
- Receipt, Payment, Contra and Journal vouchers post balanced debit/credit lines using exact integer paise. Every posted voucher has an immutable ID, date, narration and employee. Identical request ID retries return the existing voucher; changed payloads are rejected. Owner can reverse a non-invoice voucher with a reason and date; the original remains intact. Do not post manual freight revenue again for a bilty already invoiced. Invoice adjustments, credit/debit notes, accounting period locks and approval of postings are not implemented.
- **GST billing** requires a real Owner-approved supplier profile (legal name, registered address, GSTIN, state code, SAC, explicit FCM/RCM/exempt treatment and rate, SGST or UTGST). No default GST rate or liability is assumed. GSTIN is checked for format, not government registration status. Confirm place of supply and treatment with an accountant; the state code selects IGST versus local split only for this limited domestic workflow. GST is calculated in paise, rounded half-up at invoice total, with any odd paisa in the local component assigned to SGST/UTGST. RCM stores the rate but collects/posts no output GST; exempt mode has zero tax. CBIC invoice rules reference: https://cbic-gst.gov.in/gst-invoice-rules.html and CGST Rules 46/54.
- Select one billing party associated with every selected unbilled bilty; 1–50 bilties per invoice. Vehicle registration and party address are required; a pending edit or already-billed bilty is blocked. GST profile changes require refreshing/reconfirming. Each invoice is snapshotted with an annual company series TXYY-NNNNNN; an invoice posts debit to the party, credit to freight income and any supplier-charged GST to liability ledgers. Booking PAID/TO-PAY/CREDIT labels are displayed but **do not** imply receipt or automatically choose the debtor. The authorized operator confirms the liable billing party. Previously billed consignments cannot be changed through booking approval.
- Invoice PDF is an A4 review copy with logo, legal supplier and billing party, GST details, service code, bilty reference, consignor/consignee, gross weight, goods, vehicle, origin/destination, totals and signature line. It must be reviewed before statutory issue. Multi-registration tax compliance, e-invoice/IRN, e-way bill, GST returns, statutory invoice correction, exemptions/RCM eligibility, ITC and government verification/integration are not yet implemented.
- Allocate a Receipt voucher to an invoice using its invoice ID, debiting cash/bank and crediting the billed party. Partial receipts reduce outstanding; over-allocation and receipt date before invoice date are rejected. A reversed receipt reopens its outstanding. Unallocated receipts/advances remain party ledger credits and are not automatically applied to invoices; advance adjustment and multi-invoice receipt allocation remain future work.
- Reports: period trial balance, party/general ledger and running balance, individual cash/bank book, balance sheet view as of closing date, branch P&L and all-branch comparison, voucher register, GST invoice register and invoice-wise outstanding as of the selected date. Profit is posted income less posted expenses (output GST excluded), not a verified statutory report. Purchase bills/payables, AP aging, inventory, depreciation schedules, TDS, consolidation/elimination of interbranch transactions, reconciliation, import/export and statutory financial statement formats are deferred. General liabilities and expenses can be recorded using manual balanced vouchers.
- Schema v6 creates accounting tables without generating historical finance entries or renumbering earlier bilties/manifests. Post actual verified invoices/receipts or opening balances explicitly before use. Tests use synthetic data only; real GST setup, CA review, testing in browser and deployment/backup/security review remain essential.

### Credit Rate Master (v0.6.1)
- Only Owner can maintain branch-wise rate contracts for each credit party. Specify a destination text (case, surrounding and repeated whitespace normalized) or leave it blank for the default contract, choose Per NAG, Per kg or Fixed freight, enter rate and minimum freight per bilty. No actual customer rates are prefilled. The matching active destination rule overrides the active default rule. If a party has configured contracts but none applies, the booking is blocked rather than silently using a manual rate.
- In CREDIT booking choose the billing party (consignor or consignee; consignor default). For Owner, the matching contract fills rate basis and rate. Admin and Staff cannot view or enter monetary details; their CREDIT bilties are pending Owner pricing. Freight = max(calculated freight, minimum freight); separately entered other charges are added afterward. GST remains excluded at booking. Parties that have never had a Rate Master entry can still use the old manual-rate flow. PAID and TO-PAY are unchanged.
- The server enforces the selected rule ID/revision, correct rate and billing party. Final bilty stores the contract snapshot, original calculation, minimum and billed freight. Rate Master changes affect new bookings only; billed or manifested shipments remain locked. Owner-approved edits use a current confirmed tariff. CREDIT invoices must use the designated billing party for new bookings; older CREDIT bookings without this designation retain the earlier selection behavior.
- Offline drafts use the previously loaded rate context. If the tariff has changed or is missing at sync, the draft remains pending with an error, and no final bilty is created. Review rate reloads the current tariff and requires explicit confirmation before retrying the same temporary ID; previously successful retries return the original bilty. This does not support offline tariff management.
- Rate names use exact normalized destination text; route aliases, distance/zone slabs, volumetric weight, effective-date schedules and tiered quantity rates are not implemented. Minimum applies to each bilty, not to an entire invoice or month. Schema v7 leaves existing booking amounts, IDs and invoices unchanged. Test records only; real tariffs must be entered by Owner, and full live-browser/offline acceptance is pending.

See [finalized requirements and roadmap](docs/requirements.md). Source code is not a hosted software deployment.


### Owner-only CREDIT pricing (v0.6.2)
- Staff and Managers can create and sync CREDIT bilties with operational fields, choose the billing party, and perform loading, dispatch, scans and delivery without rate or amount access. The server discards any monetary input from those roles and marks pricing pending. The final bilty number is allocated normally.
- Owner sees pending CREDIT bilties first in the booking list; use **Fill CREDIT amount** to apply the active location/default contract or manually price a party with no contract. Minimum freight applies per bilty; GST is separate. Owner can price an unbilled shipment even after dispatch or delivery, with revision checks and an audit event. Pending CREDIT cannot be invoiced.
- Booking lists, sync acknowledgments, edit requests, manifests, and bilty/manifest PDFs redact CREDIT money for non-owners. Mixed-manifest totals are withheld to prevent subtraction-based disclosure. Accounting and GST reports are Owner-only because they currently combine payment types. Staff/Manager changes to/from CREDIT are denied; approved operational edits to CREDIT require Owner repricing.
- Schema v8 preserves previously priced amounts and existing numbering. Test role boundaries and PDF text, including direct API attempts. Prior printed/downloaded copies and browser drafts created before the upgrade cannot be retroactively revoked; keep Owner devices and local drafts private. Production browser acceptance remains pending.

### Step 4.7 — HR & Salary (v0.7.0)
- HR & salary uses existing Employee Master IDs and branches. Employee/Owner manage private joining forms: contact, date of birth, address, emergency contact, qualification, experience, two references and applicant/manager/accounts-head/owner acknowledgment names. Only Owner verifies the form; employee edits or document replacement clear verification. Names are not digital signatures. Signed joining forms and passport photos can be uploaded as documents.
- PDF/JPG/PNG uploads (3 MB per category): photo, identity, address, education, experience, bank, signed joining form, other. Re-upload replaces the existing document in that category. Files remain private in the SQLite database, served as no-cache attachments only to their employee or Owner; branch Manager cannot access another employee's personal files or salary. File signature and size checks are not malware scanning. Production requires encrypted storage, controlled backups, retention rules, and malware scanning before collecting actual sensitive documents.
- Owner can manage all attendance; branch Manager records present, half day, absent and weekly off/holiday for their assigned staff. Employees see their own attendance and request paid/unpaid leave; Owner or the applicable Manager approves/rejects (no staff self-approval). Conflicting or overlapping leave is rejected; approval records the leave dates in attendance. Date ranges support bulk entry. Staff cannot mark their own attendance.
- Owner sets effective-month basic salary and allowance, records actual advance/loan disbursement with reference, enters bonus or other deductions with reason, and specifies recoveries each month. Recovery cannot exceed outstanding or funds issued by month end. Employee can see only their own pay rates, balances and slips. No automatic loan interest, installment schedule or statutory tax/PF/ESI calculation is assumed.
- Payroll preview pro-rates basic and allowance by paid calendar-day units / calendar days in the month (present, weekly off and approved paid leave = 1, half day = 0.5, absent/unpaid leave = 0). Dates before joining earn nothing. Record every eligible day in a completed month and resolve leave before payroll. This is a configurable-business-policy decision pending owner review; currently there is no selectable working-day divisor or termination-date proration. Owner confirms the preview; changed amounts require a new review. Finalized snapshots cannot be duplicated, edited or affected by later salary/attendance changes. Salary slip PDF includes TimeX logo, gross, deductions, recoveries, net and payment status. Owner records actual salary payment reference separately.
- HR does not automatically generate accounting vouchers, statutory filings or bank transfers; post verified salary/advance/loan entries separately in Accounts. No payroll correction/reversal workflow, biometric/GPS punch or leave entitlement accrual, and no actual employee records or salary rates are preloaded. Schema v9 preserves prior records. Automated access, migration, payroll and PDF tests use synthetic data; browser/production payroll policy acceptance remains pending.

### Step 4.7 update — Fuel and partial advance recovery (v0.7.1)
- HR & salary → Fuel register records employee, vehicle, date, litres (three decimals), actual fuel amount, optional odometer, and pump/receipt reference. Owner enters records; employee may view their own only. Company expense is the default and is not deducted from salary. Owner can explicitly designate a recoverable employee fuel advance, which adds one linked advance disbursement (never deducted twice). Actual fuel costs are not automatically posted to accounting.
- HR & salary → Advance & loan → Partial repayment / debit records actual direct repayments in any part amount with reference. Payroll advance and loan recoveries remain separate fields for salary-funded repayment. Both reduce outstanding; duplicate request IDs and repayments that exceed date-specific or later outstanding balances are rejected. Do not enter the same recovery in both forms.
- New finalized salary slips show month-end opening, disbursements (including fuel advance), direct repayments, salary recoveries and pending balances separately for Advance and Loan; fuel recorded and recoverable fuel total are shown for the month. Later transactions cannot alter a finalized slip. Backdated finance/fuel entries into or before finalized payroll periods are blocked until a correction workflow is implemented. Existing pre-v0.7.1 slips retain their original amounts and explicitly indicate that pending balances were not captured.
- Schema v10 preserves existing records; tests use synthetic data, verify part recoveries, over-recovery protection including later entries, fuel expense vs advance, month-end snapshots, PDF text and migration. Browser acceptance and accounting integration remain pending.

### Step 4.7 update — Advance-only salary and WhatsApp (v0.7.2)
- New loan creation, loan repayment and salary loan deductions are disabled both in UI and API; existing historical loan rows/slips are preserved for review and are not automatically converted to advances. They do not appear as new advance balances. New salary PDFs include only advance issuance, installments, separate direct repayments, and month-end pending advance; fuel remains separate.
- Owner chooses each salary advance installment. No automatic full balance deduction: the first recovery must be partial. Clearing the remainder in payroll requires earlier repayment during the outstanding cycle and explicit final-installment confirmation. Actual separate cash repayments can still be recorded at their real amount. Over-recovery and duplicate posting checks remain.
- Owner enters each employee's verified international WhatsApp number (e.g. +91 followed by the mobile number) and records consent in HR & salary → WhatsApp contact. This is separate from OTP login contact. Recording actual salary payment queues a private PDF for automatic send to the verified consenting employee; only Owner can initiate/retry a send. An accepted provider submission is not proof of handset delivery. A revoked consent or changed number blocks sending a previously queued slip. No public PDF link is exposed.
- Delivery adapter: configure `TIMEX_WHATSAPP_WEBHOOK` (HTTPS endpoint of the company's approved WhatsApp Business document-message service) and `TIMEX_WHATSAPP_WEBHOOK_TOKEN` as server-side environment secrets. POST sends JSON `{to,idempotencyKey,filename,mimeType,documentBase64,salaryMonth}` with Bearer authorization and Idempotency-Key header. The provider adapter must deliver the actual PDF to the recipient with an approved WhatsApp Business template/consent workflow, deduplicate the stable key even on retries, and return JSON `{"messageId":"provider-accepted-id"}` only on successful acceptance. Treat the PDF as confidential; do not log document content or recipient details. The application persists pending/sending/accepted/failed status, supports Owner retry on failed or unconfigured delivery, and does not reverse actual salary payment on delivery failure. An absent provider leaves jobs pending; installing a provider allows manual retry. Live WhatsApp credentials, provider account/template configuration and actual end-to-end delivery have not been connected or tested. The server-side adapter was tested using a synthetic provider that fails then accepts.
- Schema v11 preserves prior payroll. Accounting posting and production browser acceptance remain deferred.

### Step 4.7 update — Delivery staff fuel reimbursement (v0.7.3)
- HR & salary → Delivery fuel expense is separate from Vehicle Fuel Register and Salary Advance. Staff using personal bikes, company vehicles or other transport can be recorded without selecting a Vehicle Master ID. Owner records actual delivery date, employee/branch, area/route, optional vehicle, distance and bilty/receipt reference, and actual fuel expense amount. No rate per km or standard daily allowance is assumed. Staff/Manager can view only their own expense; Owner records and reviews all.
- Two settlement choices: already paid separately (actual payment date/reference required), or reimburse with salary. Owner can record a pending reimbursement as separately paid before payroll finalization; once the salary has been finalized, its included reimbursement cannot be paid separately through this register. Amounts already paid and pending reimbursement appear separately. Duplicate requests are rejected/replayed safely; record a given expense in one fuel register only to avoid double accounting.
- New immutable payment slip snapshots show delivery fuel total, amount paid separately, reimbursement payable with salary and total payment (net salary + unpaid reimbursement). Business fuel reimbursement never increases or reduces salary advance and does not change the net salary calculation; a separately paid expense is not added to salary payment twice. The existing WhatsApp outbox sends the same paid PDF once configured.
- Schema v12 preserves prior salary and fuel data. Entries for finalized salary periods are locked; earlier slips do not gain retroactive expense lines. Actual accounting voucher integration, per-km tariff configuration and live provider/browser acceptance remain pending. Tests cover personal vehicle, role isolation, duplicates, direct expense settlement, stale preview, PDF and simulated WhatsApp delivery. No real expense data entered.

### Step 4.8 — Reports and advanced dashboard (v0.8.0)
- Dashboard → Reports & analytics opens 13 report types: daily booking, current shipment status, PAID/TO-PAY/CREDIT, consignor-wise and consignee-wise NAG/weight, vehicle-wise manifests, delivery performance, shortage and damage, employee activity, posted branch P&L, invoice outstanding, salary payment register and delivery staff fuel expense. Every report supports an India-local date interval and branch scope; salary register is company-wide because earlier snapshots contain the historical branch name rather than branch ID.
- Booking/status/payment/party reports select booking dates; their shipment statuses are current, not an as-of reconstruction. Vehicle manifest uses creation date and origin; cancelled manifest loads are excluded. Delivery uses actual delivery date and destination branch, shortage/damage uses receipt date and original counts with current exception resolution. Employee activity uses actual actor and recorded action branch, including transfers. Owner-only finance differentiates booked amounts (excluding unpriced CREDIT, not actual collection) and posted P&L; outstanding is invoice balance as of To date including earlier invoices. Payroll/fuel are separate operational registers, not automatic accounting entries.
- Owner sees all branches and financial reports. Managers/Staff see only their own branch's operational counts; all payment-mode monetary figures (including CREDIT and mixed totals) are Owner-only. Staff employee-performance report shows their own activity only, and delivery report suppresses other employees' identities. Role scope applies on server for JSON, CSV and PDF; no client-only redaction.
- Report cards and charts aggregate the selected period; charts display latest/top 12 when larger. Table pages display 100 rows; CSV exports full filtered result (UTF-8 Excel-compatible, formula-prefix escaping; not XLSX). Landscape A4 PDF includes TimeX logo and report scope, up to 500 rows; CSV supports up to 10,000 grouped rows. Date range max 366 days; larger requests ask for narrower filters. Tests cover role/branch scope, India date boundaries, actual counts, owner-only money, CSV injection protection, PDF redaction, outstanding and fuel. No schema change. Browser/device acceptance, backup/restore and production deployment/security review remain pending.

### Step 4.9 — Security, audit and encrypted backup (v0.9.0)
- Owner-only **Security & backup** screen lists and creates authenticated AES-256-GCM encrypted SQLite snapshots, downloads encrypted archives, reviews active employee sessions and revokes non-owner sessions and pending OTP challenges. Staff/Admin cannot access these endpoints. A valid private backup directory and a separately held random 32-byte key are required.
- The automatic backup scheduler checks every minute and creates at most one successful snapshot per India-local day, at or after 02:00 IST by default, while the server is running. No automatic deletion or remote backup service is configured. Manual snapshots are available at any time. A failed backup is surfaced in status.
- Audit viewer covers authentication outcomes, sign-out, backup actions, session revocations, recorded master/booking/HR changes, manifest events, deliveries and vouchers, with date/source filters. This is not an immutable or comprehensive access log.
- Restore is deliberately server-operator-only. The CLI authenticates and integrity-checks the archive, restores into a new SQLite filename (rejecting existing database or sidecar files) and clears old sessions/OTP challenges/rate limits. Never overwrite or activate a recovery database before reconciliation. See [deployment and recovery checklist](docs/deployment.md).
- SQLite schema v13 adds security audit records; the live file gets private permissions but is not encrypted at rest by the app. Production needs encrypted storage, independent offsite backup copies, secret management, HTTPS and an actual OTP provider. The WhatsApp integration still requires a real provider. Automated tests use synthetic data, not production records; browser/device and deployment acceptance remain pending.

### Step 5.1 — VPS deployment preparation (v0.9.1)
- Install templates in `deploy/` and instructions in [deployment checklist](docs/deployment.md): Linux service, private environment, Nginx TLS reverse proxy, persistent storage, local health check and graceful stop. The production process requires an absolute DB path. Trusted loopback proxy addresses are opt-in, with Nginx overwriting the client-IP header.
- Local production-mode tests use synthetic settings only. No VPS or domain has been purchased, and there is no live deployment yet.

### Step 5.3 — Domain and SSL preparation
- [Domain and TLS setup](docs/domain-ssl.md) documents the proposed dedicated employee hostname, DNS, ACME-only HTTP bootstrap, TLS cutover and renewal. Hostinger KVM 2 is the selected provider/plan; the domain registration was verified 28 December 2026; VPS provisioning remains pending.

### Step 5.4 — Deployment rehearsal (v0.9.2)
- The preferred domain is timexlogistics.in; proposed employee app hostname app.timexlogistics.in. Run `npm run prepare-deployment -- ./timex-release-config` to generate selected-host configuration into a new directory (no live changes; secret placeholders only). See [deployment checklist](docs/deployment.md).
- Automated tests additionally require OpenSSL for a disposable, isolated TLS proxy rehearsal. This uses synthetic OTP/data and a test-only local certificate. It does not verify the real DNS, Nginx host, certificate or delivery provider; live deployment is still pending.

### Step 5.5 — OTP and WhatsApp Business gateway preparation (v0.9.3)
- Login selects registered default, SMS or email. Employee master supports a verified primary and optional alternate (different channel); updates revoke sessions/challenges. Existing Owner contact changes use a private server CLI. Schema v14 preserves primary contacts; encrypted backup supports schemas 12–16.
- Owner-only Messaging setup status and strict private HTTPS gateway contract; explicit SMS/email acceptance and stable WhatsApp idempotency. [Provider configuration and onboarding](docs/messaging.md) explains official WhatsApp document-template and SMS/email delivery requirements. No real provider account or gateway service, DLT registration, template approval, or delivery connected/tested.

### Step 5.6 — Final development verification (v0.9.4)
- 26 automated tests passed. Integrated synthetic workflow tests concurrent duplicate-safe bookings, edit approval, Owner-only CREDIT, loading/scan/delivery/POD, invoice/partial collection, report redaction and encrypted database recovery. Static client JS/HTML assets and protected server source paths are checked.
- [Final acceptance and release checklist](docs/final-acceptance.md) records verified areas and remaining live gates. Current build is verified for local development, not yet a live production service. Real browser/device, physical printer/scanner, actual provider delivery, VPS/DNS/TLS, disk protection and load acceptance remain required.

### TimeX operational date
- Booking and manifest dates roll over at 02:00 AM IST, not midnight. Until 01:59:59 AM they use the previous date. Manifest list, PDF, vehicle-wise report and dashboard booking date use the same rule. Actual audit timestamps remain untouched; no existing booking dates are rewritten.

### Courier billing (Step 4)

Owner → GST billing → Courier Rate Master maintains approved branch, consignor
and location-specific ₹/kg with an explicit minimum per bilty (0 if none).
Rate revisions are optimistic-lock protected. Select COURIER and a billing
party plus booking-date range to preview unbilled records. Missing rates or
weights are shown pending, not zero; RTO uses the origin branch location.
The server recomputes each charge in integer paise and requires the preview
token, rejecting stale rates, pending edits or already invoiced bookings.
Courier invoice items preserve rate revision and calculation, and do not
change booking amount or cash collections. Review PDF groups location rates
and includes separate bilty-wise supporting details. Staff remain blocked
from the accounting endpoints.

This is a tested development module, not live billing. Import of actual
approved customer tariffs, generic courier booking issuance, Accountant's
scoped permissions, production GST/round-off/bank layout verification,
mobile browser acceptance, and operational migration remain to be completed.

### Accountant billing role (Step 4)

The owner can create an Accountant in Employee Master, with assigned-branch
billing only or explicit all-branch billing. This is not a Manager/Admin or
Booking Staff account. The accountant signs in by the ordinary employee ID,
password and OTP flow, changes temporary password, and sees GST Billing and
My Password only. Billing includes PAID/TO-PAY/CREDIT approved amounts,
courier rate previews using approved owner rates, invoice posting, dated
invoice history and PDF printing. The server validates this allowlist, not
just UI visibility. The accountant cannot change rates, GST settings,
ledgers, vouchers, payroll, bookings/delivery/manifest, security or employee
permissions. Changing the role or branch scope revokes sessions and OTPs.
No real employee credentials are embedded; the owner will provision the
actual account and scope at deployment. Existing live AppSheet permissions
are unchanged.

### Deployment readiness: direct OTP option
The app can now use the existing private HTTPS gateway or direct, explicitly configured Resend (email) plus MSG91 India SMS Flow. Full requires both; an explicitly chosen private email-only pilot rejects SMS. See [Messaging setup](docs/messaging.md) for exact environment settings and provider onboarding. Keys, approved templates, verified sender, actual delivery and the VPS are still prerequisites. No live provider traffic or real account data was used in tests.

## Engineering release gates

See [priority closure and activation ledger](docs/priority-closure.md) for the technical verification matrix, migration instructions, and external service activation gates.
