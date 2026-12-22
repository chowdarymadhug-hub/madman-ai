# Hosting Madman AI Technologies

This deployment runs one application instance with SQLite on persistent local storage. Caddy terminates HTTPS. Use a Linux server with Docker Engine and Docker Compose, a domain pointing to its public IP, and inbound TCP ports 80 and 443 open. UDP 443 is optional.

## Configure

1. Copy the project to the server without `.env`, `storage`, `node_modules` or local databases.
2. Copy `.env.production.example` to `.env.production`. Set `DOMAIN` to the public hostname and `APP_BASE_URL` to its matching HTTPS origin.
3. Generate a unique session secret with `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`. Put it in `SESSION_SECRET`.
4. Configure SMTP credentials and a permitted sender address. Verification, invitations and password recovery depend on working email.
5. Keep `.env.production` private. Configure optional integrations as needed. Never commit secrets.

## Start

Run these commands from the project directory on the server.

```sh
docker compose --env-file .env.production build
docker compose --env-file .env.production up -d
docker compose --env-file .env.production exec app npm run preflight -- --smtp
docker compose --env-file .env.production exec app npm run setup:admin
```

The last command prompts privately for the owner password. Run it once on a fresh database. Add real courses, prices, staff and batches from the Admin portal. Production does not publish sample courses. Review the seeded centre address and coordinates before launch.

Visit the HTTPS domain and check registration, verification email, sign-in, course access, scheduling and invoice workflows. Check service health with `docker compose --env-file .env.production ps` and logs with `docker compose --env-file .env.production logs --tail=100 app proxy`.

## Payments and optional services

Razorpay is disabled without credentials. For sandbox checkout, use `rzp_test_` credentials and a webhook secret with `PAYMENTS_LIVE=false`. For live collection, complete merchant verification and independent payment testing first, then set live `rzp_live_` credentials, the webhook secret and `PAYMENTS_LIVE=true` in production. Configure the provider webhook at `https://YOUR_DOMAIN/api/v1/payments/webhook` for `payment.captured`. Restart after changing environment values. Verify a captured payment and reconciliation before accepting real customers. Staff explicitly activate paid course or subscription access after verifying the invoice.

Set the OpenAI key to enable the AI tutor and Twilio settings to enable SMS OTP. WhatsApp delivery is not implemented. Provider usage can incur charges. Configure spending limits and verify provider policies before enabling services.

## Backups and recovery

```sh
docker compose --env-file .env.production exec -T app npm run backup
```

Schedule this command with the host's cron or equivalent. SQLite backups are integrity-checked and saved in the app data volume under `backups/`. Back up that directory and `private/uploads/` to encrypted, access-controlled off-server storage. Database backups alone do not contain uploaded files. Monitor backup failures and regularly test restoration.

For recovery, stop the app, preserve the current volume, restore a verified SQLite backup to `/data/database/madman.sqlite` in the app volume, remove any stale SQLite WAL and SHM files from that restored database directory, and restore the matching private uploads. Start the app and verify health and sample records. Perform recovery on a separate volume first where possible.

## Updates and limits

Take a verified backup before updating. Rebuild and restart using the commands above. Migrations run at startup. Keep one app instance on a local disk. Horizontal scaling requires a shared database, distributed sessions and rate limits, and shared private file storage. Never mount SQLite on a network filesystem.

Configure monitoring, disk alerts, log retention, privacy notices and incident procedures before public launch. Arrange an independent security review and verify provider credentials, content and legal policies. This repository cannot provision a domain, server, SMTP account or payment merchant account by itself.
