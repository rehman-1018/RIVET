# RIVET Release 10 — Audit, Customer Feedback Tracking, Two-Way Communication & Verification Report

**Project:** `RIVET — Retail Incident Intelligence` (ZENITH'26 RT-05)  
**Target Release Archive:** `RIVET_ZENITH26_FINAL_CUSTOMER_TRACKING_RELEASE.zip`  
**Node.js / npm / Python:** `v24.15.0` / `11.12.1` / `3.12.4`  

---

## 1. Phase 1 Audit Summary & Resolved Findings

| Severity | Finding | Resolution Applied | Verification |
|---|---|---|---|
| **P0** | No anonymous cryptographic feedback tracker or public/internal message separation | Added `tracking_code` (`RVT-XXXX-XXXX`, 40-bit CSPRNG `crypto.randomBytes`) + `public.customer_messages` table with `visibility in ('public', 'internal')` and strict Postgres RLS in `supabase/migrations/20261218000002_customer_tracking_and_messages.sql`. | Verified in `tests/release10-customer-tracking.pglite.test.ts` (real PostgreSQL PGlite RLS + anon denial + cross-company block). |
| **P1** | Schema column mismatches caught during PGlite integration (`incidents.company_id`, `incidents.owner_id`, `department_type` snake-case vs Title Case enum) | Updated `src/lib/customer-tracking.ts`, `src/lib/customer-tracking-staff.ts`, `src/app/api/incidents/[id]/messages/route.ts`, and `src/app/(app)/incidents/[id]/page.tsx` to resolve `company_id` via `stores`, query `incidents.assigned_to`, and map exact `department_type` enums (`Store Operations`, `Supply Chain`, `Merchandising`, `Digital`, `HR`). | Verified end-to-end against all 18 migrations in PGlite and `tsc --noEmit` (0 errors). |
| **P1** | Transient `Toaster` notifications appeared at bottom-right and `RealtimeHub` used `2500ms` coalesce across only 8 routes (`EmergencyAlert` fallback `90s`) | Repositioned `Toaster.tsx` to top-left (`fixed left-4 top-16 sm:left-6`) with `role="status"` / `aria-live="polite"`; tightened `RealtimeHub` coalesce to `250ms` across all 14 operational routes + `customer_messages` / `inventory_*` / `workload_*` / `feedback` / `evidence` tables and registered them in `supabase_realtime`; tightened `EmergencyAlert` fallback to `8s`. | Verified in `tests/release10-ui-map-toast.test.tsx` and `next build`. |
| **P1** | `IndiaGeoMap` zoom/pan camera drifted horizontally/vertically off cursor when container aspect differed from `620:660` (`clampCamera` allowed `±24` out-of-bounds margin) | Replaced naive bounding division with uniform `preserveAspectRatio="xMidYMid meet"` projection (`clientToSvgWorld`), clamped camera strictly inside `vbW/2 .. width - vbW/2` across zooms `1..10`, added pointer capture cleanup, and verified Reset restores exact full-India framing. | Verified in `tests/release10-ui-map-toast.test.tsx`. |
| **P2** | Dataset provenance notes differed between `README.md` (`data/` present) and `RIVET_VERIFIED_RELEASE_NOTES.md` (submission `.gitignore` rule) | Reconciled both documents honestly: `data/*.csv` and `evaluate.py` are **organizer-provided synthetic RT-05 benchmark files** (0 PII), retained in the local workspace for turnkey demo loading, while public repos/submissions omit them per organizer instructions. | Reviewed across `README.md` & `RIVET_VERIFIED_RELEASE_NOTES.md`. |

---

## 2. Customer Tracking & Two-Way Messaging Architecture

- **Tracking ID Generation:** `generateTrackingCode()` (`src/lib/customer-tracking.ts`) and `public.generate_tracking_code()` (SQL) emit unambiguous 40-bit non-sequential codes (`RVT-XXXX-XXXX`, 32-character alphabet `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` with zero modulo bias).
- **Issuance Paths:** Assigned automatically on Customer Portal submission (`src/lib/portal-feedback.ts`) AND QR Feedback submission (`src/app/api/qr/submit/route.ts`), returned with one-click Copy, Print, and `Track Live Status` (`/portal/track?id=...`) actions, and backfilled for non-synthetic rows in migration `20261218000002`.
- **Zero-Login Tracker (`/portal/track`, `/api/portal/track`):** Shows 6 customer-friendly stages (`Received`, `Investigating`, `Assigned / Being Handled`, `Action in Progress`, `Resolved`, `Closed`), 5 progress steps, store/team details (with optional `companies.public_handler_names` Admin privacy toggle), and public-only conversation messages (`EN/HI/KN/TE`). Invalid or unknown codes return one uniform message (`"Invalid tracking ID. Please check your ID and try again."`).
- **Two-Way Messaging (`/api/portal/track/message`, `/api/incidents/[id]/messages`, `IncidentTrackingPanel`):** Customer queries attach directly to the existing incident (`0` duplicate incidents or second AI owners) and immediately trigger `customer_message` notifications for assigned owners, store managers, and company admins. Internal staff notes (`visibility = 'internal'`) never appear on `/api/portal/track`.

---

## 3. Verification Results Summary (Post-Final-Code-Edit)

| Check | Command | Outcome | Verified Result |
|---|---|---|---|
| **TypeScript** | `npm.cmd run typecheck` | **PASS** | `tsc --noEmit` — 0 errors |
| **ESLint** | `npm.cmd run lint` | **PASS** | `next lint` — 0 warnings, 0 errors |
| **Full Vitest + PGlite Suite** | `npm.cmd test` | **PASS (Hermetic)** | **`63 passed \| 3 skipped (66 files); 543 passed \| 30 skipped (573 tests)` · `0 failed`** (`389.81s`). Skipped files are the 3 live-DB suites (`tests/live/*`). |
| **Production Build** | `npm.cmd run build` | **PASS** | Compiled in `35.9s` (`32` static pages, `57` route entries); shared First Load JS `103 kB`; Middleware `96.4 kB` |
| **Bundle Secret Check** | `npm.cmd run check:bundle` | **PASS** | `122` browser-shipped files scanned; `0` secrets leaked |
| **Live Hosted DB & Playwright E2E** | `test:live`, `e2e` | **NOT RUN LIVE** | Intentionally withheld in this workspace to protect hosted Supabase demo data; run `supabase db push` (or apply `20261218000002_customer_tracking_and_messages.sql` in SQL Editor) on hosted Supabase before testing `/portal/track` live. |

---

## 4. Hosted Supabase Step for Judge Demo

Before testing Customer Tracking & Realtime Customer Messages on your hosted Supabase project (`byxmuacrmnkqiwsmzsjg`), run:
`supabase/migrations/20261218000002_customer_tracking_and_messages.sql` once in the **Supabase SQL Editor** (or via `supabase db push`).
