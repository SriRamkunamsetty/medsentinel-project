# MedSentinel — stop medicine stockouts before they happen

**Challenge vertical:** Healthcare supply chain — _The Last-Mile Healthcare Crisis: Preventing Essential Medicine Stockouts Before They Happen._

MedSentinel is an AI-assisted decision-support platform for pharmacists and district health managers. It reads inventory, consumption history and expiry dates for a network of facilities, then:

1. **Predicts** which medicine will run out at which facility, and when.
2. **Finds** batches that will expire unused.
3. **Matches** surplus stock to predicted shortages and proposes a **safe transfer** (for a human to approve).
4. **Recommends purchases** for whatever transfers cannot cover.
5. **Explains** why each shortage is happening, who is affected and what to do.

All data is **simulated**. Nothing physical happens: every transfer is a _proposal_ waiting for an authorised person.

> **Persona:** the district pharmacy / supply officer. Every screen is written for a busy non-technical reader, uses plain language, and keeps a human in the loop for every action.

## Try it

```bash
npm install
npm run dev          # http://localhost:3000
npm run verify       # typecheck + lint + tests with coverage + production build
```

Needs Node 20.9+ (see `.nvmrc`). No environment variables are required. In local development, add `GEMINI_API_KEY` (see `.env.example`) only if you want Gemini to rephrase explanations; the product is complete without it. Production intentionally uses the rules-based explanation until authenticated access and quotas are in place.

### Deploy to Vercel

1. Push this repository to GitHub (public, single `main` branch).
2. In Vercel choose **Add New → Project**, import the repository, and accept the detected **Next.js** preset. No build settings need changing.
3. Do not add a Gemini key to Production yet. The public production endpoint intentionally uses the rules-based explanation and will not make billable Gemini requests.

## How it works

```
simulated data ─▶ forecast ─▶ stock simulation (FEFO) ─▶ risk ─▶ redistribution ─▶ procurement ─▶ explanations
 (or POSTed        damped        day-by-day, expiry-       level    greedy match, every      covers what      numbers from
  dataset)         Holt +        aware                     by lead  transfer re-simulated    transfers can't  the engine,
                   weekday                                 time     for donor & recipient    cover            optional LLM
                   seasonality                                                                                 rewording
```

| Step               | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Code                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| **Forecast**       | De-seasonalises by weekday, fits damped-trend Holt smoothing, re-applies seasonality. Uncertainty σ is the model's own one-step error, so noisy items automatically get more safety stock.                                                                                                                                                                                                                                                                                                                                  | `src/engine/forecast.ts`       |
| **Simulate**       | Walks forward day by day dispensing the soonest-expiring batch first (FEFO), landing in-transit shipments on their arrival date, dropping batches on expiry. Yields stockout day, unmet demand and unused-at-expiry per batch.                                                                                                                                                                                                                                                                                              | `src/engine/projection.ts`     |
| **Risk**           | Compares the stockout day with the medicine's supplier lead time. **Critical** = runs out before a normal order could arrive; **High** = within the planning window; **Medium** = only under a pessimistic (90th percentile) demand; **Low** otherwise. Ranked by `risk × criticality ÷ time-to-stockout`.                                                                                                                                                                                                                  | `src/engine/risk.ts`           |
| **Expiry**         | Any batch still holding stock on its expiry day is flagged, valued, and given an action (redistribute, use first, return/donate, or quarantine if already expired).                                                                                                                                                                                                                                                                                                                                                         | `src/engine/expiry.ts`         |
| **Redistribution** | For each at-risk pair, finds donors with the same medicine that are _not_ at risk, within range and (for cold-chain items) cold-chain capable, who can arrive before the stockout. Prefers donors whose stock would otherwise expire, then the nearest. The **largest safe quantity** is found by binary search where "safe" is verified by re-running the simulation: the donor must stay fully covered and the recipient must use every transferred unit before it expires. Soonest-expiring eligible batches move first. | `src/engine/redistribution.ts` |
| **Procurement**    | Smallest order (rounded up to pack size) that, arriving after the lead time, leaves no further unmet demand and keeps safety stock. Gaps no purchase can fix are flagged **Expedite**.                                                                                                                                                                                                                                                                                                                                      | `src/engine/procurement.ts`    |
| **Explain**        | Every reason, affected facility and action is derived from a number the engine computed.                                                                                                                                                                                                                                                                                                                                                                                                                                    | `src/engine/explain.ts`        |

### The challenge example, end to end

With the brief's table (A has 5 units of Medicine X, B has 100, C has 20), the **Challenge example** dataset produces:

- Facility A: **critical**, Medicine X runs out in about 3 days, well before the 7-day lead time.
- Facility B has plenty overall, but 60 of its units expire in 40 days and will not all be used.
- **Proposal:** move about 22 units from B to A, taking the soon-to-expire batch first. Cover at A goes from 3 days to 22 days, and 19 units of B's expiry wastage are avoided.
- Seven safety checks are shown on the proposal (donor keeps enough, shelf life on arrival, arrives before stockout, recipient uses every unit, cold chain, distance, vehicle capacity).
- Staff approve or reject each proposal; approved ones export to CSV.

### Where AI is used, and where it deliberately is not

Statistical forecasting and simulation decide _what_ to recommend, so every recommendation is reproducible, testable and auditable. Gemini (optional, `/api/explain`) only **rewords** an explanation the engine already produced. It receives engine-computed facts, never user text, can't change a number, and on any failure the app falls back to the rule-based narrative. A pharmacist should never have to trust an unexplainable model with a medicine supply.

## Assumptions and limitations

- **Simulated data.** Consumption is generated with weekday seasonality, optional trend and Poisson noise, seeded so results are reproducible. Dates are relative to "today", so the numbers shift with the calendar but stay deterministic.
- **Demand model.** One series per facility-medicine pair; no external drivers (weather, outbreaks) beyond the "what-if demand" slider. Damped trend deliberately recovers somewhat less than a full steady slope, favouring mean reversion over runaway extrapolation. The engine simulates at least 120 days and extends the forecast to cover lead time, planning horizon and review period; expiry risks are limited to that forecast window.
- **Replenishment.** A routine order arrives after the medicine's lead time. Procurement sizing assumes one order per window.
- **Transfers.** Road distance = straight line × 1.3, at 280 km/day, within 150 km, one vehicle (2,000 units) per line, and at least 21 days of shelf life left on arrival. All are configurable (`PlanningConfig`).
- **Greedy matching.** Recipients are served most-urgent first. This is explainable and every step is re-verified, but it is not globally optimal; a min-cost-flow solver could replace `planRedistribution` without touching the rest.
- **A donor whose own stock all lapses inside the planning window counts as at risk** and is not asked to donate more.
- **Approvals are in-memory demo state.** Nothing is persisted or sent to a supplier. A production system would add authentication, roles and an audit log.
- **Rate limiting is per serverless instance** (best effort against bursts). For hard quotas use Vercel Firewall rate limiting or a shared store.
- **Custom dataset API.** `POST /api/analysis` processes bounded caller-provided inventory data without persistence or authentication in development, but is disabled in production with `503` until authenticated, tenant-scoped access is implemented. Do not send sensitive operational or patient data to the public demo.
- **Gemini in production.** `/api/explain` uses the deterministic rules-based narrative in production even if `GEMINI_API_KEY` is configured. This avoids exposing an unauthenticated, billable AI endpoint; enable it only after authenticated access and appropriate quotas are implemented.

## Evaluation criteria — where to look

| Criterion             | What was done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Evidence                                                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Code quality**      | Strict TypeScript (`strict`, `noUncheckedIndexedAccess`); pure, dependency-free domain engine separated from UI, API and data; small single-purpose modules; documented algorithms and units; ESLint with `--max-warnings 0`, Prettier, `.editorconfig`; CI runs every check.                                                                                                                                                                                                                                                                                     | `src/domain`, `src/engine`, `src/lib`, `src/components`; `.github/workflows/ci.yml`                                                        |
| **Security**          | Nonce-based CSP with `strict-dynamic` (no inline scripts), HSTS, `X-Frame-Options`, `nosniff`, COOP/CORP, Permissions-Policy; every API input validated with Zod (strict ids, bounded numbers, date validity, size caps); streamed body-size limit before parsing; JSON content-type enforcement; per-IP rate limits; unknown keys dropped (prototype-pollution safe); CSV export neutralises formula injection; LLM gets only server-computed facts, key in a header, timeout, output sanitised and rendered as text; no secrets in the repo; `npm audit` clean. | `src/proxy.ts`, `next.config.ts`, `src/lib/schemas.ts`, `src/lib/http.ts`, `src/lib/gemini.ts`, `src/lib/csv.ts`, `tests/api`, `tests/lib` |
| **Efficiency**        | Forecast and simulation are linear in history and horizon; one pass per series; bounded memoisation of scenario results; CDN cache headers on read-only GETs; server-rendered with two tiny client components; no charting or UI libraries; sparklines are inline SVG. A 100 × 50 network (5,000 pairs) analyses in about 3 seconds in the test suite.                                                                                                                                                                                                            | `src/engine`, `src/lib/analysis-service.ts`, scale test in `tests/engine/analysis.test.ts`                                                 |
| **Testing**           | Unit tests for dates, statistics, forecasting, FEFO simulation; scenario tests on the challenge example; **safety invariants** run over both scenarios (no double-allocation, shelf life, range, cold chain, donor never worse off, recipient never gains wastage); targeted guard tests; API tests for validation, limits and fallbacks; accessibility tests. Safety guards were checked by **mutation**: removing a guard makes a test fail.                                                                                                                    | `tests/`; run `npm run test:coverage`                                                                                                      |
| **Accessibility**     | Semantic landmarks and heading order, skip link, labelled controls, a form that works without JavaScript, tables with captions and scoped headers, keyboard-reachable scroll regions, live-region announcements for approvals, risk shown as text plus shape (never colour alone), 44 px targets, visible focus, light and dark themes, reduced-motion and forced-colours support. **WCAG AA contrast is computed in tests** for every text/background pair and for control borders and focus rings. axe finds no violations; a sanity test proves axe can fail.  | `src/components`, `src/app/globals.css`, `tests/ui`                                                                                        |
| **Problem alignment** | Implements all five required features against the exact example in the brief, with simulated data, a human approval step, and an explanation for each risk. Written for the supply officer, not for data scientists.                                                                                                                                                                                                                                                                                                                                              | the sections above; `src/data/simulated.ts` (challenge example scenario)                                                                   |

### Test and quality snapshot

The latest local verification: **211 tests**, 98.66% line, 97.58% statement, 99.56% function and 85.1% branch coverage. Formatting, typecheck, lint, test coverage and the production build pass; `npm audit` reports no known vulnerabilities. CI uses the Node version in `.nvmrc` and re-runs these checks on a clean install.

## Production readiness

This repository is currently a synthetic-data demo, not a production inventory system. Production requires a verified Supabase session before serving the dashboard or analysis API. Authentication UI and server-side claim verification are implemented, but no tenant inventory schema, RLS policy, authorization model, or database persistence is connected yet. Before using real facility data, implement and verify tenant isolation, role-based authorization, durable inventory and approval persistence, append-only audit events, backup/restore, retention controls, and shared abuse limits. Custom dataset analysis and Gemini are disabled in production; transfer decisions remain local demo state only. See the [Supabase SSR setup guide](https://supabase.com/docs/guides/auth/server-side/nextjs), [Supabase Row Level Security guide](https://supabase.com/docs/guides/database/postgres/row-level-security), and the step-by-step setup below.

### Remaining production setup

1. Create the Supabase project only after choosing the legally approved data region. Configure email OTP/magic-link sign-in, disable public sign-ups, configure allowed redirect URLs and MFA policy, and invite users only after organization membership is approved.
2. Set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `NEXT_PUBLIC_SITE_URL` in Vercel for Preview and Production. Do not set a service-role key in this app. Until these are configured, production deliberately redirects to the setup/login screen.
3. Design and review tenant-owned tables for organizations, memberships, facilities, medicines, batches, consumption, inbound stock, proposals, and audit events. Add least-privilege grants and RLS policies for every exposed table; verify cross-tenant read/write denial with separate test users.
4. Implement a server-only data-access layer that checks organization membership and role for every operation. The current login flow verifies claims but does not confer any organization role or protect future database operations by itself. Do not rely on UI visibility, client-provided IDs, or Proxy-only checks.
5. Persist approval transitions transactionally with idempotency, role checks, append-only actor/timestamp records, and a distinct authorized human approver. Keep purchase/transfer execution outside the application until a separately reviewed integration exists.
6. Add migrations, automated RLS tests, retention/deletion rules, database backups, and a tested restore procedure. Use de-identified historic data for model backtesting; have pharmacy/supply-chain professionals approve accuracy thresholds and operational procedures.
7. Add a Vercel Firewall rate-limit rule for API routes, deployment protection for previews, and alerts for errors, latency, and usage/cost. Keep custom data ingestion and Gemini disabled until tenant controls and shared quotas pass review.
8. Deploy a protected Preview, test login/logout, cross-tenant access denial, approval audit records, API limits, restore, and health/analysis behavior before promoting to Production.

## API

| Endpoint                                                                           | Purpose                                                                             |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `GET /api/analysis?scenario=example\|network&horizon=7\|14\|21\|30&demand=50..300` | Full analysis of a built-in scenario                                                |
| `POST /api/analysis`                                                               | `{ dataset, config? }` — analyse your own inventory records (validated, max 1 MB)   |
| `POST /api/explain`                                                                | `{ facilityId, medicineId, scenario?, horizon?, demand? }` — plain-language summary |
| `GET /api/health`                                                                  | Liveness check                                                                      |

Errors use one shape: `{ "error": { "code", "message", "details?" } }`.

## Project layout

```
src/
  domain/      types and result shapes (no logic)
  engine/      pure analysis: dates, stats, forecast, projection, risk, expiry,
               redistribution, procurement, explain, analyze (orchestrator)
  data/        seeded simulated scenarios
  lib/         validation, HTTP helpers, rate limiter, Gemini adapter, formatting, CSV
  components/  accessible UI (server components, plus two small client components)
  app/         routes, layout, styles, API handlers
  proxy.ts     per-request CSP nonce
tests/         unit, integration, API and accessibility tests
```

## License

MIT
