# RIVET 2.0 — Role Management, Approval Workflow, Real-Time Notifications & AI Workload Distribution

This document covers the multi-user RBAC, self-service registration with approval pop-ups, real-time persistent notifications, and hybrid AI workload distribution features introduced in migration `20261210000001_roles_approvals_realtime_workload.sql`.

---

## 1. Architecture Overview

- **Database & RLS**: PostgreSQL on Supabase (`supabase/migrations/20261210000001_roles_approvals_realtime_workload.sql`) enforces role and scope checks in `app_role()`, `user_can_see_store()`, `can_see_region()`, `can_review_request()`, and table RLS policies. Pending, rejected, or suspended accounts (`account_status != 'approved'` or `is_active = false`) cannot read operational tables or call operational RPCs.
- **Multi-Laptop Sync**: All browser sessions connect to the same Supabase project. `RealtimeHub` subscribes to `postgres_changes` on `registration_requests` and `notifications` via the browser anon client (`src/lib/supabase/client.ts`) so approvals, role changes, and assignments appear without manual refresh.
- **No Secret Leakage**: Browser code only receives `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. `SUPABASE_SERVICE_ROLE_KEY` is used strictly in server-only handlers (`/api/auth/register`, `executeWorkloadBatch`, seed scripts) and verified with `npm run check:bundle`.

---

## 2. Role Permissions Matrix

| Role | Scope | Registration & Users | Operations & Incidents | Workload Engine |
|---|---|---|---|---|
| **Admin** (`admin`) | Network-wide | Approve/reject any request, change roles/scopes, suspend/reactivate, configure `approval_policy` | Full read/write across all stores, evidence verification, overrides | Configure `workload_config` (`manual`/`recommended`/`auto`), run/override/retry batches |
| **Manager** (`manager`) | Assigned `scope_region` or `store_id` | Approve/reject permitted roles (`analyst`, `store_ops`, `viewer`) within scope when enabled in `approval_policy`; cannot approve/create Admin/Manager | Full read/write within scope, verify evidence, assign tasks | Run recommendation batches & accept/reject/override within scope |
| **Analyst** (`analyst`) | Assigned region/store or network | View own profile & registration status | Read operational data, investigate incidents, run Scout AI & signal analysis | View recommendations for authorized scope |
| **Store Operator** (`store_ops`) | Assigned `store_id` only | View own profile | View store incidents/tasks, update task progress, upload resolution evidence | Receives store-level assignments |
| **Viewer / Pending** (`viewer`) | Read-only or blocked | `pending`/`rejected`/`suspended` users see only the Account Status Gate (`/`) | Blocked by `app_role()` RLS until approved | Ineligible |

---

## 3. Self-Service Registration & Real-Time Approval Flow

1. Visitor selects **Create Account** on `/login` (`src/components/LoginForm.tsx`) and submits name, email, password, confirm password, requested role (`admin`, `manager`, `analyst`, `store_ops`), city, optional region/store, and optional reason.
2. `registerUserAccount` (`src/lib/auth-register.ts`) applies a sliding-window rate limit (`src/lib/rate-limit.ts`), creates the user via `admin.auth.admin.createUser`, and invokes `submit_registration_request`.
3. `users` is forced to `role = 'viewer'` and `account_status = 'pending'`. `registration_requests` stores `requested_role` separately.
4. Authorised Admin users and in-scope Managers (when `approval_policy.allow_manager_approval = true`) receive `account_registration` rows in `notifications` and an immediate **New Account Approval Required** modal (`src/components/ApprovalModal.tsx`).
5. Approvers click **Accept** or **Reject**, invoking `decide_registration_request` with `SELECT ... FOR UPDATE` row locking:
   - Blocks self-approval (`self_approval_forbidden`).
   - Blocks manager escalation to `admin`/`manager` (`role_escalation_forbidden`).
   - Prevents duplicate concurrent decisions (`already_decided`).
   - Logs immutable entries in `user_role_audit` and sends an `account_approved` or `account_rejected` notification to the applicant.

---

## 4. AI-Powered Workload Distribution

The engine (`src/lib/workload.ts`) uses a deterministic eligibility + transparent scoring core with optional rule-based explanation so no candidate can ever bypass permissions:

1. **Hard Eligibility Gate (`isCandidateEligible`)**: Excludes `pending`, `rejected`, `suspended`, `is_active = false`, `viewer`, and any user whose `store_id` or `scope_region` does not match the target store/region.
2. **Fair Load Balancing**: Evaluates current `openIncidents`, `openActions`, `overdueActions`, `highPriorityCount`, `department` match, `store_id`/`scope_region` match, and `skills` tags, projecting added load across items in the same batch (`P1`/`P2` prioritized first).
3. **Human Confirmation Guardrail**: `P1` / `critical` incidents require human confirmation unless an Admin explicitly enables `auto_assign_critical` in `workload_config`.
4. **Atomic Persistence**: Approved assignments call `apply_workload_assignment`, which validates assignee scope in Postgres, prevents duplicate non-forced assignments (`already_assigned`), updates `incidents`/`actions`, writes `incident_events` + `user_role_audit`, and delivers a persistent `task_assigned` notification.

---

## 5. HTTP API Endpoints

All endpoints return JSON and authenticate via Supabase SSR session cookies (except `/api/auth/register`).

### `POST /api/auth/register`
- **Access**: Public (rate-limited by IP/email).
- **Body**: `{ fullName, email, password, confirmPassword, requestedRole, city, requestedRegion?, requestedStoreId?, reason? }`
- **Response**: `201 Created` with `{ ok: true, message }` (`account_status` remains `pending`). Returns `400` on validation/duplicate email, `503` if `SUPABASE_SERVICE_ROLE_KEY` is absent.

### `GET /api/approvals`
- **Access**: Approved `admin` or `manager`.
- **Response**: `{ ok: true, requests: [...] }` scoped by RLS.

### `POST /api/approvals`
- **Access**: Approved `admin` or `manager`.
- **Body**: `{ requestId, decision: "approved" | "rejected", approvedRole?, region?, storeId?, reason? }`
- **Response**: `{ ok: true, request }` or `403` (`self_approval_forbidden` / `role_escalation_forbidden` / out of scope) / `400` (`already_decided` / `store_required_for_store_ops`).

### `GET /api/notifications`
- **Access**: Authenticated user (pending users receive only their own direct `user_id = auth.uid()` notifications).
- **Response**: `{ ok: true, unreadCount, notifications: [...] }`.

### `PATCH /api/notifications`
- **Access**: Authenticated user.
- **Body**: `{ ids: string[] }` (1–100 notification UUIDs).
- **Response**: `{ ok: true }` after upserting into `notification_reads`.

### `GET /api/workload`
- **Access**: Approved `admin`, `manager`, or `analyst`.
- **Response**: `{ ok: true, config, recommendations, batches }`.

### `POST /api/workload`
- **Access**: Approved `admin` or `manager`.
- **Body**: `{ mode?: "recommended" | "auto", limit?: number (1..200), includeActions?: boolean }`
- **Response**: `{ ok: true, result }` with batch ID, totals, recommendations, and any failure reasons.

---

## 6. Setup & Deployment Checklist

1. **Apply Migrations**: Run all 8 SQL files in `supabase/migrations/` in filename order (`supabase db push` or SQL Editor), including `20261210000001_roles_approvals_realtime_workload.sql`.
2. **Configure Environment**: Copy `.env.example` to `.env.local` (or set secrets in Vercel Project Settings) with `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and server-only `SUPABASE_SERVICE_ROLE_KEY`.
3. **Bootstrap First Admin**: Sign up or run `npm run demo:setup`, then promote your real admin email in SQL if created manually:
   ```sql
   update public.users set role = 'admin', account_status = 'approved', is_active = true where email = 'you@example.com';
   ```
4. **Verify Realtime**: In Supabase Dashboard → Database → Publications → `supabase_realtime`, confirm `notifications`, `registration_requests`, `incidents`, and `actions` are enabled (handled automatically by migration 8 when `supabase_realtime` exists).

---

## 7. Known Limitations

- **Live Hosted Supabase Realtime**: Real multi-laptop browser synchronization via Supabase WebSockets requires a connected hosted or local Supabase Realtime server; hermetic Vitest + PGlite suites verify database triggers, RLS isolation, atomic RPCs, and UI components without WebSocket transport.
- **In-Memory Registration Rate Limiter**: `src/lib/rate-limit.ts` uses per-instance sliding windows (`checkRateLimit`); multi-region serverless deployments should front `/api/auth/register` with an edge WAF or shared Redis limiter for global rate enforcement.
- **Playwright Live Multi-User E2E**: Browser E2E tests against live Supabase require `.env.local` credentials and Playwright Chromium (`npm run e2e`).
