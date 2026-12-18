# RIVET — 7-Gate Live Release Verification & Demo Rehearsal Runbook

This runbook documents the exact commands, security checks, and operator verification flow for all 7 release-readiness gates before presenting or shipping RIVET.

## Automated vs. Live Scope Boundary

- **Automated in CI / local sandbox (`tests/release-gate-7points.pglite.test.ts`, `tests/scope-route-guards.test.ts`):**
  - Verifies runtime Node version, TypeScript, ESLint, Next.js build, and bundle hygiene.
  - Executes real PostgreSQL 17 DDL, triggers, RLS policies, and RPCs via PGlite (`makeDb`), plus real TypeScript classification/anomaly grouping (`processFeedback`, `classifyR5Feedback`), R5 39,769-row CSV loading (`executeR5LoadStep`), SMS outbox provider truth-in-delivery (`processSmsOutbox`), and HTTP 403 URL-parameter guards (`/api/ai/portfolio-brief`, `/brief/export`).
- **Requires live hosted Supabase & provider environment (manual browser rehearsal):**
  - Real email verification inbox delivery, Twilio SMS/OTP carrier delivery, and live server logs in hosted Supabase.

---

## Gate 1 — Node Toolchain, Typecheck, Lint, Tests & Production Build

Verify the project's required Node engine (`>=24 <25` / `v24.15.0`) and run the complete verification pipeline:

```powershell
node -v
npm.cmd run typecheck
npm.cmd run lint
npm.cmd test
npm.cmd run build
npm.cmd run check:bundle
```

---

## Gate 2 — Multi-Company Live Registration & Store Assignment

1. Register **Company A** (`Company Admin` role) with a unique company name/code on `/login`.
2. Register **Company B** (`Company Admin` role) with a different unique company name/code on `/login`.
3. Inside **Company A**, create stores (e.g., `NOV-01`, `NOV-02`).
4. Inside **Company B**, create a store (e.g., `ORI-01`).
5. Register a **Store Manager** and **Worker** bound to `NOV-01`, and another **Store Manager** bound to `NOV-02`.
6. Approve each user from **Team & Approvals** (`/settings/users`):
   - Company A Admin approves `NOV-01` / `NOV-02` staff; Company B Admin cannot see or approve Company A requests (`not_permitted_or_not_found`).
7. Sign in as each approved Manager and Worker and verify store assignment in the top header and sidebar.

---

## Gate 3 — Cross-Company & Cross-Store URL / API Parameter Isolation

While signed in as:
- **Store Manager / Worker (`NOV-01`):**
  - Manually change query parameters in the browser or request `/dashboard?store=NOV-02`, `/incidents?store=ORI-01`, `/api/ai/portfolio-brief?store=BET-01`, `/brief/export?store=BET-01`.
  - Expected: HTTP `403` from guarded API/export endpoints (`store_locked` / `region_locked` / `outside_company`), or strict RLS row filtering to `NOV-01` only.
  - Attempt direct incident/action detail navigation using another company's incident UUID: expected `404` / no data returned.
- **Company A Admin:**
  - Verify visibility covers `NOV-01` and `NOV-02` only — zero stores, feedback, incidents, actions, notifications, or reports from **Company B** (`ORI-01`).

---

## Gate 4 — Real AI / ML Classification, Grouping & Prioritization

1. Submit negative operational complaints across multiple channels (`pos_log`, `customer_portal`, `staff_note`) from **Feedback Ingestion** (`/ingest`).
2. Submit positive praise (`rating: 5`, non-issue praise) on the same store.
3. Confirm in **Incidents** / **Emerging Signals**:
   - Multi-channel operational failures are dynamically classified into R5 categories, grouped by store/category window, scored (`severity`, `anomaly_score`, `corroboration_score`, `priority_score`), and surfaced as active incidents/signals.
   - Praise rows remain `non_issue` / `actionable_flag = 0` and do not generate false-positive critical incidents.
4. Open **Scout AI** and **Intelligence Brief**: confirm metrics match live database counts.

---

## Gate 5 — 40,000-Record R5 Dataset Ingestion Flow

1. Confirm bundled CSV files in `data/` match exact record counts (`39,769` feedback rows, `3,000` training labels, `80` stores, `26` weeks).
2. From **Feedback Ingestion** (`/ingest`) -> **Load R5 40k dataset**:
   - Step 1 (`init`): upserts stores and calendar.
   - Step 2 (`r5_chunk` & `labels_chunk`): chunked batches persist `r5_raw_feedback` and `r5_training_labels`.
   - Step 3 (`ops_chunk`): normalizes rows with valid store codes (`data_source = 'r5_synthetic'`, `is_synthetic = true`), skipping unassigned rows safely (`skippedNoStore`), and enforces idempotency (`content_hash` + `external_id`) so retrying/resuming never duplicates committed records.
   - If any chunk fails transiently (`429` / `502` / `503` / `504`), bounded retries recover; permanent failures preserve already-committed batches and resume cleanly from the failed offset.

---

## Gate 6 — Customer OTP & Resolution SMS Provider Truthfulness

1. Check OTP endpoint behavior (`/api/portal/otp/send`) and resolution outbox processor (`processSmsOutbox`):
   - When Twilio credentials (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`) are absent, the server fails closed (`configured: false, sent: 0`), keeps messages queued, and **never claims SMS delivery succeeded**.
   - When Supabase/Twilio returns a trial/unverified-number or HTTP 4xx error, the API returns HTTP `400` and records `provider_error` in `sms_outbox`.
2. In a live Twilio/Supabase environment, use a verified destination number (or upgraded Messaging Service) and confirm real OTP arrival and `sms_outbox.status = 'sent'` only after Twilio HTTP 201 + SID.

---

## Gate 7 — Full Operational Demo Rehearsal

Execute end-to-end in sequence:

1. **Company Admin:** Create company & store, approve Store Manager + Worker (`NOV-01`).
2. **Feedback Intake (`/ingest`):** Ingest multi-channel failure reports -> triggers **Emerging Signal** / **Incident**.
3. **Store Manager (`/incidents/[id]`):** Open the detected incident, assign Worker, create corrective action (`critical`, due date).
4. **Worker (`/actions`):** Move task to `in_progress` -> `resolved`, upload photographic evidence (`register_evidence`).
5. **Separation of Duties Check:** Verify the Worker who uploaded evidence cannot self-approve/resolve (`self_verification` block).
6. **Store Manager (`/incidents/[id]`):** Approve evidence (`review_evidence`) -> resolve incident (`resolve_incident`).
7. **Intelligence Brief (`/brief`):** Verify active vs resolved counts and store/company scope reflect the closed loop accurately.
