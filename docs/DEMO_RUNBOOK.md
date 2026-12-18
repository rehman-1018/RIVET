# RIVET — ZENITH’26 5-Minute Live Demonstration Runbook

**Problem Statement (RT-05):** *Turning Store Chatter Into Action: The Voice-of-Store Engine.*  
**Total Presentation:** 7 minutes (~5 minutes live website demo + ~2 minutes intro/Q&A).

---

## Pre-Demo Checklist (Verify Before Stepping Up)

1. Confirm Node `v24.15.0` (`node -v`) and run `npm.cmd run build; npm.cmd start` cleanly so Next.js serves the optimized production bundle on `http://localhost:3000`.
2. Verify all 17 SQL migrations in `supabase/migrations/` (`20261125000001_rivet_schema.sql` through `20261218000001_inventory_expiry_and_ai_ownership.sql`) are applied to your Supabase project.
3. Have **2 clean browser profiles/windows** ready:
   - **Window A:** Company Admin / Store Manager (`Rehman` / branch manager)
   - **Window B:** Branch Store Operator (`store_ops`, e.g., Priya / Ravi) + Customer QR Form tab (`/qr/QR-RIVET-CORE`)
4. **Resettable Demo Data:**
   - For Inventory & Expiry demo stock, click **Load Demo Stock** (idempotently ensures Dal 3d, Milk 2d, Tomatoes expired, Biscuits healthy across 4 demo suppliers without affecting Voice-of-Store feedback).
   - Never run `demo:setup` on a live production database you want to preserve.

---

## Exact 5-Minute Live Demo Sequence

### `0:00–0:40` — Command Center & Network Overview (`/dashboard`)
- Show company-wide KPI cards, Open vs Resolved trend, Priority P1–P4 breakdown, **Single Company QR Code (`QR-RIVET-CORE`)**, and non-blocking **Async AI Brief** (`claude-sonnet-4-5` or deterministic rules fallback).
- Point out that every store number is SQL-aggregated under strict `company_id` / `store_id` Row-Level Security.

### `0:40–1:30` — Feedback Intelligence & Company QR Intake (`/signals`, `/qr/QR-RIVET-CORE`, `/store-qr`)
- Open **Emerging Signals** (`/signals`) to demonstrate store baseline (`expected` vs `observed` z-score) and cross-channel corroboration (online reviews, app feedback, staff shift notes, call transcripts across English, Hinglish, Hindi, Kannada, Telugu).
- Optional quick highlight: open `/qr/QR-RIVET-CORE` (no startup intro), pick a branch, type `"Billing counter is taking too long"` -> show instant ML Priority **`P3`** + separate real-time Bell alerts reaching **Company Admin**, **Branch Manager**, and **Store Operator**.

### `1:30–2:20` — AI Owner Assignment & Explanation (`/workload`)
- Click **Run AI recommendations**.
- Highlight domain specialist matching (e.g., Dal stock shortage -> Inventory Lead, Refrigerator breakdown -> Maintenance Tech, Dirty billing counter -> Housekeeping Supervisor), load penalty balancing, canonical duplicate-owner guard, and clear natural-language explanation + confidence pill.
- Click **Accept & assign** (or show P1 human confirmation safety guard).

### `2:20–3:10` — Work Assignment, Evidence Guard & Manager Verification (`/resolve`, `/incidents/[id]`)
- Switch to **Store Operator** (`Window B`) -> show assignment notification and assigned task -> mark `in_progress`.
- Demonstrate **Evidence Relevance Guard** (`verifyEvidenceRelevance`): uploading an AC photo for a refrigerator complaint is rejected cleanly; uploading the valid chiller thermometer photo succeeds.
- Switch to **Store Manager** (`Window A`) -> inspect evidence and click **Approve & Resolve** (separation of duties: `worker !== verifier`), updating Command Center KPIs and immutable `incident_events` audit history.

### `3:10–4:10` — Inventory & Expiry AI Priority + Notifications (`/inventory`)
- Open **Inventory & Expiry** (`/inventory`) — AI monitor automatically evaluates batches and assigns **`P1–P4`** priorities (`Farm Tomatoes` Expired **`P1` Sale Blocked**, `Full Cream Milk` 2d **`P2`**, `Toor Dal Premium` 3d **`P3`**).
- Click **Request Replenishment** on an expiring Dal batch and point out both **Manager Alerts** (with Bell alert sync) and **Supplier Notices** (honestly labeled in-app/demo unless live SMTP/SMS is configured), strictly separated from Voice-of-Store `feedback` / `incidents`.

### `4:10–4:40` — Supplier Management (`/suppliers`)
- Open **Supplier Management** (`/suppliers`), edit a supplier contact/phone/categories (`ABC Food Distributors` / `Deccan Pulses`), save, and refresh to confirm persistence.

### `4:40–5:00` — Store Health Geo Map & Intelligence Brief (`/radar`, `/brief`)
- Show **Store Health** India Geo Map (interactive state/district drill-down) and **Intelligence Brief** (`/brief`) with regional summary and formula-safe CSV/print export.
