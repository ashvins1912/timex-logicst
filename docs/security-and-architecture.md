# TimeX security and architecture review

## Release decision

Keep the last working deployment until an operator verifies a recoverable backup and approves the schema 33 migration. The application retains the release check. No production data changes are included in this work. Owner bootstrap remains closed over HTTP.

## Request handling

1. Terminate HTTPS at Vercel or the trusted reverse proxy. For self-hosted installs, keep Node private on loopback. Redirect HTTP at ingress and overwrite X-Real-IP. Enable loopback trust only behind that proxy. HSTS covers the current host for one year.
2. The Node policy checks supported methods, URL length, browser origin and encoding. The JSON reader checks media type, bytes, UTF-8, object shape, reserved fields, finite numbers and depth. Keep business field validation in each operation.
3. The session lookup enforces active users and branch restrictions. Existing role, location, temporary-password and OTP rules still apply. Keep OTP enabled. Authorize again after asynchronous work that could cross a permission change.
4. For secure POSTs using the mutation wrapper, send a UUIDv4 Idempotency-Key. Reuse it for an ambiguous retry with the same payload and actor. The receipt and business write commit together. A changed request with the same key returns 409. Separate IDs can represent different operations. Domain uniqueness constraints remain necessary. Login, OTP, webhook delivery, imports and other dedicated flows retain separate semantics.
5. Keep SQL values bound. Choose identifiers, expressions and sort directions from fixed server definitions. Hosted browser SQL execution and fresh reset are blocked. SQL snapshots require an owner. Admin workbook import is retained. Confirm this existing permission is appropriate before go-live.

## Rate policy

| Scope | Maximum | Window |
| --- | ---: | ---: |
| Node API GET per address | 600 | 60 s |
| Node API POST per address | 180 | 60 s |
| Wrapped mutations per employee | 90 | 60 s |
| Dashboard per employee | 120 | 60 s |
| Report generation per employee | 90 | 60 s |
| Migration requests per employee | 30 | 60 s |
| Login per address / employee ID | 30 / 8 | 15 min |
| OTP checks per address | 40 | 15 min |

Each applicable quota must pass. These are initial operating limits. Monitor shared branch NAT traffic before lowering them. A fixed window permits bursts around a boundary. A 429 response includes Retry-After. A counter failure returns 503. Avoid automated write retries after an uncertain commit.

PostgreSQL counters use a primary-key lookup and atomic upsert shared between instances. Sampled cleanup deletes up to 256 expired rows. Track table growth and query latency. Cleanup can scan the table. SQLite keeps generic GET limits in a bounded per-process map so reads do not invalidate UI revisions. It assumes a single server process.

The separate Python PDF function checks signatures, timestamps and size. It does not share the Node limiter. Apply edge traffic controls to all public functions and health checks. Application checks alone cannot absorb network floods. Monitor 429, 503, login failures, lock waits, connection usage and latency without logging request bodies, cookies, database URLs or OTPs.

## Database and deployment

- Supply PostgreSQL URLs with a trusted DNS name. Remote connections and production connections use sslmode=verify-full. The client accepts sslmode, application_name, connect_timeout and channel_binding parameters. Check pooled and direct URLs privately before rollout. Install any required private CA in the trusted runtime. Only local development loopback can use plaintext.
- Give the application a dedicated least-privilege database role. Keep schema administration and backup credentials separate from ordinary requests. Review network restrictions, storage encryption, key rotation and independent restore evidence in the provider account. These controls require infrastructure verification.
- Before rollout, test the real certificate chain, edge headers, sign-in, a duplicate submission and branch isolation on staging. Run npm test and npm run build. For npm run test:postgres:matrix use a disposable localhost database with TIMEX_DISPOSABLE_DB=yes and a local test role allowed to create databases. Never point the matrix at production.
- Roll back application code only to a version compatible with the installed schema. Never use fresh reset for rollback.

## Implementation boundaries

Dashboard and reports use controller factories, model queries and response views. The router supplies authorization, counters and rendering dependencies. The rate limiter uses the database adapter for shared state and a separate strategy for single-process reads. The existing transaction proxy preserves nested synchronous writes. Keep asynchronous external effects outside that proxy and use durable delivery records for retries.

Dashboard ranking combines scoped live records and unmapped workbook rows before grouping and selecting the top results. Filtering before grouping protects branch boundaries. Limiting after grouping preserves totals for destinations that rank below the cutoff in each individual source. Running database aggregates avoids sending all grouped candidates to Node. Query speed depends on data distribution. Benchmark representative workloads before adding indexes or caching.

Other business routes still combine controller and model code. Migrate them one domain at a time with authorization, retry and rollback tests. Preserve access checks and transaction boundaries. The synchronous PostgreSQL adapter still blocks its Node thread during a query. Assess asynchronous repositories with explicit transaction ownership before changing that behavior.

## Guidance

- [OWASP REST Security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)
- [OWASP Database Security](https://cheatsheetseries.owasp.org/cheatsheets/Database_Security_Cheat_Sheet.html)
- [OWASP SQL Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html)
- [PostgreSQL TLS verification](https://www.postgresql.org/docs/current/libpq-ssl.html)
- [node-postgres SSL configuration](https://node-postgres.com/features/ssl)

## Production upgrade from 32 to 33

The production migration switch TIMEX_MIGRATE_SCHEMA=1 requires retain mode with initialization and seed switches off. It accepts only schema 32 or the already upgraded 33. The direct PostgreSQL transaction and application write lock protect the upgrade. Allow a quiet window for the export. Failed readback, decryption, integrity checks or an unexpected active owner count stop the upgrade. Reset the switch to 0 after the release. Preview builds cannot start this workflow.

The private Blob store holds encrypted portable application backups under release/v32/. The production-only TIMEX_RELEASE_BACKUP_KEY must be preserved separately from the archive. Keep a copy in an approved recovery vault before changing the key or deleting the project. No key or production record belongs in Git, logs or chat. The archive uses the current v33 SQLite format with an empty mutation table. It excludes active sessions, OTP challenges and request counters. It is a point-in-time data export and does not preserve provider roles, configuration or later writes.

To recover, obtain the private archive and supply its matching key as TIMEX_BACKUP_KEY in an isolated operator environment. Run npm run restore -- archive.timexbak new.sqlite. Set DATABASE_URL to an empty, isolated PostgreSQL destination and run npm run db:migrate -- new.sqlite. Verify owner access, row counts, balances and reconciliation before any cutover. Do not overwrite a live database. This release backup does not schedule recurring backups.
