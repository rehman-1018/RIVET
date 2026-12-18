# RIVET Stage Two — Setup, Architecture, API & Four-Laptop Demo Guide

This guide covers all Stage Two capabilities added on top of RIVET v5 (`20261211000001_stage2_portal_auth_outbox_jobs.sql`):
1. Isolated Customer Feedback Portal (`/portal`).
2. Complete Authentication (real Supabase email verification without `email_confirm: true` bypass in self-registration, Google OAuth, forgot/reset password, and independent `email_verified` vs `account_status` gating).
3. Transactional Email Outbox (`email_outbox`) + Real-Time Registration Approval Alerts.
4. Automatic Workload Assignment Engine (`workload_jobs` queue + `assignment_audit`).
5. Recipient-Specific Real-Time Notifications (Postgres RLS + Realtime `user_id=eq.<id>` channel filter).
6. Four-Laptop Live Hackathon Demonstration Runbook.

---

## 1. Environment Configuration (`.env.local`)

Copy `.env.example` to `.env.local` and configure:

- `NEXT_PUBLIC_SUPABASE_URL` — Project URL (`https://<ref>.supabase.co`).
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` — Public anon/publishable key.
- `SUPABASE_SERVICE_ROLE_KEY` — Server-only key (used exclusively inside `src/db.ts`; never prefix with `NEXT_PUBLIC_`).
- `NEXT_PUBLIC_APP_URL` / `APP_BASE_URL` — Canonical URL of your deployment (e.g. `http://localhost:3000` or LAN/HTTPS host URL).
- `NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED` — `true` (shows "Continue with Google" in `/login` and `/portal`; never stores OAuth client secrets).
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` — Server-only SMTP credentials for `email_outbox` dispatch (approver alerts + approval/rejection decision emails). When left unset, RIVET displays a configuration notice and leaves emails queued safely in `email_outbox` without claiming delivery.
- `WORKER_SECRET` — Optional shared secret header (`x-worker-secret` or `Authorization: Bearer <secret>`) to run `POST /api/worker/run` from cron/schedulers.

---

## 2. Database Migration & Supabase Setup

Apply the migrations in chronological filename order (`supabase/migrations/20261125000001_...` through `20261211000001_stage2_portal_auth_outbox_jobs.sql`):

```powershell
npx supabase link --project-ref <your-project-ref>
npx supabase db push
```

Or paste `supabase/migrations/20261211000001_stage2_portal_auth_outbox_jobs.sql` directly into the **Supabase SQL Editor** and execute it after the Stage 8 migration (`20261210000001_roles_approvals_realtime_workload.sql`).

Verify schema readiness in the SQL Editor:
- Run `supabase/verify/registration_schema.sql` (every check must return `ok = true`).
- Run `supabase/verify/stage2_schema.sql` (every check must return `ok = true`).

### Supabase Auth URL Configuration
In **Supabase Dashboard → Authentication → URL Configuration**:
- **Site URL:** `<APP_BASE_URL>` (e.g. `http://localhost:3000` or your deployed URL)
- **Redirect URLs (add all):**
  - `http://localhost:3000/auth/callback`
  - `http://localhost:3000/auth/callback?*`
  - `https://<your-domain>/auth/callback`
  - `https://<your-domain>/auth/callback?*`
- Enable **Confirm email** under **Authentication → Providers → Email** so unverified sign-ups receive confirmation links.

---

## 3. Google OAuth Configuration

1. In **Google Cloud Console → APIs & Services → Credentials**:
   - Create an **OAuth client ID** (`Web application`).
   - Add Authorized JavaScript origin: `<APP_BASE_URL>` (e.g. `http://localhost:3000`).
   - Add Authorized redirect URI from Supabase (`https://<your-project-ref>.supabase.co/auth/v1/callback`).
2. Copy the **Client ID** and **Client Secret** into **Supabase Dashboard → Authentication → Providers → Google** (NEVER put Client Secret in `.env.local` or Next.js).
3. Behavior in RIVET:
   - Google OAuth via `/portal` ensures an isolated `customer` profile (`account_type = 'customer'`).
   - Google OAuth via `/login` verifies email ownership (`email_verified = true`) **without** auto-approving operational roles: new staff accounts stay `role = 'viewer'`, `account_status = 'pending'` until approved by Admin/Manager.

---

## 4. Custom SMTP Configuration (Gmail Delivery)

Supabase's built-in shared mailer limits recipients and hourly throughput. For reliable delivery to any Gmail address:

1. **Supabase Auth SMTP (Confirmation & Password Reset links):**
   Configure in **Supabase Dashboard → Project Settings → Authentication → SMTP Settings** (e.g., Resend, Postmark, SendGrid, or Gmail App Password SMTP on `smtp.gmail.com:587`).
2. **Application Outbox SMTP (`email_outbox` for Admin/Manager alerts & applicant decision emails):**
   Set `SMTP_HOST`, `SMTP_PORT` (`587` STARTTLS or `465` SMTPS), `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM` in `.env.local`.
3. **Resilience:** Approval/rejection transactions persist atomically first and write `email_outbox` rows in the same database transaction. If SMTP fails or is unconfigured, the decision never rolls back; retries occur with bounded exponential backoff via `/api/worker/run` or `npm run worker:once`.

---

## 5. Background Worker Setup

Automatic processing occurs inline after customer portal submissions (`/api/portal/feedback`) and staff ingestion (`commitCsvAction`), and outbox flushing runs best-effort after registrations/decisions. For out-of-band retry & recovery (failed email deliveries, failed ingestion retries, or stalled workload jobs):

- **CLI one-shot pass:** `npm run worker:once`
- **HTTP scheduler / cron endpoint:** `POST /api/worker/run` with header `x-worker-secret: <WORKER_SECRET>` (or Admin cookie session).

---

## 6. Stage Two API Reference

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /auth/callback` | Public callback | Exchanges OAuth `code` or OTP `token_hash` (`signup`, `recovery`, `email`), syncs `email_verified`, isolates `/portal` customers |
| `POST /api/auth/register` | Public (rate-limited) | Preflights schema, runs `supabase.auth.signUp` (real email confirmation), calls `submit_registration_request`, flushes outbox best-effort |
| `POST /api/auth/resend` | Public (rate-limited) | Resends Supabase Auth signup verification email |
| `GET /api/portal/stores` | Public / Customer | Calls `list_portal_stores()` RPC returning cities & non-sensitive store options |
| `GET /api/portal/feedback` | Verified authenticated user | Lists caller's own `customer_submissions` (strict Postgres RLS `customer_id = auth.uid()`) |
| `POST /api/portal/feedback` | Verified authenticated user | Stores raw `customer_submissions` idempotently, runs shared `processFeedback` + `ingest_batch` + `processWorkloadQueue` |
| `GET /api/approvals`, `POST /api/approvals` | Approved Admin / Manager | Lists pending requests (`manage` cap), runs `decide_registration_request` RPC, flushes `email_outbox` |
| `POST /api/worker/run` | `WORKER_SECRET` or Admin | Processes due `customer_submissions` retries, `workload_jobs`, and `email_outbox` |

---

## 7. Four-Laptop + Customer Portal Live Demonstration Runbook

### Prerequisites
1. Seed stores and four distinct approved, active, email-verified staff accounts (e.g. `npm run demo:setup`, verifying BLR-02 Store Ops and CHN-03 Store Ops scopes exist on Supabase, with clean known credentials).
2. Ensure `workload_config` row `'default'` has `mode = 'auto'`, `auto_assign_critical = false`.
3. Note two existing recent complaints in `BLR-02` `billing_payment` (or submit 2 initial complaints so the 3rd customer complaint meets `minEvidence = 3` and generates a new incident).

### Device Setup
- **Laptop 1 (Admin):** Open `<APP_BASE_URL>/login` in Chrome → sign in as **Admin**.
- **Laptop 2 (Manager):** Open `<APP_BASE_URL>/login` in separate browser/device → sign in as **South Region Manager**.
- **Laptop 3 (Analyst):** Open `<APP_BASE_URL>/login` in separate browser/device → sign in as **Analyst**.
- **Laptop 4 (Store Operator — BLR-02):** Open `<APP_BASE_URL>/login` in separate browser/device → sign in as **BLR-02 Store Operator**.
- **Device 5 / Incognito Tab (Customer):** Open `<APP_BASE_URL>/portal` → register or sign in as a **Verified Customer**.

### Step-by-Step Live Flow
1. **Verify Role Scopes:** Show Laptop 1 (`/users`, `/workload`), Laptop 2 (approvals in South scope), Laptop 3 (`/signals`, `/incidents`, `/scout`, no `/users`), and Laptop 4 (`/resolve`, only BLR-02 tasks). Confirm Customer tab on `/portal` redirects back to `/portal` if visiting `/dashboard`.
2. **Customer Submits Feedback:** On `/portal`, select City `Bengaluru` → Store `BLR-02` → enter Hinglish/natural-language complaint (e.g., `"Billing counter par machine crash ho gayi and double UPI debit ho gaya"`), optional rating `1`, submit.
3. **Shared Pipeline & Incident Creation:** Submission persists immediately in `customer_submissions`, flows through `processFeedback` + `ingest_batch`, classifies into `billing_payment`, updates signals, and fires `incident_auto_workload_enqueue`.
4. **Automatic Workload Assignment:** `processWorkloadQueue` evaluates approved active verified candidates using `isCandidateEligible` + fair-load score, selects **BLR-02 Store Operator** (`Laptop 4`), assigns `incidents.assigned_to`, writes `assignment_audit`, and writes a single `task_assigned` notification addressed ONLY to Laptop 4's user ID.
5. **Recipient-Specific Pop-Up:** **Laptop 4** immediately shows the assignment toast & bell alert (via `rivet-user-<id>` Realtime filter + Postgres RLS). **Laptop 1, Laptop 2, and Laptop 3** do NOT receive that personal assignment pop-up.
6. **Resolution & Audit:** Laptop 4 opens the incident → acknowledges → adds progress note / evidence → Laptop 2 (Manager) verifies & resolves on `/incidents/[id]` or `/resolve` → Refresh Laptop 1/2/3/4 and confirm consistent persisted status, `incident_events`, and `assignment_audit`.

### Quick Troubleshooting
- **Redirect back with "Migration missing":** Run `20261210000001` & `20261211000001` migrations and re-run `supabase/verify/stage2_schema.sql`.
- **Google OAuth button fails:** Enable Google provider in Supabase Auth and register `<APP_BASE_URL>/auth/callback` in Supabase Redirect URLs.
- **No emails arriving:** Check Admin `/users` → "Notification email outbox" panel for exact `last_error`, configure `SMTP_*` env vars + Supabase Auth SMTP, and click/trigger `npm run worker:once`.
