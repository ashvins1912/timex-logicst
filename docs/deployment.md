# Deployment preparation and recovery

This is the single-process development application, not a deployed service. Test with synthetic data first. Choose a Linux host with persistent encrypted storage, Node.js 24, Python PDF dependencies (see README), and automated service restart/monitoring. Keep the app behind an HTTPS reverse proxy; it listens on loopback only. Do not expose the development OTP terminal.

## Production settings

Set these through a restricted service environment or secret manager, not source control or chat:

- `NODE_ENV=production`; `TIMEX_PUBLIC_ORIGIN` is the exact public HTTPS origin, without trailing slash or path.
- `PORT` (default 3000) and `TIMEX_DB` (persistent database file on an encrypted disk).
- `TIMEX_OTP_SECRET`: randomly generated secret, at least 32 characters; `TIMEX_OTP_WEBHOOK` and `TIMEX_OTP_WEBHOOK_TOKEN`: approved HTTPS OTP delivery adapter and token, or direct approved Resend/MSG91 configuration (see messaging.md). Do not enable `TIMEX_DEV_OTP`.
- `TIMEX_BACKUP_DIR`: private directory (0700), writable by service user, preferably on separate encrypted storage. Keep the database directory private too; backup archive and database file use 0600 on POSIX.
- `TIMEX_BACKUP_KEY`: canonical base64 encoding of 32 random bytes; generate in a private terminal using `openssl rand -base64 32` and securely store separately from the archives. Losing the key prevents recovery. Do not change it without preserving the old recovery key.
- `TIMEX_BACKUP_HOUR`: integer 0–23 in India time (default 2). The in-process schedule runs only while the app is running. Independently monitor backup age, failures, available storage and service health.
- Optional actual WhatsApp document adapter and token as documented in README. Do not claim provider acceptance equals handset delivery.

Install dependencies, create the first Owner privately, test OTP delivery and HTTPS cookies, and test staff/branch authorization, CREDIT redaction, browser/offline booking, barcode scanner, printer, POD, financial reporting and payroll against agreed policies before rollout. Review deployment hardening, malware screening of uploads, private disk encryption, data retention, proxy limits and account recovery. Do not store production data or secrets in GitHub.

## Backup and restore

Owner can create/download encrypted snapshots in Security & backup. Operators may also use `npm run backup -- /path/to/live.sqlite /path/to/private-backup-directory` with the key configured. The app checks SQLite integrity and encrypts the snapshot with AES-256-GCM. The live database is not application-encrypted. Store independent encrypted copies offsite; retain the key separately in a controlled secret backup. No retention schedule or external storage service is built in. Monitor growth and enforce a reviewed retention policy externally.

Rehearse recovery in a **private, isolated directory** using a new filename, with no process using that path:

```sh
npm run restore -- /path/to/archive.timexbak /path/to/isolated/recovered.sqlite
```

This does not replace the current database or automatically restart the app. It validates the archive and resets session/OTP state; employees must log in again. Stop production writes and retain the original database before any actual cutover. Verify recovered balances, latest issued bilty/invoice numbers, approvals, inventory, payment and shipment events, and WhatsApp outbox against separately retained records. Reconcile later transactions and prevent any number reuse, duplicated messages or duplicate offline resubmission. Do not connect restored test databases to real messaging services. Do not activate a recovery point until the Owner and operator approve reconciliation. Document the recovery time and data-loss window. A later backup key must not be used for older archives encrypted with another key.

The automated tests exercise backup encryption, tampering, permission boundaries, daily scheduling and isolated restore. Real hosting, offsite retention, live messaging and operational acceptance are not yet configured.

## Step 5.1 — Linux cloud VPS installation templates

The deployment templates in `deploy/` assume a dedicated Debian/Ubuntu-style Linux VPS, with Node.js 24 at `/usr/bin/node`, a single application service and Nginx as the local TLS reverse proxy. The operator must provide actual encrypted persistent disks, domain/DNS, certificates and provider credentials. Nothing is purchased or provisioned by these files. Adapt paths to your chosen host; do not copy production data into a staging system.

1. Create a restricted service user `timex`, provide root-owned application code at `/opt/timex/app` from the reviewed GitHub commit, and create `/var/lib/timex` and `/var/backups/timex` (owned by timex:timex, mode 0700) on the appropriate persistent encrypted storage. Keep a separate backup destination off-host.
2. Install Node.js 24, Python 3 with venv support, Nginx, Poppler and Noto Sans Devanagari fonts. Create `/opt/timex/venv`, install `requirements-pdf.txt` into it, verify Pillow RAQM and PDF generation. Run `npm test` with that Python via `TIMEX_PYTHON=/opt/timex/venv/bin/python`. Ensure the service user can execute the runtime and read code and fonts but cannot modify them.
3. Copy `deploy/timex.env.example` to `/etc/timex/timex.env` with root ownership and mode 0600. Privately replace all placeholders. The application rejects an invalid backup key, missing production settings, development OTP and a relative database filename. The sample URLs are deliberately invalid. Production needs actual provider endpoints, keys and domain.
4. Initialize the Owner once using the README creation procedure in a private shell as user timex, with `TIMEX_DB=/var/lib/timex/timex.sqlite`; enter the password through the hidden prompt, never in a command argument or commit. Use the verified OTP contact. Never populate the production database with test users.
5. Install `deploy/timex.service` as `/etc/systemd/system/timex.service`; inspect with `systemd-analyze verify /etc/systemd/system/timex.service`. Reload systemd, enable/start the service, and check its status and local health: `curl --fail http://127.0.0.1:3000/healthz`. The endpoint is intentionally minimal, and only tests SQLite connectivity, not the uptime of third-party services or backup freshness.
6. Configure DNS, firewall (restrict SSH; expose HTTPS and required HTTP certificate/redirect traffic only), then obtain a valid TLS certificate. Replace domain and certificate paths in `deploy/nginx.conf.example` and install as a site. Run `nginx -t` before enabling/reloading. The app stays loopback-only; the template overwrites X-Real-IP, necessary for per-client rate limiting. Do not enable `TIMEX_TRUST_LOOPBACK_PROXY` with an untrusted proxy or on a multi-tenant host with local untrusted users. The health endpoint must not be proxied publicly.
7. Verify the real HTTPS sign-in and OTP delivery on staging, application restart, health monitoring, backup/restore exercise and external copy. Configure provider and backup monitoring and check the acceptance checklist before any production rollout.

Local automated tests start the actual production-mode Node process on loopback with synthetic settings, check security headers, persistent database file permissions, health and SIGTERM shutdown. They also test trusted/untrusted proxy address handling and rejection of invalid production configuration. They do not establish a real certificate, Nginx connection, provider delivery, network security, or VPS service install. The Nginx and service templates must be validated on the chosen host. Actual browser/device, physical printer and scanner testing is still required.

## Step 5.3 — Domain and TLS
For the HTTP-only certificate bootstrap, real DNS setup, certificate acquisition, HTTPS cutover and renewal checks, use [domain and TLS setup](domain-ssl.md). The owner chose Hostinger KVM 2; domain registration and VPS provisioning must be verified separately. The example hostnames intentionally do not resolve.

## Step 5.4 — Selected-host deployment rehearsal (v0.9.2)

Owner choices: Hostinger KVM 2, India VPS location (subject to availability), preferred domain timexlogistics.in, and proposed employee app host app.timexlogistics.in. The owner verified the registered domain on 28 December 2026; VPS provisioning remains pending. Confirm current ownership/permissions again before changing DNS. Ubuntu 24.04 LTS is the proposed host OS.

Generate host-specific configuration from the repository without making network or live-system changes:

```sh
npm run prepare-deployment -- ./timex-release-config
```

The destination must not exist. The command generates HTTP ACME bootstrap, TLS Nginx site, service unit and a private environment **example** with the selected hostname and secret placeholders; it does not install any of them. A second call against the same directory is rejected. Verify the certificate paths with Certbot after issuance (the generated paths assume the specified certificate name). Install files only after securing the real server, verifying DNS ownership, configuring encrypted persistent storage and filling actual server secrets privately. See the domain and TLS instructions in docs/domain-ssl.md.

### Release gate
- Review the GitHub deployment branch commit, back up any existing database and run `npm test` using Node 24, Python PDF dependencies, Noto fonts, Poppler and OpenSSL. The local deployment rehearsal creates a temporary test certificate with the selected hostname, verifies TLS hostname validation and actual application login via an isolated Node TLS proxy, secure cookies, cross-origin rejection, branch/owner boundaries, encrypted backup download and logout. The certificate is trusted only by the local test client; no traffic reaches the selected domain or any external provider.
- The local proxy is **not** Nginx or a test of a real public certificate. On the purchased VPS, verify Nginx syntax, service user and data/backup permissions, firewall rules, HTTPS redirects/ACME renewal, local health, real DNS and OTP delivery before making the service available to staff. Use an isolated synthetic staging database and do not send real WhatsApp messages.
- Obtain Owner approval after real device/browser, printer/scanner, data-restore, HR and accounting acceptance. Keep daily encrypted backup copies outside the VPS; confirm persistence, encryption, monitoring, and independent recovery-key custody. Hostinger weekly VM backups are not a substitute for app-level encrypted archives; do not assume they are encrypted at rest.
- Live deployment is blocked until the VPS, domain ownership, real certificates and OTP provider have been supplied/configured. This commit does not provision them or claim a live URL.

## Step 5.5 — Messaging
See [SMS/email and official WhatsApp Business provider onboarding](messaging.md) before enabling production. The current code requires explicit JSON OTP acceptance and routes by registered channel. No actual gateway or provider is configured; provider credentials must stay private on the VPS.

## Step 5.6 — Final development test gate
See [final acceptance checklist](final-acceptance.md) for the 26 successful local tests and the outstanding actual-host/browser/hardware/provider acceptance gates. Do not equate local success with completed production deployment.

## Optional Cloudflare R2 off-site encrypted copy

R2 is object storage, not the live database or server. Only after the owner approves the provider and data residency terms, create a **private** dedicated backup bucket; never enable a public bucket or public custom domain, and never share a signed URL in chat. A location hint is best effort, not an India residency guarantee. Review the actual placement/jurisdiction options before authorizing any real data transfer. See [R2 data location](https://developers.cloudflare.com/r2/reference/data-location/), [R2 pricing](https://developers.cloudflare.com/r2/pricing/), and [S3 setup and scoped credentials](https://developers.cloudflare.com/r2/get-started/s3/).

The backup archive is encrypted by TimeX before transfer; never upload raw SQLite, plaintext exports, recovery keys, environment files or unrelated directories. Keep the backup key separately in the owner's controlled secret store. Give the off-site uploader only a dedicated bucket-scoped Object Read & Write credential, and keep credentials outside Git and command history. Select a reviewed retention/lock policy, set spend monitoring and restrict credential access. Never use a sync command that deletes remote objects or automatically overwrites backups.

Local pre-transfer authentication and post-download verification:
```bash
# Run from application directory using the private backup key from the server environment.
node backup-offsite.js /private/backups/timex-YYYYMMDDTHHMMSSmmmZ-xxxxxxxxxxxx.timexbak
# After an authorized upload, download into a newly created 0700 directory.
# Archive filenames and modes must match; downloaded copy must be separate, 0600.
node backup-offsite.js /private/backups/ARCHIVE.timexbak /private/download/ARCHIVE.timexbak
```

The verifier checks SHA-256 and authenticated decryption, validates an isolated SQLite restore, and cleans its temporary directory on the private backup volume. It rejects raw/unrecognized filenames, symlinks, non-private files, a same-file/hard-linked copy, mismatches and wrong keys. The output confirms local bytes and isolated restore only, never remote provenance. A verified local file does not prove a remote copy exists.

For an explicitly authorized private R2 bucket, operators can use the official S3-compatible CLI with its verified account endpoint. Upload only the single authenticated archive, with conditional create-only semantics (for example `aws s3api put-object --if-none-match '*'` using the explicitly reviewed bucket, key, archive path and configured private endpoint). R2's [conditional writes](https://developers.cloudflare.com/r2/api/s3/conditional-operations/) prevent overwriting an already existing key. After upload, download the object into a new private directory and run the verifier above before recording off-site success. Maintain off-site transfer and restore monitoring independently. No R2 account, credentials, objects, scheduled external upload or real backup transfer are created by this code.
