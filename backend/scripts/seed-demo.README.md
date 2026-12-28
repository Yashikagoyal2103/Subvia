# Subvia demo seed

This script creates a deterministic, recruiter-friendly demo dataset using Prisma directly. It does not start Express or call the HTTP API.

## Demo dataset

- 8 sample SaaS businesses
- 40 services (5 per business)
- 320 plans (4 tiers, each with monthly and yearly billing)
- 36 customer accounts
- 3 admin accounts with multi-business memberships
- A large set of subscriptions across active, pending-payment, past-due, period-end cancellation, and cancelled states
- Paid and open invoices, successful and failed simulated payments, invoice items, and subscription event history
- INR prices, business tax rates, customer credits, active/inactive services and plans
- 16 disabled webhook endpoint examples with encrypted secrets
- No seeded API keys; API keys should be created through the admin UI so the raw key is generated and shown only once

## Demo credentials

All seeded users share the demo-only password:

`DemoPassword123!`

Primary admin: `seed.admin@billingos.local`

Customer: `seed.customer.01@billingos.local`

Other customers: `seed.customer.02@billingos.local` through `seed.customer.36@billingos.local`.

Additional admins: `platform.manager@billingos.local` and `operations.admin@billingos.local`.

These are public demo credentials. Never use them for real customer accounts or private data.

## Before running

1. Create a dedicated, empty demo database.
2. Configure `DATABASE_URL` to point to that database.
3. Configure `WEBHOOK_SECRET_ENCRYPTION_KEY` as exactly 64 hexadecimal characters (32 bytes).
4. Apply migrations and generate Prisma Client:

```powershell
npx prisma migrate deploy
npx prisma generate
```

## Run (PowerShell)

From `D:\saas-billing-platform\backend`:

```powershell
$env:SEED_DEMO_CONFIRM = "YES"
npx tsx scripts/seed-demo.ts
Remove-Item Env:SEED_DEMO_CONFIRM
```

The script refuses to run unless `SEED_DEMO_CONFIRM=YES` is explicitly set. It removes/recreates its own named demo businesses and demo users when rerun, so only use it against a dedicated demo database. Do not run it against a database containing real users or customer data.

## Notes

- Active subscriptions are seeded with future renewal dates so starting the recurring-billing worker does not immediately renew the entire demo dataset.
- A small number of past-due subscriptions and open invoices are deliberately included to demonstrate failure and recovery states.
- Sample webhook endpoints are `DISABLED` and use encrypted demo secrets. Their `example.com` URLs are placeholders, not working webhook receivers.
- API keys are intentionally not pre-seeded. Create a key through the admin UI if you want to demonstrate API-key authentication.
- Payment records use the `DEMO` payment method. They represent simulated outcomes, not real card transactions.
