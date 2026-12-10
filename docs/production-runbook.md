# MedSentinel Production Setup, Security & Operations Runbook

This runbook covers the external Supabase, Vercel, GitHub, and operational validation steps required before switching `REAL_DATA_MODE=true` for clinical inventory.

---

## 1. Supabase Project & Authentication Setup

1. **Data region**: Create the Supabase project only in your legally approved healthcare data region (for example, `ap-south-1` Mumbai).
2. **Apply database migrations**:
   - Run `supabase/migrations/0001_tenant_core.sql` and `supabase/migrations/0002_rpc_and_rate_limit.sql` using `supabase db push` or the Supabase SQL Editor.
   - Verify RLS isolation by running `supabase/tests/rls_isolation.sql` (wrapped in a transaction that rolls back test rows).
3. **Authentication hardening (Supabase Dashboard → Authentication)**:
   - **Disable public sign-ups**: `enable_signup = false` (invitation-only access).
   - **Enable Email OTP / Magic Link**: Configure custom SMTP with SPF/DKIM/DMARC.
   - **Allowed Redirect URLs**: Add only exact origins:
     - `https://<your-production-domain>/auth/callback`
     - `https://<your-preview-domain>/auth/callback` (if preview auth testing is required)
   - **Site URL**: Set to `https://<your-production-domain>`.
   - **MFA Policy**: Enable TOTP MFA (`auth.mfa.totp.enroll_enabled = true`, `verify_enabled = true`). The application rejects `aal1` sessions for all clinical routes and APIs (`mfa_required` / redirect to `/auth/mfa`).
4. **Provision initial organization & users**:
   - Invite approved users via Supabase Auth (`Invite user`).
   - Insert organization and `organization_memberships` rows (`viewer`, `pharmacist`, or `admin`).
   - Do **not** configure `SUPABASE_SERVICE_ROLE_KEY` in the Next.js/Vercel runtime.

---

## 2. Vercel Environment Variables & Platform Protections

1. **Environment variables (Preview & Production)**:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
   - `NEXT_PUBLIC_SITE_URL`
   - `MFA_ENFORCEMENT=true`
   - `REAL_DATA_MODE=false` (keep `false` until clinical backtesting and preview verification complete)
   - `RATE_LIMIT_BACKEND=upstash` (recommended) or `supabase`
   - `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (server-only, never `NEXT_PUBLIC_`)
   - Do **not** set `GEMINI_API_KEY` in Production unless authenticated quotas and clinical safety review are approved.
2. **Deployment Protection**: Enable Vercel Authentication / Password Protection on **Preview** deployments.
3. **Vercel Firewall & Rate Limiting**:
   - Configure a Vercel Firewall rate-limit rule on `/api/*` (for example, 60 req/min/IP on `GET`, 15 req/min/IP on `POST`) in addition to the application's distributed Upstash/Supabase rate limiter.
4. **Alerts & Observability**:
   - Enable Vercel Log Drains / Monitoring alerts for `5xx` spikes, p95 latency > 1,500 ms, and `429` bursts.

---

## 3. Backups, Retention & Tested Restore Drill

1. Enable **Supabase Point-in-Time Recovery (PITR)** and daily automated backups in the approved region.
2. Define retention windows for `consumption_daily` and `audit_events` (`audit_events` is append-only at the database level via `trg_audit_immutable` and cannot be modified/deleted via application roles).
3. Perform a quarterly restore drill into an isolated staging project and verify:
   - Row counts match across `organizations`, `transfer_proposals`, and `audit_events`.
   - `supabase/tests/rls_isolation.sql` passes on the restored database.

---

## 4. Clinical / Supply-Chain Validation (Before `REAL_DATA_MODE=true`)

1. Export de-identified historical daily consumption (`>= 60` days per facility-medicine pair).
2. Run `backtestDataset(dataset, 14)` from `src/engine/backtest.ts` and record:
   - `mae`, `rmse`, `smapePercent`, `bias`, and `p90Coverage` (target `p90Coverage >= 0.85` on stationary/mildly trending demand).
3. Have pharmacy/supply-chain leads sign off on safety stock (`serviceLevelZ`), minimum shelf life on arrival (`minShelfLifeOnArrivalDays`), and maximum transfer range (`maxTransferKm`).
4. Keep automated ERP/WMS transfer or purchase **execution** disabled until a separate integration review is completed.

---

## 5. Protected Preview & CI Verification Checklist

Before merging a PR to `main`:

- [ ] `npm run verify` passes locally and in GitHub Actions CI.
- [ ] Preview deployment tests pass:
  - Magic-link login + TOTP MFA enrollment/challenge (`aal2` required).
  - Cross-tenant isolation confirmed (`Org B` receives `403` / empty RLS results on `Org A`).
  - `viewer` role receives `403` on `POST /api/proposals/:id/decision`.
  - `pharmacist` approval records an immutable `audit_events` entry and handles `idempotencyKey` replay cleanly.
  - `GET /api/health` returns `200 { "status": "ok" }`.
