# Temporary hosted owner setup

This route is for a fresh production database only. It does not add a general registration mechanism. The PostgreSQL schema must already have been initialized using the documented deployment procedure; the server refuses setup when any employee exists.

Configure these server-only Production environment variables in Vercel (never commit values):
- TIMEX_OWNER_SETUP_ID: the initial employee ID (uppercase letters, digits, hyphens)
- TIMEX_OWNER_SETUP_NAME: the approved initial owner name
- TIMEX_OWNER_SETUP_EMAIL: the approved recipient, verified by the organization
- TIMEX_OWNER_SETUP_TOKEN: a cryptographically random 32-byte hex token (64 characters). Set via restricted Vercel settings; deliver it only to the authorized operator. Prefer Secret when the operator chooses it privately. If an operator must retrieve a generated value from restricted Vercel settings, use encrypted Config only for this temporary token, then disable/remove it.
- TIMEX_OWNER_SETUP_EXPIRES: a short absolute UTC expiration date/time, not an indefinite value.

The deployment must have the ordinary database, origin, OTP and Resend settings (or approved gateway). Open /owner-setup on the exact configured production origin. Enter the temporary setup token, request a code, then enter the emailed six-digit OTP and chosen password twice. The OTP expires within five minutes; at most five attempts and three sends per 15 minutes (ten per day). The fixed recipient is enforced server-side; no client-provided address or role is used. The setup challenge and counters are stored only in the existing ephemeral rate_limits table; the password is hashed using the same scrypt helper as db:owner. The PostgreSQL transaction and existing unique-owner index prevent a duplicate. No setup session is created: sign in normally with the new owner ID/password and a fresh OTP.

After successful creation, the page and APIs return 404 and the temporary challenge rows are deleted. Remove all TIMEX_OWNER_SETUP_* variables, remove cloud/owner-setup.js, its API import and dispatch, the two Vercel rewrites and this temporary feature/test, and redeploy. Ensure the already-successful TIMEX_INITIALIZE flag is disabled. Do not delete the database or owner record. Verify /owner-setup and /api/owner-setup/start return unavailable, and ordinary login still works. Do not roll back to a setup-enabled build. The existing owner's presence and absolute token deadline also close earlier deployments.

Local test: node --test test/owner-setup.test.js test/cloud-config.test.js. Tests cover the real SQLite v28 schema and simulated delivery; hosted PostgreSQL and actual Resend delivery require production acceptance.
