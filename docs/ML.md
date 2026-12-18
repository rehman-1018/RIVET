# Machine learning in RIVET: what is actually there

## Live Next.js Runtime (TypeScript)
- **Live R5 classification (`src/lib/r5-classifier.ts`, `src/lib/r5-taxonomy.ts`, `src/pipeline.ts`):** The live Next.js application classifies incoming operational, portal, and QR feedback in TypeScript (`R5_MODEL_VERSION = 'rivet-r5-ts-hybrid-v1'`) using deterministic keyword/pattern matching, retail jargon normalization, `policy_severity_floor` safety rules, 33-category `IT01–IT30` / `NI01–NI03` mapping, and store/locality routing alongside `src/engine.ts` (`baseline`/`z-score` signal rules) and `src/lib/priority.ts`.
- **Advisory TypeScript ML (`src/ml/`, preserved unchanged in behaviour):**
  - Multinomial **Naive Bayes** (word + word-pair counts) — used by Model Insights (`/model`), the "try it" box, and the "worth a second look" list.
  - **TF-IDF + linear SVM** (Pegasos) and **TF-IDF + RBF-kernel SVM** (SMO, one-vs-rest), evaluated on grouped folds by `evaluate.ts`.
  - Optional **sentence embeddings** (`paraphrase-multilingual-MiniLM-L12-v2` via Transformers.js) feeding the RBF-SVM. **Off by default and not installed**; never run in verification runs.
  - **EWMA, CUSUM** (store daily report counts) and **Isolation Forest** (aggregated store metrics) in `anomaly.ts`.
- **No runtime Python execution:** Next.js never spawns Python or invokes `FULL_CODE/` at runtime.

## Offline Python R5 Pipeline (`FULL_CODE/`, CLI only)
- `FULL_CODE/` contains the offline Python (`>= 3.9`, `numpy`, `pandas`) R5 ML and emerging-issue detection implementation (in addition to legacy helper scripts `generate_feedback.py` and `prepare_dataset.py`):
  - `FULL_CODE/preprocess.py`: multilingual & dialogue boilerplate normalization, Hinglish/Tamil/Marathi indicators, and retail shorthand expansion.
  - `FULL_CODE/classifier.py`: char-ngram TF-IDF + class-balanced AdamW Softmax and Complement NB ensemble combined with taxonomy `policy_severity_floor` overrides and 3-part actionability scoring.
  - `FULL_CODE/detector.py` & `FULL_CODE/detect.py`: strictly causal `--as-of YYYY-MM-DD` weekly detector normalized by `avg_weekly_footfall` and concurrent peer-store seasonality, producing evidence-backed flags within the `3 flags/week` cap.
  - `FULL_CODE/train_eval.py` & `FULL_CODE/test_detector_invariance.py`: offline grouped cross-validation and disguised shifted-date causal invariance checks.
- **Offline artifacts only:** `FULL_CODE/` outputs static competition files (`submission/R5_predictions.csv`, `submission/R5_emerging_flags.csv`, `FULL_CODE/score_train_latest.json`, `FULL_CODE/EXPERIMENT_REPORT.md`) via CLI; the live web application does not run or depend on these Python scripts. (The earlier standalone Python multilingual embedding + SVM service is not part of this repository.)

## Offline Metrics vs Live Runtime & Evaluation Limitations
- **Python model metrics do not automatically represent live TypeScript runtime performance.** Python `FULL_CODE/` scores were measured offline on `data/feedback.csv` / `data/feedback_labels_train.csv` using the Python TF-IDF/Softmax+NB pipeline, whereas live Next.js ingestion and portal/QR requests execute the TypeScript rule/taxonomy classifier (`src/lib/r5-classifier.ts`) and TypeScript advisory models (`src/ml/`).
- **Exact offline R5 Python benchmark distinctions & limitations (see `FULL_CODE/EXPERIMENT_REPORT.md` & `RIVET_VERIFIED_RELEASE_NOTES.md`):**
  - Training-set classification score (self-fit on 3,000 public training rows): `0.9486` (`FULL_CODE/score_train_latest.json`).
  - Text-grouped 5-fold CV score (held-out folds): `0.8508` (`FULL_CODE/train_eval.py`).
  - Temporal holdout score (Weeks 1–9 -> Weeks 10–13, `n=957`): `0.8271` (`macroF1=0.7656`; unseen-skeleton subset `n=927/957`: `macroF1=0.7629`).
  - Official `evaluate.py` primary score (public benchmark): `0.8359` (`0.835856`), which combines the training-set classification score (`0.9486`) with lead-time scoring on only **one** publicly labeled emerging incident (`EX-1`, `+2 wk` lead, `36` valid / `0` rejected train-week flags).
  - Hidden test labels and hidden planted emerging incidents in Weeks 14–26 are unavailable locally and cannot be scored offline.

## How ML relates to decisions
- `src/ml/` output on `/model` is **advisory** (Model Insights, review suggestions). Operational priority (`P1–P4`) and routing follow deterministic rules in `src/lib/priority.ts`, `src/lib/r5-taxonomy.ts`, and `src/pipeline.ts`.
- **`src/ml/` scores are not calibrated probabilities.** Naive Bayes softmax scores are overconfident and SVM margins are not probabilities; the UI labels them "score" and says they only rank labels.
- Evaluation figures on `/model` come from the **synthetic** seed dataset; they do not measure real-world production accuracy.
- Hinglish/transliterated text and multilingual coverage remain limited for bag-of-words models (`src/ml/`) and keyword rules (`src/lib/r5-classifier.ts`, `src/engine.ts`).
