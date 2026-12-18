# R5 Voice-of-Store Engine — ML & Causal Detector Experiment Report

## 1. Benchmark Comparison (Public Training Labels, Weeks 1–13, `n = 3,000`)

| Pipeline / Model | Split / Evaluation Method | Accuracy | `issue_type_macro_f1` (×0.50) | `severity_weighted_f1` (×0.25) | `actionable_f1` (×0.25) | `classification_score` | Calibration (`10-bin ECE`) / Lead Notes |
|---|---|---|---|---|---|---|---|
| Official `baseline/baseline.py` *(pack baseline)* | `evaluate.py` (Weeks 1–13) | — | `0.5590` | `0.4475` | `0.7507` | `0.5791` | `EX-1` lead `+0 wk`; `primary_score = 0.4808` |
| **Live TS v1 (`r5-classifier.ts`, prior heuristic)** | Weeks 1–13 (`n = 3,000`, zero trained weights) | `0.4133` | `0.4836` | `0.5647` | `0.6857` | `0.5544` | Uncalibrated heuristic `[0.42..0.94]` |
| **Live TS v2 (`r5-classifier.ts`, TF-IDF + Softmax + CNB)** | **Temporal Dev-Val (Train Wks 1–9 -> Val Wks 10–13, `n = 957`)** | **`0.7743`** | **`0.7692`** | **`0.8256`** | **`0.9330`** | **`0.8242`** | **OOF Temperature-Scaled (`T = 0.45`): `ECE = 0.0535`** |
| **Python `FULL_CODE/train_eval.py`** | **5-fold text-grouped CV (`2,947` text groups)** | **`0.8030`** | **`0.7972`** | **`0.8542`** | **`0.9521`** | **`0.8502`** | **OOF `ECE`: `0.3969` raw -> `0.0346` calibrated (`T = 0.45`); `Brier`: `0.4659 -> 0.2882`** |
| **Python `FULL_CODE/train_eval.py`** | **Temporal Dev-Val (Train Wks 1–9 -> Val Wks 10–13, `n = 957`)** | **`0.7753`** | **`0.7656`** | **`0.8342`** | **`0.9431`** | **`0.8271`** | Zero future weeks used |
| **Python `FULL_CODE/detect.py`** | Official `evaluate.py` (train-fit + `EX-1`, Weeks 1–13) | — | `0.9374` *(train fit)* | `0.9417` *(train fit)* | `0.9775` *(train fit)* | `0.9485` *(train fit)* | **`EX-1` (`ST-D69EG` / `IT17`) `2026-05-04` (`+2 wk`, `0.667`); `36` flags (`2.77/wk`), `0` rejected, flood `1.000`, `primary_score = 0.8358`** |

## 2. Precision Statement (`evaluate.py` on Public Train Split)
- **Escalated actionable records:** `1,825` predicted actionable, **`96.4%` truly actionable** (`93.73%` out-of-fold on 5-fold grouped CV).
- **Escalated high/critical actionable records:** `405` predicted actionable & high/critical, **`95.8%` truly actionable** (`93.73%` out-of-fold on 5-fold grouped CV).

## 3. Causal Invariance & Flag Budget Verification
- **`submission/R5_emerging_flags.csv`:** `75` total flags across all 26 weeks (`36` in train weeks 1–13 = `2.77/wk`; `39` in test weeks 14–26 = `3.00/wk`; maximum `3` flags in any single week; `75/75` evidence checks valid).
- **`FULL_CODE/test_detector_invariance.py data`:** Shuffles `store_id`/`feedback_id`, shifts all timestamps by `+10 weeks`, and corrupts all rows with `created_at >= cutoff`. Output for shifted `--as-of 2026-09-21` matched byte-for-byte (**3 flags, zero future leakage**).
- **Live TypeScript Detector (`src/lib/r5-detector.ts`):** Enforces identical `<= 3 flags/week` cap, `>= 2` valid feedback IDs, `NI01–NI03` exclusion, and causal week boundaries (`tests/r5-ml-calibration-detector.test.ts`).
