# RIVET — Retail Intelligence & Incident Response

### ZENITH'26 | RT-05

**Turn retail feedback into actionable intelligence.**

RIVET is an AI-powered retail operations platform designed to transform customer feedback and store-level signals into structured insights for issue classification, severity assessment, incident routing, and operational response.

It brings feedback intelligence and retail workflows into a unified workspace—helping teams identify recurring problems, prioritize critical issues, and make evidence-informed decisions.

> **RT-05 Submission:** Includes the application source, ML classification pipeline, emerging-incident detection artifacts, evaluation tooling, datasets, and reproducible submission package.

| Resource | Link |
|---|---|
| GitHub Repository | [RIVET](https://github.com/rehman-1018/RIVET) |
| Live Demo | [RIVET Live Demo](https://rivet-2dyslb0vx-falcon-aecb.vercel.app) |
| Hackathon | ZENITH'26 |
| Problem Track | RT-05 |

---

## ✨ Why RIVET?

Retail teams often face fragmented customer feedback, delayed issue discovery, and inconsistent escalation. RIVET aims to bridge the gap between raw customer signals and operational action.

### Core Capabilities

- **Feedback Intelligence** — Organize customer feedback into structured issue categories.
- **Severity Prioritization** — Identify high-priority issues for review and escalation.
- **Incident Routing** — Connect classified issues with operational workflows.
- **Emerging Signal Detection** — Generate evidence-backed emerging incident flags through the RT-05 detector.
- **Operational Visibility** — Provide a unified workspace for tracking signals, incidents, and briefs.
- **Reproducible ML Evaluation** — Include prediction artifacts, evaluation scripts, and verification tooling.

---

## 🧠 RT-05 Machine Learning

The RT-05 submission includes a classification pipeline and an emerging-incident detector.

| Component | Purpose |
|---|---|
| Issue Classification | Assign feedback to issue categories |
| Severity Prediction | Estimate operational severity |
| Actionability | Identify feedback requiring operational attention |
| Emerging Flags | Detect candidate emerging patterns using evidence |
| Evaluation | Measure classification and detector performance |
| Reproducibility | Verify submission files and detector outputs |

### Evaluation Snapshot

The recorded local validation run reported:

- Group cross-validation accuracy: **80.33%**
- Group cross-validation macro-F1: **79.74%**
- Severity weighted-F1: **84.95%**
- Actionable weighted-F1: **95.21%**
- Classification score: **84.91%**
- Expected Calibration Error: **3.49%**

Temporal validation on held-out weeks reported:

- Accuracy: **77.53%**
- Macro-F1: **76.56%**
- Severity weighted-F1: **83.09%**
- Actionable weighted-F1: **94.31%**

These are recorded offline evaluation results, not guarantees of live production performance.

The offline ML submission and the web application are related project components. Live integration of every offline detector artifact into the application should not be assumed.

---

## 🏗️ Architecture

```mermaid
flowchart TD
    A[Customer Feedback & Retail Signals] --> B[Data Ingestion]
    B --> C[Validation & Processing]
    C --> D[ML Classification]
    D --> E[Severity & Actionability]
    E --> F[Incident Routing]
    F --> G[Operational Workspace]

    C --> H[RT-05 Emerging Incident Detector]
    H --> I[Evidence-backed Flags]
    I --> G
```

---

## 🛠️ Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | Next.js, React, TypeScript |
| Backend | Next.js API Routes |
| Database & Authentication | Supabase |
| Testing | Vitest, PGlite |
| ML & Evaluation | Python, scikit-learn |
| Deployment | Vercel |
| Version Control | Git, GitHub |

---

## 📸 Application Screenshots

Screenshots of the deployed application will be added here.

Suggested screenshots:

- Main dashboard
- Feedback ingestion
- Signals / incidents view
- Brief generation

---

## 🚀 Getting Started

### Prerequisites

- Node.js
- npm
- Python
- Supabase project and configured environment variables for live integrations

### Clone the Repository

```bash
git clone https://github.com/rehman-1018/RIVET.git
cd RIVET
```

### Install Dependencies

```bash
npm install
```

Configure required environment variables locally using the project's environment template.

Never commit credentials, API keys, or Supabase service-role keys.

### Run the Development Server

```bash
npm run dev
```

Open the application at:

```text
http://localhost:3000
```

### Run Validation

```bash
npm test
npm run typecheck
npm run build
npm run check:bundle
```

---

## 📦 RT-05 Submission Artifacts

The repository contains:

| Directory / File | Description |
|---|---|
| `FULL_CODE/` | Python detector, classification, and evaluation tooling |
| `submission/` | RT-05 prediction and emerging-flag artifacts |
| `data/` | Dataset files included in the submission |
| `scripts/` | Import and packaging utilities |
| `tests/` | Application and regression tests |
| `src/` | Application source code |
| `supabase/` | Database configuration and migrations |
| `MANIFEST_SHA256.txt` | Integrity manifest |

### Submission Package

The project includes a submission packaging and verification script:

```bash
python scripts/package-submission.py --verify-only
```

To generate the package:

```bash
python scripts/package-submission.py
```

---

## 🧪 Testing & Verification

The recorded final validation run reported:

| Validation | Result |
|---|---:|
| Automated tests passed | 574 |
| Skipped tests | 30 |
| Failed tests | 0 |
| TypeScript typecheck | Passed |
| Production build | Passed |
| Browser bundle secret scan | Passed |
| Submission package verification | Passed |
| Detector invariance tests | Passed |

Some skipped tests and external integrations require a live environment. These results reflect the recorded local validation run, not a guarantee of live production behavior.

---

## 🔐 Security

RIVET includes server-side authorization and rate-limiting controls, alongside security-oriented tests.

Security practices include:

- Server-side authorization checks
- Rate limiting on relevant API routes
- Input validation
- Security-oriented regression tests
- Protection against exposing server-side secrets in browser bundles

Production integrations should be configured with appropriate environment variables, database policies, and access controls.

Never expose Supabase service-role credentials in client-side code.

---

## 🎯 Project Objective

RIVET aims to connect retail feedback, AI-driven classification, and operational response in one platform.

By turning unstructured customer feedback into structured intelligence, RIVET supports better issue visibility, prioritization, and evidence-informed decision-making.

---

## 👥 Hackathon

**Project:** RIVET  
**Hackathon:** ZENITH'26  
**Problem Track:** RT-05

Built with a focus on retail intelligence, ML-assisted issue classification, and operational workflows.

---

*RIVET is a hackathon prototype. ML predictions and emerging flags are decision-support signals and should be reviewed before operational action.*
