# RIVET Stage Two — Automated, Security & Browser Verification Report

This report covers the completed **RIVET Stage Two** extension built cleanly on top of Stage One v5 (`RIVET_FINAL_RELEASE_v2.zip` preserved as backup).

- **Source Revision:** RIVET v5 + Stage Two migration `20261211000001_stage2_portal_auth_outbox_jobs.sql`
- **Environment:** Windows 11, Node `v24.15.0` (matches `engines.node`: `^22.22.2 || ^24.15.0 || >=26.0.0`)
- **Database Safety:** Hosted `.env.local` Supabase project was NOT reset or mutated (`demo:setup`, user deletion, and destructive `npm run e2e` were intentionally withheld).

---

## 1. Executed Checks & Results

| Check | Command | Outcome | Scope / Notes |
|---|---|---|---|
| TypeScript | `npm.cmd run typecheck` | **Pass** (0 errors) | `tsc --noEmit` across all Stage One + Stage Two files |
| ESLint | `npm.cmd run lint` | **Pass** (0 warnings, 0 errors) | `next lint` |
| Full Automated Unit, UI & PGlite Suite | `npm.cmd test` (`vitest run`) | **30 passed, 3 skipped (33 files); 341 passed, 30 skipped (371 tests)** | Includes all Stage 1 regressions + `stage2.pglite.test.ts` (real Postgres RLS/triggers/outbox/auto-assignment) + `stage2-ui.test.tsx` + updated `register.test.ts` |
| Production Build | `npm.cmd run build` | **Pass** (`next build`) | Compiled all 18 routes (`/portal`, `/auth/callback`, `/forgot-password`, `/reset-password`, `/api/portal/*`, `/api/auth/resend`, `/api/worker/run`, and all Stage One routes) |
| Bundle Secret Scan | `npm.cmd run check:bundle` | **Pass** | Scanned **64** browser-shipped static/public files; `0` service-role keys or variable names found |
| Real Browser Verification (Stage Two Surfaces) | Headless Google Chrome against `next start` | **Pass** | Verified `/login` (Google OAuth, Forgot password, Resend verification, Customer Portal link), `/portal` (Sign In, Create Account, Google OAuth, `390x844` mobile zero overflow), `/forgot-password`, unauthenticated `/dashboard -> /login` redirect, and `0` console/page errors |

---

## 2. Skipped or Blocked by External Configuration (Do Not Treat as Live-Verified)

| Check | Status | Reason |
|---|---|---|
| Live Supabase Integration Suites (`tests/live/*` — 3 files, 30 tests) | **Skipped** | Requires `RIVET_LIVE=1` test environment; withheld to protect user's hosted Supabase data |
| Playwright Full E2E Suite (`npm.cmd run e2e`) | **Not run live** | `tests/e2e/global-setup.ts` executes `resetDemo` / `seedDemo` on `.env.local` |
| Hosted Google OAuth Consent & Gmail SMTP Delivery | **Blocked externally** | Depends on user configuring Google Cloud OAuth Client ID/Secret in Supabase Auth, applying `20261210000001` & `20261211000001` migrations on hosted Supabase, and configuring SMTP credentials (`SMTP_*` + Supabase Auth SMTP) |
| Physical Four-Laptop Multi-Session Walkthrough | **Manual check pending** | Covered cleanly in real-Postgres PGlite multi-session RLS assertions and mocked Realtime channel tests; live physical 4-laptop walkthrough requires hosted migrations & demo accounts |

---

## 3. Security & Isolation Verification Summary (`tests/security.test.ts`, `tests/stage2.pglite.test.ts`, `tests/stage2-ui.test.tsx`)

1. **Customer Portal Isolation:** Postgres `app_role()` returns `NULL` for `account_type = 'customer'`. PGlite RLS tests confirm customers see `0` rows in `incidents`, `feedback`, `actions`, `notes`, `workload_jobs`, `assignment_audit`, `email_outbox`, and `registration_requests`. `users_update_self` blocks self-promotion (`0` rows modified). Customers only read their own `customer_submissions` (`customer_id = auth.uid()`) and use `list_portal_stores()` for store filtering. Route guard (`guard()`) redirects customer sessions away from staff routes to `/portal`.
2. **Real Email Verification vs Approval Separation:** Self-registration (`src/lib/auth-register.ts`, `src/lib/portal-auth.ts`) removed `email_confirm: true` and uses `supabase.auth.signUp`. Unverified staff (`email_verified = false`, even with `account_status = 'approved'`) receive `NULL` from `app_role()`, fail `authorize()`, and are stopped at the `(app)/layout.tsx` verification gate. Google OAuth logins sync `email_verified = true` without granting staff roles (`role = 'viewer'`, `account_status = 'pending'`).
3. **Approval Concurrency & Durable Outbox:** `decide_registration_request` locks rows `FOR UPDATE`, rejects concurrent second decisions (`already_decided`), marks approver alerts acknowledged, and writes `email_outbox` rows transactionally. Simulated SMTP failure in `processEmailOutbox` increments retry attempts without rolling back the persisted decision, and subsequent retry sends once without duplicates.
4. **Automatic Workload Assignment & Critical Safety:** Customer portal submissions (`submitCustomerFeedback`) and staff ingestion (`commitCsvAction`) persist raw data first, share `processFeedback` + `ingest_batch`, enqueue idempotent `workload_jobs` via `incident_auto_workload_enqueue` trigger, score approved verified staff fairly, record `assignment_audit`, and hold `P1` critical incidents at `awaiting_confirmation` when `auto_assign_critical = false`.
5. **Recipient-Specific Real-Time Notifications:** Assignment notifications created by `apply_workload_assignment` set explicit `user_id = assignee`. Under PGlite RLS, the assigned `BLR-02` `store_ops` user reads the notification while `CHN-03` `store_ops2`, `analyst`, and customer sessions read `0` rows. `RealtimeHub` subscribes personal notifications via `filter: 'user_id=eq.<userId>'`.
6. **Service-Role Secret Hygiene:** Static scan confirms `SERVICE_ROLE` exists exclusively inside server-only `src/db.ts` and `npm run check:bundle` found `0` leaks in `64` browser-shipped files.
