# Database synchronization and reconciliation (schema 33)

## Design and status

The database is the authoritative business store. React and local browser controllers share an asynchronous request middleware. GET requests are coalesced by path and revision, stale promises cannot replace newer workbook selections, active requests show a loader, and successful mutations invalidate reads. The workspace polls the server's authenticated revision ETag and revalidates on focus, cross-tab writes and reconnect. Dirty operational forms are not silently replaced; the user is told to reload. Local preferences are not a competing data store.

POSTs send a UUID v4 Idempotency-Key. Business routes that perform synchronous database writes use an atomic receipt stored in `api_mutations` (actor, key, route, HMAC fingerprint of normalized request and permissions, serialized result). The insert and business writes commit together. Same actor/key/request returns the recorded result; conflicting payload/path/access scope is rejected, and a failed transaction leaves neither business rows nor a receipt. Existing per-domain request/client IDs remain in place for direct bookings, legacy draft recovery, vouchers, staff collections and payroll-related actions. Database-only GPS checkpoint and vehicle operations also use atomic receipts. Legacy callers without a header remain supported; new UI requests always carry the header. Ambiguous HTTP/network failures retain the key in memory until the same action succeeds or is rejected. Reloading a tab can lose these in-memory keys; domain IDs still protect offline operations. Auth, credential rotation, external GPS polling, GPS credential generation, WhatsApp/backup and asynchronous migration side effects are not claimed to provide the generic atomic guarantee; these need separate provider/outbox or action-specific idempotence. PostgreSQL uses the existing synchronous worker adapter: this is asynchronous UI/network I/O, not a full conversion to asynchronous database business transactions.

## Mapping coverage

| Screen | Canonical tables | Workbook treatment |
|---|---|---|
| Dashboard and Reports | consignments, booking_details, manifest_items, shipment_receipts | Combined live + unlinked archive, branch-specific queries only include explicitly mapped source stations; never double-count linked records |
| Branches | branches | Master seed; unassigned historical source remains unassigned |
| Party Master | parties | Existing seed/sync; owner-only company-wide sync; same-branch party identity checked for activation |
| Booking | consignments, booking_details, migration_booking_ids | Exact source-to-live identity link and verified pending activation |
| Manifest | manifests, manifest_items, manifest_events, shipment_receipts | Only canonical shipments are actionable; import must not invent loading, dispatch or receipt events |
| Tracking | consignments, delivery_records, customer_tracking_tokens | Canonical shipment, actual POD; historical delivery needs evidence |
| Approvals | booking_edits, master_audit | Actual owner approvals, archived requests are review-only |
| Credit Rate Master | credit_rates, courier_rates | Workbook rate catalog retained, unit/party/branch validation before operational rates |
| Vehicle Master / Fleet GPS | vehicles, wheelseye_vehicles, wheelseye_checkpoints | GPS snapshots from workbook, live provider updates separate, verify device/vehicle mapping |
| Employee Master / HR | employees, hr_attendance, hr_payroll, hr_attendance_shifts | Explicit employee account matching and payroll/attendance approval before posting |
| Staff Cash | staff_collections, staff_deposits | Source receipts/deposits retained; reconcile collector and amount/mode before posting |
| Accounts / GST | account_vouchers, account_entries, invoices | No invented ledger vouchers, invoices or opening balances |
| Vendor Payment | delivery_vendors, vendor_contracts, vendor_settlements | Approved contract, route and delivery evidence before settlement |
| Security/Backup | security_audit, sessions | Real user authorization and managed backup; never import credentials or sessions |

Raw archive, GPS snapshots and HR attendance archive are owner-only; non-owner booking analytics are restricted by explicit source branch, and credit amounts remain redacted.

## Owner workflow

1. Back up and validate the database; deploy schema migration 32 → 33 only after disposable PostgreSQL and release checks pass.
2. Open Workbook Data → DB Reconciliation. Read the live counts and review reasons. Archive rows count as evidence, not confirmed operational records.
3. Link exact matches: requires unique bilty, explicit source branch, uniquely mapped employee and branch-specific party masters, matching immutable shipment fields. No business record is created.
4. Activate verified pending bookings: explicit owner confirmation; up to 100 per operation, preserves original bilty, date and source ID. Only unambiguous pending TO-PAY/COURIER records without receipts/delivery evidence; no synthetic cash, credit or delivery entries. Linked records enter normal booking, manifest and tracking flows. The source archive is untouched and Dashboard/Reports exclude linked archive copies. Repeat until no eligible records remain.
5. Review remaining records with operations/accounting/HR. Missing employee/party/branch, duplicate identifiers, financial or delivery history, and incomplete fields must be resolved against evidence before posting. The screen displays raw counts and hold reasons; it is not an automated historical financial migration.

## Release gate

- npm test
- npm run build
- npm run test:postgres:matrix (disposable localhost database only)
- staging/preview verify schema, owner authentication, creation replay/conflict, archive scope, and live/archived totals; verify a cross-device revision refresh.
- Production deployment requires verified migration, backup/restore and authenticated smoke test. Never publish spreadsheets or extracted payloads in Git.

The new mapping report and middleware do not constitute production import completion. No production database is modified by the automated tests.

## Database-only creation and acknowledgement

New bilty creation now sends directly to the authenticated API. No new IndexedDB/localStorage business records are created. Old unsynced drafts are preserved in the legacy recovery screen, separate from live records. Offline submission is rejected, and a response lost after commit leaves an in-memory unconfirmed attempt; retry the exact original data and UUID. Check the database list before re-entering an attempt lost on reload/sign-out.

Protected synchronous mutations return `X-TimeX-DB-Commit`, equal to the request UUID, only after the atomic business change and receipt commit or verified replay. The shared UI client fails closed without matching proof and does not issue a success notification or invalidate lists on failure. When a read was started before a committed mutation, it is reissued after invalidation so the older result cannot overwrite the current view. Special authentication, secret rotation, backup, external provider and migration operations retain domain-specific confirmation flows; the generic receipt is not claimed for them.

Automated checks exercise create, update, deactivate, delete (session revocation), independent authenticated read-back, ETag invalidation, a response lost after booking commit, absent receipt, stale read and rollback. Production build preflight refuses mismatched schema without performing a write.
