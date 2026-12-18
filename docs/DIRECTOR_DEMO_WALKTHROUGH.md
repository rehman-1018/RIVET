# RIVET — Director Demo Launch & Walkthrough Guide

## 1. Local Setup & Launch

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env.local` and supply your authorized Supabase project values (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`).
   - Keep `NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED=false` when Google OAuth is disabled in Supabase Auth (this hides the Google Sign-In button and messaging automatically).
   - Keep `RIVET_CLOSED_LOOP_ENABLED=false` unless the Stage 10 closed-loop database migration has been reviewed and applied.
3. Start the application:
   ```bash
   npm run build && npm start
   ```
   Open [http://localhost:3000](http://localhost:3000).

> **Safety notice:** Never run `npm run demo:setup`, `npm run reset-demo`, database resets, or Playwright E2E suites against a live/production Supabase database.

---

## 2. Director Demonstration Flow (5–7 Minutes)

### Act 1 — Futuristic Blue Entry Reveal (`/`)
1. Open [http://localhost:3000](http://localhost:3000) in a fresh browser tab.
2. Observe the 4-stage Midnight Intelligence blue introduction:
   - **1. Retail Network** — Isometric store network and electric-cobalt grid materialize.
   - **2. Feedback Signals** — Streaming customer reports flow into store beacons.
   - **3. Connect Clues** — Neural connections route corroborating signals into the central intelligence hub.
   - **4. RIVET Reveal** — Brushed metallic-blue wordmark locks into frame with cobalt light sweep.
3. Optional controls: toggle **Audio On / Muted**, adjust volume, or press **Skip Intro** / `Escape`. Audio uses smooth atmospheric chimes without harsh clicks and fades cleanly on dismissal.
4. Click **`ENTER RIVET`** explicitly to unlock the workspace login screen. (The app never skips past the reveal without explicit user input.)

### Act 2 — Workspace Authentication (`/login`)
1. Show the Midnight Intelligence visual showcase alongside the Workspace Access card.
2. Confirm Google Sign-In stays hidden while disabled in Supabase Auth.
3. Sign in with an **authorized, email-confirmed staff account** (email & password).
4. Optional theme contrast check: toggle **Dark (Midnight Intelligence)** and **Light (Soft Arctic Blue)** in the header or login bar.

### Act 3 — Command Center & Live Signals (`/dashboard`, `/signals`)
1. Review network KPI tiles, urgency breakdown (`P1` / `P2` / `P3`), and active store/region filters (scoped strictly to the signed-in user's approved role and store/region permissions).
2. Open **Signal Watch** (`/signals`) to show anomaly scores, multi-channel corroboration, and rule-based action recommendations.

### Act 4 — Circular Time Lens (`/replay`)
1. Navigate to **Time Lens** (`/replay`).
2. Highlight the semantic orbital encoding:
   - **Red** — Critical / urgent open incidents (`P1`/`P2`, high/critical).
   - **Yellow** — Attention required (lower urgency active/open incidents).
   - **Green** — Completed / resolved incidents as of the inspected date.
   - **Blue** — Neutral active tracking events.
3. Hover and click nodes smoothly to demonstrate flicker-free, layout-stable preview cards and full evidence/audit timeline details in the right panel.

### Act 5 — Incident Trace, Evidence, Notifications & Team Governance (`/incidents/[id]`, `/notifications`, `/users`, `/workload`)
1. Inspect an incident detail trace: timeline events, priority factors, corrective actions, and uploaded verification evidence.
2. Review **Notifications** (`/notifications`), **Team & Approvals** (`/users`), and **AI Workload** (`/workload`) for admin/manager workflows.
3. Explain intentionally disabled modules cleanly if asked: **Customer Portal** (`/portal`) and **Google OAuth** are fail-closed until their Stage 9 schema / OAuth provider configuration is activated.
