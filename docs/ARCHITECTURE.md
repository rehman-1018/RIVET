# Architecture

Next.js 15 App Router (server components + server actions) → Supabase (Postgres, Auth, Storage) with row-level security. **The database is the only source of truth**; pages read through shared query functions in `src/lib/dashboard.ts` / `src/lib/queue.ts`, and every mutation goes through a database function followed by `revalidatePath`.

```
src/engine.ts, src/pipeline.ts   classification, grouping, baselines, signal detection (pure, tested)
src/lib/priority.ts              the single priority/severity decision engine (pure, tested)
src/ml/                          TypeScript ML experiments (NB, TF-IDF+SVM, RBF-SVM, optional embeddings) – advisory, never feeds priority
supabase/migrations/             schema, ops functions, scout, stage-5 fixes, stage-6 workflow+evidence, ingest v2
src/lib/ops.ts                   zod-validated wrappers around the RPCs, DB-error → user message mapping
src/app/ops-actions.ts           server actions: authorize → RPC → revalidate
src/app/(app)/*                  Command Center, Signals, Incidents, Store Health, Tasks & Resolution, Notifications, Scout, Brief, Time Lens, Ingestion, Model, Settings
scripts/dev-stack/               local stand-in for Supabase (Postgres + PostgREST + minimal auth/storage gateway) for offline verification
```

## Feature dependency map (verified by running it, not by page existence)
| Feature | Frontend | Backend | Database | Tests | Status |
|---|---|---|---|---|---|
| Feedback ingestion (CSV/seed) | `/ingestion` | `previewCsvAction`, `commitCsvAction`, `persistBatch` | `ingest_batch` | unit, PGlite, live, browser C | working |
| Classification | – | `pipeline.ts` rules (+ `src/ml` advisory) | `feedback.category/confidence` | unit | working; ML model not used for decisions |
| Incident creation/grouping | Incidents | `pipeline.ts` | `incidents`, `incident_feedback` | unit, PGlite | working |
| Priority & severity | badges everywhere, explanation panel | `lib/priority.ts`, `set_incident_priority` | `priority*` columns | 23 unit + PGlite + browser G | working |
| Notifications | bell, modal/banner, `/notifications` | `notify_recipients`, `acknowledge_notification` | `notifications`, `notification_reads` | PGlite, live, browser G | in-app only |
| Tasks | Resolve board/table, incident page | `set_action_status`, `create_incident_action` | `actions` | PGlite, live, browser B/D/G | working |
| Resolution proof | incident page | `register_evidence`, `review_evidence`, `resolve_incident`, `reopen_incident` | `evidence`, storage | PGlite, browser G (stand-in storage) | working; real Supabase Storage unverified |
| Store Health, Scout, Brief, Time Lens | existing pages | existing | existing | existing suites + live | unchanged apart from priority fields |

## Consistency
All views read the same `incidents` row. After a mutation the action calls `revalidatePath` for the affected routes; the shell also refreshes server data every 20 s while visible. Verified: priority change, assignment, task status, evidence upload/approval, resolution and reopen show in Command Center counts, the incident page, the notification list and the audit feed (browser journey G and PGlite scenario tests).

## ML integration
See `docs/ML.md`. The TypeScript ML in `src/ml/` is preserved and advisory only. **No Python embedding/SVM service is included in this archive** and no Python ML integration is claimed. Scores are uncalibrated and never feed priority.

## Access scope
`admin` sees everything; `store_id` pins a user to a store; `scope_region` to a region; unscoped managers/analysts/viewers are network-wide; unscoped `store_ops` see nothing. Enforced by RLS read policies, by triggers on all workflow writes, and by the evidence/storage policies. See `docs/WORKFLOW.md`.
