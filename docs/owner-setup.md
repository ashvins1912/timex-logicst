# Owner setup retired

The one-time hosted registration route has been permanently retired after the owner account was registered. The existing employee record, credentials and business data are unchanged. All former setup routes return 404. Never redeploy an older bootstrap-enabled build. Remove all retired TIMEX_OWNER_SETUP_* settings and set TIMEX_INITIALIZE to 0 after successful initialization.

## Fresh installations and owner access

* Follow [Vercel deployment](vercel.md), using a new, dedicated database and npm run db:migrate / npm run db:owner in a private trusted terminal. The owner-create command refuses an existing owner; it is not a password-reset route.
* An existing owner can change their current password through My password. Keep the verified identity contact current. Only an authorized database administrator may run npm run db:owner:otp against the verified direct PostgreSQL connection; it requires the current owner password and revokes existing sessions and challenges. See [messaging](messaging.md) and the documented direct-database connection procedure. Do not send recovery passwords or database secrets through chat.
* If both password and recovery channels are lost, halt access changes and involve the authorized database operator. There is intentionally no public owner reset or re-registration endpoint. Verify identity, use an approved audited recovery procedure, and back up/reconcile before administrative changes.
* Set TIMEX_DISABLE_LOGIN_OTP=false or remove it after actual OTP delivery is verified. Password-only mode is temporary and not production security acceptance.
* Verify former registration URLs return 404; verify existing owner login and logout. Use only synthetic data in a Hobby trial.

## Cross-database manifest regression

Run npm test (SQLite). Against a fresh disposable localhost PostgreSQL instance only, set TIMEX_DISPOSABLE_DB=yes and DATABASE_URL for that new database, run npm run db:migrate, then npm run test:postgres:location. The latter runs the full location-scope test on PostgreSQL, including hidden shipments, partial manifest rights, scanning, delivery, reports and session revocation. It rejects existing populated databases. Do not run it against production.
