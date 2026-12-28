# Step 5.3 — Domain and TLS preparation

Owner selected Hostinger KVM 2 (India region if available). No VPS/domain purchase or DNS/certificate provisioning has taken place. Owner selected timexlogistics.in as the preferred domain; actual availability, ownership, and renewal price must be verified before registration. Keep domain/account ownership under the company with MFA and renewal reminders.

## Proposed hostname design

Reserve the selected apex (timexlogistics.in, if available) for a future company website. Use the separate `app.timexlogistics.in` for employee login, booking, reports, etc. No public shipment tracking or customer-data access is enabled. The app hostname, not the apex, is the TLS and cookie origin. Optional staging should have its own hostname and isolated synthetic database; never point it at production data.

## After purchase: DNS and certificates

1. Confirm the actual VPS public IPv4 and domain DNS hosting. In the active registrar/DNS provider, create an A record named `app` with that address. Do not publish an AAAA record unless IPv6 is actually configured and tested. Preserve unrelated MX/TXT records; remove only conflicts with the chosen app hostname if necessary. Check the A record from external resolvers and wait until correct. Use the optional staging subdomain separately only if required.
2. Secure the VPS and allow inbound TCP 80/443 for HTTP validation and HTTPS, with restricted SSH. Keep TCP 3000 private (loopback-only). Install Nginx and Certbot using supported Ubuntu packages/instructions. Create a root-controlled challenge webroot readable by Nginx:

   ```sh
   sudo install -d -m 0755 /var/www/timex-acme/.well-known/acme-challenge
   ```

3. Replace `timex.example.invalid` in `deploy/nginx-http-bootstrap.conf.example` with the exact approved app host and install it as the active site configuration. Disable conflicting default sites as appropriate. Run `sudo nginx -t` then reload. The temporary HTTP site serves only ACME challenges, not login or business data. Verify a temporary non-secret test file can be fetched via the real hostname under `/.well-known/acme-challenge/` and remove it afterward.
4. Obtain the certificate using Certbot's webroot method after DNS resolves. Substitute the actual host and the responsible operator's email; run from the server:

   ```sh
   sudo certbot certonly --webroot -w /var/www/timex-acme \
     --cert-name app.example.invalid -d app.example.invalid \
     --email operator@example.invalid --agree-tos
   ```

   Example host/email above are deliberately invalid; never run without replacing them. Do not put real TLS private keys in GitHub.

5. Replace the bootstrap site with `deploy/nginx.conf.example`, substituting the approved app hostname and actual certificate paths; use the exact certificate name/path reported by Certbot. Keep the ACME challenge exception on HTTP and redirect all other HTTP requests to HTTPS. Validate with `sudo nginx -t` before reloading. Set `TIMEX_PUBLIC_ORIGIN=https://<approved-app-host>` (no trailing slash) in the private service environment.
6. Check Certbot's renewal timer/cron configuration, avoiding duplicate schedulers. For webroot-issued certificates install a root-owned executable renewal deploy hook under `/etc/letsencrypt/renewal-hooks/deploy/` that runs `nginx -t && systemctl reload nginx` after a successful renewal, using absolute binary paths verified on the host. Test renewal with `sudo certbot renew --dry-run`; test the hook on the host separately. Monitor renewal failures and certificate expiry.

## Acceptance checklist before real data

- DNS resolves to the purchased server, real-domain HTTPS certificate validates without bypassing certificate verification, hostname matches, and port 80 redirects except ACME challenge.
- The app remains inaccessible at TCP 3000 from the public internet; minimal `/healthz` is available only locally.
- Host-specific origin and secure cookies work on owner/staff login; OTP provider is configured.
- No domain, certificate, DNS or live server has yet been tested. Nginx is unavailable in the development environment; validate templates on the real VPS. Application automated tests can run without live DNS/TLS.

Official references:
- Hostinger DNS A records: https://www.hostinger.com/support/4468886-how-to-manage-a-records-at-hostinger/
- Let's Encrypt challenge types: https://letsencrypt.org/docs/challenge-types/
- Certbot instructions: https://certbot.eff.org/
