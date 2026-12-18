# RIVET — Retail Incident Intelligence Platform (ZENITH’26 RT-05)

> **“Connect the clues. Fix the problem.”**  
> Built for **ZENITH’26 — RT-05: Turning Store Chatter Into Action: The Voice-of-Store Engine**.

---

## Judge Quickstart & Verification (3-Minute Audit)

### (a) Zero-Config Offline Commands (No Hosted DB or API Keys Needed)
Run from the repository root (`rivet/`):
```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run check:bundle

# Offline R5 ML & Official RT-05 Scorer (Python >= 3.9 with numpy, pandas)
python evaluate.py --submission submission/R5_predictions.csv --truth data/feedback_labels_train.csv --out FULL_CODE/score_train_latest.json
python FULL_CODE/train_eval.py --data data
python FULL_CODE/test_detector_invariance.py data
```

### (b) Optional Environment-Gated Features (Fail Closed When Unset)
- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`: Live multi-tenant Postgres/Auth/Storage/Realtime (`npm test` uses hermetic in-process PGlite instead).
- `RIVET_CLOSED_LOOP_ENABLED=true`: Enables Stage 10 effectiveness & recurrence panels (requires closed-loop SQL migrations).
- `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL`: Optional grounded LLM wording for Scout, Portfolio Brief, and Vision photo triage (deterministic rules fallbacks run when unset).
- `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` or `SMS_WEBHOOK_URL` + `SMS_API_KEY`: Optional live resolution SMS outbox (fails closed without false delivery claims when unset).
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`: Optional distributed rate limiting (per-process bounded memory fallback when unset).
- `DEMO_PASSWORD`: Explicitly required by `npm run demo:setup` and E2E/live demo tests (no hardcoded default password in source).

### (c) Exact RT-05 Official Deliverables & Verification Ledger
- `submission/R5_predictions.csv` — `39,769` row predictions (`feedback_id,issue_type_id,severity,actionable`)
- `submission/R5_emerging_flags.csv` — `75` causal weekly anomaly flags (`<= 3 flags/week` budget, `>= 2` verified evidence IDs)
- `submission/detector_cmd.txt` — `python FULL_CODE/detect.py --feedback {feedback} --as-of {asof} --out {out}`
- **Canonical Verification Ledger:** See [`docs/SUBMISSION_VERIFICATION.txt`](docs/SUBMISSION_VERIFICATION.txt) for exact executed commands, exit codes, and counts.
- **Active vs. Historical Docs (`docs/`):**
  - *Active Reference Docs:* `SUBMISSION_VERIFICATION.txt`, `SECURITY.md`, `ML.md`, `ARCHITECTURE.md`, `WORKFLOW.md`, `PRIORITY_RULES.md`, `RESOLUTION_EVIDENCE.md`, `ROLE_MANAGEMENT_AND_WORKLOAD.md`, `SCOUT.md`, `NOTIFICATIONS.md`, `INTEGRATIONS.md`, `DEMO_RUNBOOK.md`, `HOSTED_SUPABASE_CHECKLIST.md`.
  - *Historical Milestone / Audit Snapshots:* `FINAL_AUDIT_REPORT.md`, `FINAL_CODE_QUALITY_REPORT.md`, `FINAL_RELEASE_NOTES.md`, `LIVE_STORE_INTELLIGENCE_REPORT.md`, `RELEASE_9_VERIFICATION_REPORT.md`, `RELEASE_10_VERIFICATION_REPORT.md`, `RELEASE_VERIFICATION_7_GATES.md`, `DIRECTOR_DEMO_WALKTHROUGH.md`, `STAGE_TWO_SETUP_AND_DEMO.md`, `TEST_RESULTS.md`.

### Security & CSP Summary
`next.config.mjs` enforces `X-Frame-Options: DENY`, `Content-Security-Policy` (`frame-ancestors 'none'`, `object-src 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and `Strict-Transport-Security`. `script-src` allows `'unsafe-inline'` for synchronous pre-hydration theme/locale scripts (and `'unsafe-eval'` strictly in development mode, omitted in production builds); `npm run check:bundle` verifies zero `SUPABASE_SERVICE_ROLE_KEY` leaks in shipped client bundles. Details: [`docs/SECURITY.md`](docs/SECURITY.md).

---

## 1. Problem Statement (RT-05)

Retail chains such as the fictional **Saffron Retail Group** (60 stores across 5 Indian regions: North, South, East, West, Central; Hyper / Market / Express formats) collect high-volume, unstructured feedback across four channels:
1. `online_review`
2. `in_app`
3. `staff_shift_note`
4. `call_centre_ticket`

Messages mix English, Hinglish, and transliterated Tamil and Marathi, contain typos and shorthand (`frzr`, `GRN`, `OOS`, `FEFO`), frequently omit `store_id`, and bury critical store-specific emergencies (cold-chain failure, contamination, physical hazards) inside routine chatter or seasonal spikes.

RT-05 requires:
- **33-class classification** (`IT01–IT30` actionable issues, `NI01–NI03` non-issues), severity (`low | medium | high | critical`) with policy severity floors, and binary actionability (`0 | 1`).
- **Causal weekly emerging-issue detection** normalized by store footfall, discounting chain-wide surges, citing `>= 2` verified same-store/same-week feedback IDs, and staying within the **`<= 3 flags/week`** alert budget.
- **Regional weekly operational briefs, routing & escalation precision.**
- **Reproducible official submission outputs** (`submission/R5_predictions.csv`, `submission/R5_emerging_flags.csv`, `submission/detector_cmd.txt`) alongside an operational software prototype.

---

## 2. Solution Overview & System Architecture

RIVET transforms noisy retail chatter directly into prioritized, verified operational action:

### Key Differentiators
- **Dual-Parity ML Pipeline (Offline Python CLI + Live TypeScript Runtime):** Both run identical preprocessing, 33-class TF-IDF + class-balanced Softmax + ComplementNB ensembles, policy severity floors, and Out-of-Fold temperature scaling (`T = 0.45`, OOF ECE `0.0346`) with zero external GPU or API dependencies.
- **Strictly Causal Footfall-Normalized Emerging Detector & UI Loop:** Offline Python (`FULL_CODE/detector.py`) and live TypeScript (`src/lib/r5-detector.ts`) both enforce causal boundaries, exclude `NI01–NI03`, cite `>= 2` verified same-week evidence IDs, and enforce `<= 3 flags/week`. Loaded/detected R5 flags persist idempotently via `r5_upsert_flags` (`flags_chunk` in `src/lib/r5-loader.ts`) into `public.r5_emerging_flags` and render scoped under RLS on Signal Watch (`/signals`) and Weekly Intelligence Brief (`/brief`, `/brief/export`).
- **Closed-Loop Retail Workflow (`Supabase PostgreSQL + RLS`):** Multi-tenant company/store isolation, worker-vs-verifier separation of duties (`Proof-of-Fix`), Storm-to-Story complaint clustering, Ghost Twin batch quarantine simulation, inventory/expiry autopilot, and zero-login customer tracking (`RVT-XXXX-XXXX`).
- **Evidence-Grounded AI Safeguards:** Scout AI and Portfolio Brief restrict optional LLM calls to wording/triage suggestions and strip/reject ungrounded numerical claims via deterministic fact validators (`groundNarrative`) and offline rules fallbacks.

```mermaid
flowchart TD
    A[Online Reviews / In-App / Shift Notes / Call Transcripts / QR] --> B[Preprocessing & Unambiguous Locality Resolution]
    B --> C[Live TS Runtime: r5-classifier.ts + r5-model-weights.json]
    B --> D[Offline Submission CLI: FULL_CODE/detect.py]
    C --> E[OOF-Calibrated 33-Class Issue, Severity Floor & Actionability]
    D --> F[submission/R5_predictions.csv & R5_emerging_flags.csv]
    E --> G[Causal Weekly Detector: Footfall-Normalized & Max 3 Flags/Wk]
    G --> H[Connected Store Ops: Command Center, Signals, Tasks & Proof-of-Fix]
    H --> I[Regional Weekly Brief, Scout AI & Customer Tracking RVT-XXXX]
```

---

## 3. Dataset & Dev/Test Methodology

All challenge data lives under `data/` (synthetic Saffron Retail Group stream; no real customer PII):

| File | Rows | Role |
|---|---|---|
| `data/feedback.csv` | `39,769` | Multi-channel feedback stream (`2026-03-30` to `2026-09-27`, 26 weeks) |
| `data/feedback_labels_train.csv` | `3,000` | Ground-truth labels sampled strictly from **Weeks 1–13** (`2026-03-30` to `2026-06-28`) |
| `data/emerging_incidents_train.csv` | `1` | Public worked example (`EX-1`, store `ST-D69EG`, `IT17`, onset `2026-04-27`) |
| `data/issue_taxonomy.csv` | `33` | Official `IT01–IT30` + `NI01–NI03` classes, `owner_function`, `policy_severity_floor` |
| `data/store_master.csv` | `60` | Store IDs, names/localities, regions, formats, `avg_weekly_footfall` |
| `data/week_calendar.csv` | `26` | Weeks 1–13 (`train`) and Weeks 14–26 (`test`, ground truth hidden) |

### Leakage-Free Dev / Test Discipline
- **Hidden Test Isolation:** Weeks 14–26 carry no labels locally. All model training, vocabulary selection, IDF statistics, pruning, and post-hoc calibration are fitted **strictly on labeled Weeks 1–13 rows** (`feedback_labels_train.csv`) and never touch unlabeled rows or future dates.
- **Two Held-Out Local Validation Protocols (`FULL_CODE/train_eval.py`):**
  1. **5-Fold Text-Grouped Stratified CV (`seed=42`):** Groups identical normalized texts (`2,947` distinct texts across `3,000` rows) before fold splitting so template duplicates never cross folds.
  2. **Temporal Dev-Train / Dev-Val Split:** Fits strictly on **Weeks 1–9 (`n = 2,043`)** and evaluates on unseen **Weeks 10–13 (`n = 957`)**.
- **Locality Resolution:** For rows missing `store_id` (`10,999` of `39,769`), unambiguous locality matching against `store_master.csv` (`3,624` matched rows) uses the same `store_name` rule as `evaluate.py`'s `Evidence.belongs`; ambiguous or unmentioned physical rows remain unattributed (`7,375` preserved in `r5_raw_feedback`).

---

## 4. ML Approach, Calibration & Causal Detector

1. **Preprocessing (`FULL_CODE/preprocess.py`, `src/lib/r5-classifier.ts`):**
   - Strips repetitive call-centre agent greeting/escalation boilerplate and isolates `Customer:` spans.
   - Expands domain jargon (`frzr -> freezer`, `oos -> out of stock`, `grn -> goods receipt`, `fefo -> expiry rotate fefo`), collapses stretched expressive tokens (`beemarrrr -> beemar`), detects Hinglish/Tamil/Marathi cues, and tokenizes word unigrams, bigrams, and character `3–4`-grams.
2. **Ensemble & Policy Rules (`FULL_CODE/classifier.py`, `src/lib/r5-classifier.ts`):**
   - Sublinear L2-normalized TF-IDF + metadata features (`channel`, `rating`, length, emojis, language, regex cues) fed into a class-balanced **AdamW Multinomial Logistic Regression + Complement Naive Bayes ensemble** (`cnb_blend = 0.20`).
   - **Severity:** Enforces `max(policy_severity_floor, impact)` and negation-aware critical harm detection (`has_unnegated_harm`).
   - **Actionability:** Enforces the 3 official criteria (`IT01–IT30`, specific details / non-rant, and store/locality/`IT23–IT29` digital routability).
3. **Genuine Out-of-Fold Probability Calibration:**
   - Uncalibrated linear/CNB probabilities had high raw Expected Calibration Error (`10-bin ECE = 0.3969` on 5-fold grouped OOF CV).
   - Post-hoc **Out-of-Fold Temperature Scaling (`T = 0.45`)** is fitted by minimizing NLL strictly on held-out OOF CV log-probabilities, lowering OOF `ECE` to **`0.0346`** (and OOF Brier score from `0.4659` to **`0.2882`**).
   - Fallback predictions without vocabulary hits explicitly set `calibration: 'heuristic_fallback'` instead of claiming calibration. Advisory Naive Bayes in `src/ml/nb.ts` also explicitly warns that its scores are uncalibrated rankings.
4. **Causal Weekly Emerging-Issue Detector (`FULL_CODE/detector.py`, `src/lib/r5-detector.ts`):**
   - Evaluates week `w` using strictly `created_at <= week_end(w)`.
   - Estimates expected store baseline via EWMA + mean shrunk toward footfall-adjusted chain rate, multiplies by concurrent peer-store seasonal ratio (`[1.0, 2.25]`), scores Poisson excess + multi-channel corroboration, dampens immediate repeats, excludes `NI01–NI03`, requires `>= 2` high-confidence same-store/same-week evidence IDs, and **caps output strictly at `<= 3` flags per week**.

---

## 5. Official Submission Files

All three required files are present under `submission/` and verified against `evaluate.py`:

| File | Schema / Contents | Verified State |
|---|---|---|
| `submission/R5_predictions.csv` | `feedback_id,issue_type_id,severity,actionable` | `39,769` rows (all `data/feedback.csv` IDs, 0 duplicates, valid classes/severities/`0|1`) |
| `submission/R5_emerging_flags.csv` | `as_of_week_start,store_id,issue_type_id,confidence,evidence_feedback_ids` | `75` total flags across 26 weeks (`36` in train Weeks 1–13 = `2.77/wk`; `39` in test Weeks 14–26 = `3.00/wk`; max `3` in any week; `75/75` pass evidence rules) |
| `submission/detector_cmd.txt` | One-line runnable detector command | `python FULL_CODE/detect.py --feedback {feedback} --as-of {asof} --out {out}` |

---

## 6. Evaluation Metric Definitions (`evaluate.py`)

- `classification = 0.50 * macroF1(issue_type) + 0.25 * weightedF1(severity) + 0.25 * F1(actionable = 1)`
- `lead_weeks_i = clip(naive_detect_week_i - your_detect_week_i, -2, +4)` (`-2` if missed)
- `flood_factor = min(1.0, 3 / avg_flags_per_week)` over the scored 13-week half
- `lead_score = mean_i((lead_weeks_i + 2) / 6) * flood_factor`
- `primary_score = 0.60 * classification + 0.40 * lead_score`

---

## 7. Verified Evaluation & Benchmark Results

> **Metric Integrity:** Offline Python CV, temporal Dev-Val holdout, live TypeScript held-out Dev-Val, and public train-fit `evaluate.py` (`EX-1`) are reported separately below. Hidden test Weeks 14–26 labels (`EX-2`, `EX-3`) are unavailable locally.

| System & Evaluation Split | Issue Accuracy | Issue Macro-F1 | Severity Weighted-F1 | Actionable F1 | Classification Score | Calibration (`10-bin ECE`) / Lead |
|---|---|---|---|---|---|---|
| Official `baseline/baseline.py` (`evaluate.py`, Train Wks 1–13) | — | `0.5590` | `0.4475` | `0.7507` | `0.5791` | `EX-1` `+0 wk`; `primary_score = 0.4808` |
| **Live TypeScript v1 (Before: regex heuristic, `n = 3,000`)** | `0.4133` | `0.4836` | `0.5647` | `0.6857` | `0.5544` | Uncalibrated heuristic `[0.42..0.94]` |
| **Live TypeScript v2 (After: Weeks 1–9 -> Held-out Dev-Val Wks 10–13, `n = 957`)** | **`0.7743`** | **`0.7692`** | **`0.8256`** | **`0.9330`** | **`0.8242`** | **OOF Temp-Scaled (`T = 0.45`), Dev-Val `ECE = 0.0535`** |
| **Offline Python (`FULL_CODE/train_eval.py`, 5-fold text-grouped CV, `n = 3,000`)** | **`0.8030`** | **`0.7972`** | **`0.8542`** | **`0.9521`** | **`0.8502`** | **OOF `ECE`: `0.3969` -> `0.0346`; Brier: `0.4659` -> `0.2882`** |
| **Offline Python (`FULL_CODE/train_eval.py`, Temporal Dev-Val Wks 10–13, `n = 957`)** | **`0.7753`** | **`0.7656`** | **`0.8342`** | **`0.9431`** | **`0.8271`** | Zero future weeks used |
| **Official `evaluate.py` on `submission/` (Train-fit + `EX-1`, Wks 1–13)** | — | `0.9374` *(train fit)* | `0.9417` *(train fit)* | `0.9775` *(train fit)* | `0.9485` *(train fit)* | **`EX-1` `+2 wk` (`2026-05-04`), `36` valid / `0` rejected (`2.77/wk`), flood `1.000`, `primary_score = 0.8358`** |

**Official Precision Statement (`evaluate.py`):**
- Of `1,825` records marked actionable, **`96.4%`** truly were (`93.73%` OOF on 5-fold grouped CV).
- Of `405` records marked actionable AND high/critical, **`95.8%`** truly were (`93.73%` OOF on 5-fold grouped CV).

**Causal Invariance Test (`FULL_CODE/test_detector_invariance.py data`):**
- Replaced all IDs, shifted dates by `+10 weeks`, corrupted future rows `>= cutoff`, and ran `FULL_CODE/detect.py --as-of 2026-09-21` (the exact command in `submission/detector_cmd.txt`). Result: **`DISGUISED_CAUSAL_TEST_PASS`** (`3` flags, identical output with and without future corruption).

---

## 8. Installation & Reproducible Commands

### Prerequisites
- **Node.js:** `^22.22.2 || ^24.15.0 || >=26.0.0` (verified on `v24.15.0`) + `npm` (`11.12.1`)
- **Python:** `>= 3.9` with `numpy` and `pandas` (verified on `Python 3.12.4`, zero GPU or internet required)

### Setup
```bash
npm ci
cp .env.example .env.local   # Windows PowerShell: Copy-Item .env.example .env.local
# Populate NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, DEMO_PASSWORD
```

### Generate Submission Files & Run Official Scorer
```bash
# 1. Regenerate submission/R5_predictions.csv, submission/R5_emerging_flags.csv, submission/detector_cmd.txt
python FULL_CODE/detect.py --feedback data/feedback.csv --write-submission --out-dir submission

# 2. Score against public training labels using unmodified evaluate.py
python evaluate.py --submission submission/R5_predictions.csv --truth data/feedback_labels_train.csv --out FULL_CODE/score_train_latest.json

# 3. Verify 5-fold text-grouped CV, Temporal Dev-Val (Weeks 1-9 -> 10-13), and OOF calibration (ECE/Brier)
python FULL_CODE/train_eval.py --data data

# 4. Verify causal --as-of invariance (disguised IDs, +10wk shift, future text corruption)
python FULL_CODE/test_detector_invariance.py data

# 5. Re-export OOF-calibrated sparse weights to live TypeScript runtime (trained strictly on Weeks 1-13)
python FULL_CODE/export_ts_model.py --data data --out src/lib/r5-model-weights.json

# 6. Verify submission deliverables, LF line endings, and repo hygiene without modifying ZIP
python scripts/package-submission.py --verify-only
```

### Run Web Application & Software Validation
```bash
npm run dev          # Local Next.js app (http://localhost:3000) — PowerShell: npm.cmd run dev
npm run typecheck    # TypeScript static verification
npm run lint         # ESLint verification
npm test             # Vitest unit, React UI & PGlite PostgreSQL suites
npm run build        # Production build + route verification
npm run check:bundle # Static secret-leak check across shipped client assets
```

---

## 9. Technology Stack

- **Web Application:** Next.js `15.5.29` (App Router), React `19.3.1`, TypeScript `5.6.3`, Tailwind CSS `3.4.19`, Lucide React `1.80.0`, Recharts `3.11.1`, Zod `4.6.7`, `@fontsource-variable/manrope` `5.3.0`
- **Database, Auth & Realtime:** Supabase (`@supabase/supabase-js` `2.119.2`, `@supabase/ssr` `0.12.7`), PostgreSQL RLS across `20` additive SQL migrations (`supabase/migrations/`)
- **ML & Official Scoring CLI:** Python `>= 3.9` (`numpy`, `pandas`; verified on Python `3.12.4`) + pure TypeScript sparse runtime (`src/lib/r5-classifier.ts`, `src/lib/r5-detector.ts`)
- **Verification Tooling:** Vitest `5.1.2`, `@testing-library/react` `16.3.3`, `jsdom` `31.0.1`, `@electric-sql/pglite` `0.6.0` (in-process Postgres), Playwright `1.65.1`, `tsx` `4.23.15`

---

## 10. Project Directory Structure

```text
rivet/
├── evaluate.py                   # Unmodified official RT-05 scorer
├── data/                         # Synthetic RT-05 CSV dataset (Weeks 1-26)
├── FULL_CODE/                    # Offline Python ML classifier, causal detector, CV & TS exporter
│   ├── preprocess.py
│   ├── classifier.py
│   ├── detector.py
│   ├── detect.py                 # Entrypoint executed by submission/detector_cmd.txt
│   ├── train_eval.py             # 5-fold grouped CV + Temporal Dev-Val + OOF calibration
│   ├── export_ts_model.py        # Exports OOF-calibrated sparse weights for Next.js TS runtime
│   ├── test_detector_invariance.py
│   └── EXPERIMENT_REPORT.md
├── submission/                   # Official submission deliverables
│   ├── R5_predictions.csv
│   ├── R5_emerging_flags.csv
│   └── detector_cmd.txt
├── src/
│   ├── app/                      # Next.js 15 App Router pages, APIs, custom 404 & robots.ts
│   ├── components/               # Dashboard, Signal Watch, Time Lens, India Geo Map, Portal, QR, Scout
│   └── lib/                      # R5 TS classifier/weights/detector/flags, permissions, Supabase queries, i18n
├── supabase/migrations/          # 20 additive PostgreSQL + RLS migrations
├── scripts/                      # R5 importer, release packager/verifier, demo setup/reset, secret scanner
├── tests/                        # Unit, UI & PGlite suites + opt-in live/E2E suites
├── docs/                         # Detailed operational, security, and verification docs
├── next.config.mjs               # CSP, HSTS, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy
└── package.json
```

---

## 11. Known Limitations & Risks

1. **Hidden Test Weeks 14–26 Unscored Locally:** Official `test_truth.csv` and hidden incidents (`EX-2`, `EX-3`) are held by the organizers; local metrics cover 5-fold text-grouped CV, Weeks 1–9 -> 10–13 temporal holdout, and `EX-1` train-half evaluation.
2. **External Integrations Require Credentials:** Live Twilio SMS OTP/dispatch, SMTP transactional email, external Vision/Scout LLM phrasing (`AI_API_KEY`), and distributed Upstash Redis rate limiting (`UPSTASH_REDIS_REST_URL`) fail closed cleanly when credentials are unset; without Upstash env vars, rate limiting runs in per-process memory (`in_memory_single_instance`).
3. **Live & E2E Database Tests Excluded From Offline Sandbox:** `tests/live/*` (requiring `RIVET_LIVE=1`) and `tests/e2e/*` (requiring local Playwright Chromium and isolated test DB) were not run against hosted production Supabase.
4. **Offline `npm audit` Blocked:** `npm audit` could not contact `registry.npmjs.org` inside the offline sandbox environment.
5. **Remaining Legacy Type Casts:** Non-ML modules (`users/page.tsx`, `workload/page.tsx`, `dashboard/page.tsx`) still retain some legacy Supabase response assertions to minimize churn before judging.

---

## 12. Team & Attributions

- Contributors and team member roster details are not encoded in `package.json` or repository metadata (`license: "UNLICENSED"`, `private: true`).
- Synthetic retail feedback, store names, and labels (`data/*.csv`) and the scoring script (`evaluate.py`) are provided by the ZENITH’26 / TalentAP RT-05 hackathon organizers.
