# One TimeX deployment on Vercel

This branch builds React, the Node API and the Python PDF endpoint into one Vercel project. PostgreSQL is the durable store. No separate VPS, Blob account or scheduled job is required for the application to run. Keep the database when removing or rolling back a deployment.

## Cost boundary

Use [Vercel Hobby](https://vercel.com/legal/terms) only for eligible personal or non-commercial work. A logistics company's operations need a plan permitting commercial use. For a free local trial use synthetic data, SQLite and terminal OTP. No hosted services are required for that trial.

[Neon Free](https://neon.com/docs/introduction/plans) currently lists 1 GB of PostgreSQL storage per project, 100 CU-hours per month and 5 GB of egress per project. Confirm the selected plan in the provider dashboard. Usage, attachments, PDF responses and OTP delivery affect cost. This repository cannot enforce a provider bill limit. For a no-spend trial skip paid add-ons, SMS, custom domains and automatic upgrades. Use an existing eligible email gateway. Monitor compute, storage and transfer, especially when tabs stay open. Run npm run db:usage for approximate database size. The provider dashboard is authoritative.

## Local trial

Use Node 24 and install the existing Python PDF dependencies and fonts as described in the README. Run from the repository root.

```sh
npm ci
# Set TIMEX_OWNER_ID, TIMEX_OWNER_NAME, TIMEX_OWNER_OTP_DESTINATION and
# TIMEX_OWNER_PASSWORD privately as described in README.md.
npm run create-owner
unset TIMEX_OWNER_PASSWORD
TIMEX_DEV_OTP=1 npm run dev:react
```

Visit http://127.0.0.1:3000. Local data persists in data/timex.sqlite. Never enable terminal OTP on Vercel. The original npm start path continues to serve the existing SQLite UI.

## One-time hosted setup

1. Use a clean checkout of main with this PR merged. Use Node 24, run npm ci and create a Vercel project named timex-logistics. Select Other, repository root and Node 24.x. Leave build and output overrides off. Keep Vercel system environment variables enabled. Use the assigned stable HTTPS domain.
2. Provision one dedicated, empty PostgreSQL database, for example via [Neon](https://vercel.com/marketplace/neon). Prefer a nearby region. Use secure connections. Keep application and database credentials in secret settings. The application needs a schema with appropriate rights. Use a direct connection for administration.
3. Set the following in the Vercel Production environment. Previews need a separate initialized database, separate credentials and their own exact, stable frontend origin. Avoid exposing secrets to untrusted builds.

| Setting | Value |
|---|---|
| DATABASE_URL | PostgreSQL connection URL, preferably pooled for runtime |
| DATABASE_URL_UNPOOLED | Direct URL to the same database for initialization |
| TIMEX_PUBLIC_ORIGIN | Stable site URL such as https://timex-logistics.vercel.app with no trailing slash |
| TIMEX_OTP_SECRET | Independent random value of at least 32 characters |
| TIMEX_PDF_SECRET | Different random value of at least 32 characters for the signed renderer |
| TIMEX_OTP_WEBHOOK and TIMEX_OTP_WEBHOOK_TOKEN | HTTPS OTP adapter, or use the existing [direct provider settings](messaging.md) |
| TIMEX_INITIALIZE | Set to 1 only to create an empty schema during a production build. Omit for a pre-initialized database. |
| TIMEX_MIGRATE_SCHEMA | Set to 1 only for an approved production schema upgrade, preferably after deploying a compatible prior API and verifying a backup; reset to 0 after health verification. |

4. Choose one initialization path. For a **new installation**, use TIMEX_INITIALIZE=1 for the first deployment, then remove it. From a private terminal set DATABASE_URL to that database's direct URL and use the four owner variables above with npm run db:owner once. Remove owner credentials from the shell. For **existing SQLite data**, stop writes, back up the file and import a consistent v28 or v29 snapshot with npm run db:migrate -- /private/timex.sqlite before deployment. Existing owners are imported. Do not initialize an empty destination before importing. No owner password belongs in Vercel build settings.
5. For CLI deployment, sign into the Vercel CLI and link the checkout to the intended project once. Review the account and project before publishing. Keep exports and private configuration outside the checkout.

## Single release command

```sh
npm run deploy:vercel
```

The Vercel build generates the React client and bundles the two runtime functions. The command targets production. For Git automation instead, set Settings → Environments → Production → Branch Tracking to main. A push to that branch replaces the CLI release. Use one trigger to avoid duplicate deployments.

Check /healthz for a 200 and schemaVersion 33 on PostgreSQL, /api/me for a 401 before sign-in, /track for tracking and /server.js for a 404. Check real OTP, a synthetic booking, cross-tab refresh, scoped permissions, logout, PDF output, and a second deployment retaining the booking. The renderer requires the stable domain to accept signed function calls. Test protection settings. Hindi PDF output requires a deployable Devanagari font and RAQM as described in the README. Verify them in the target runtime. Keep individual requests and PDF responses below the [function limits](https://vercel.com/docs/functions/limitations). Follow [release acceptance](final-acceptance.md) before using real data.

## Property overrides

Edit timex.properties.json or set environment overrides and redeploy.

| Property | Environment override | Default and behavior |
|---|---|---|
| deployment | TIMEX_DEPLOYMENT | vercel runs the API here. proxy uses a separately hosted HTTPS TIMEX_API_ORIGIN and the original [backend setup](deployment.md) |
| refreshSeconds | TIMEX_REFRESH_SECONDS | 30, range 5–600. Increase for lower usage |
| rememberPreferences | TIMEX_REMEMBER_PREFERENCES | true enables local theme and a content-free cross-tab invalidation timestamp |
| pdf | TIMEX_PDF | function or disabled |

For local React against PostgreSQL choose TIMEX_LOCAL_DATABASE=postgres and provide DATABASE_URL. This is separate from hosted deployment settings. In proxy mode configure the origin to match the frontend. Keep the operator secrets on the backend.

The browser rechecks the authenticated /api/me revision on focus, reconnection and visible-tab polling. A matching ETag yields 304. Credentials, operational lists and financial data stay out of localStorage. New bookings write directly to the authenticated API and require a committed receipt. Existing legacy IndexedDB drafts remain recoverable until synchronized; use trusted devices and verify the legacy queue is empty before deleting browser data. The operations screens use React markup with the same database-write controllers. Editors can prompt for refresh rather than losing unsaved input.

## Move the data or recover

Run these privately, outside Vercel. Allow free space for attachments. Use encrypted storage for exports. The portable file contains personal data, documents and password hashes in a plain SQLite database. It excludes sessions, login challenges and rate limits. It is never served over HTTP.

```sh
# DATABASE_URL points to the source direct connection.
npm run db:export -- /private/timex-2026-12-29.sqlite
# Switch DATABASE_URL to a fresh, dedicated destination.
npm run db:migrate -- /private/timex-2026-12-29.sqlite
```

Export takes a consistent read-only snapshot, checks the schema, foreign keys and integrity and refuses to replace an existing file. Import recreates constraints, indexes, triggers and sequences in one transaction. For a complete PostgreSQL-native archive use [pg_dump and pg_restore](https://neon.com/docs/import/migrate-from-postgres) over direct connections. Retain independent encrypted copies and rehearse recovery. Hosted SQLite backup buttons are disabled. The optional GitHub Actions backup workflow schedules independent encrypted recovery exports only after a private storage destination and secret settings are configured and the operator enables it.

Before moving, pause writes, sync offline devices, export again, restore to a fresh target and compare table counts, balances, attachments and invoice totals. Switch both database URLs and redeploy. Keep the original read-only until reconciliation. A Vercel rollback does not reverse database writes.

## Engineering verification

Run npm test for local regressions. For a dedicated, empty localhost PostgreSQL database run npm run db:migrate and then TIMEX_DISPOSABLE_DB=yes npm run test:postgres. The latter creates synthetic owner, branch and paid booking records. Never run it on a shared database. The Node compatibility adapter uses synchronous waits on a worker-owned PostgreSQL pool, and serializes business write transactions with a transaction-scoped advisory lock. The disposable PostgreSQL matrix includes a two-process simultaneous booking test, deliberate lock contention, migration and recovery. It is a regression check, not a production-scale capacity guarantee. Measure throughput and connection limits under representative load before rollout.

## Compressed attachments

New proof-of-delivery and HR image uploads are converted to lossy JPEG before saving. The server auto-orients, removes metadata, flattens transparency to white and stores binary bytes in SQLite BLOB or PostgreSQL BYTEA. The delivery hash covers the saved JPEG. Private downloads and portable database exports include those same bytes. No external object storage or token is required. Existing records and PDF contents are unchanged.

| Property | Environment override | Default | Range |
|---|---|---|---|
| jpegQuality | TIMEX_JPEG_QUALITY | 38 | 10–90 |
| jpegMaxEdge | TIMEX_JPEG_MAX_EDGE | 1600 px | 640–2400 |
| jpegTargetKB | TIMEX_JPEG_TARGET_KB | 100 KiB | 20–512 |

The target is approximate. The encoder reduces dimensions until the target is met or the long side reaches 960 px, unless the input or configured limit is smaller. Images over 3 MB are resized in the browser first to reduce request size. The browser accepts images up to 5 MiB and reduces large images before upload; all server input is capped at 3 MB and 40 megapixels. Existing larger attachments are downloaded in authenticated bounded ranges. The original image is not retained. Keep original evidence separately where needed and verify fine print and signatures before operational use.

## First build without environment variables

The project pins Node 24.x. When TIMEX_PUBLIC_ORIGIN is omitted, production uses the Vercel project production hostname and previews use the deployment hostname. For a custom domain set the exact HTTPS origin explicitly. A missing or invalid configuration builds the UI with a setup notice. The API returns HTTP 503 until its database, trusted origin and OTP settings are configured. Check the warnings in the build log, complete the settings above and redeploy. A missing PDF secret disables rendering independently. A successful frontend build alone does not verify the database or sign-in.

### Production schema release gate

Production builds now verify the configured database schema with a read-only query before publishing. If migration is disabled and the database is older than the application, the build fails instead of replacing the active deployment. Perform a verified backup and approved migration before retrying. Preview builds never migrate production data.
