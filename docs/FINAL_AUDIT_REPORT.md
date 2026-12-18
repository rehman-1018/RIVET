# Final audit report (v4)

Method: the supplied `RIVET_Falcon_v2.zip` was run and read (typecheck, tests, production build, browser journeys, migrations, server actions, pages). Every statement says whether it was **executed** or only **reasoned**. Current test counts are in `docs/TEST_RESULTS.md` and nowhere else; counts quoted below for the *original* archive are historical.

## Original archive (baseline, executed)
`npm ci` failed (lockfile out of sync). After `npm install`: typecheck clean, **198 tests passed, 30 skipped** (opt-in live suites). Four browser specs were already stale against the original pages (see P2-4).

## Findings and status
### P0
| # | Finding | Status |
|---|---|---|
| P0-1 | Any operator could mark any incident/task `resolved` with no evidence or verification. | **Fixed** (stage 6): only `resolve_incident`; P1/P2 need approved evidence; worker ≠ verifier. Executed: PGlite + browser. |
| P0-2 | Audit trail forgeable; protected columns writable directly by every writer. | **Fixed** (stage 6): direct writes revoked; role-checked SECURITY DEFINER functions; events immutable. Executed: PGlite. |
| P0-3 | **(found in v4)** `FOR ALL` policies on `stores` and `incident_feedback` also granted SELECT, so any manager could read every store/feedback link regardless of scope. | **Fixed** (migration 7): write-only policies. Executed: `tests/scope.pglite.test.ts`. |
| P0-4 | **(found in v4)** Broadcast notifications (`user_id` null) exposed incident titles outside the reader's scope. Found by the browser journey, missed by the first DB tests. | **Fixed** (migration 7). Executed: DB regression test + browser journey H. |

### P1
| # | Finding | Status |
|---|---|---|
| P1-1 | Lockfile out of sync; clean install failed. | Fixed. `npm ci` executed on Node 22.23.5 and 24.23.0. |
| P1-2 | No P1–P4 priority; keyword-only severity. | Fixed (stage 6). 23 unit tests. |
| P1-3 | Anyone could assign/create tasks. | Fixed: managers/admins only. |
| P1-4 | No per-recipient emergency alerts or acknowledgement. | Fixed, **in-app only**. |
| P1-5 | No evidence/verification model. | Added. |
| P1-6 | Users could edit routing-scope fields. | Locked by RLS `WITH CHECK`; tested. |
| P1-7 | **(v4)** Read access was network-wide for every signed-in role. | **Fixed where the data model allows** (store/region scope; see `docs/WORKFLOW.md`). Unscoped managers/analysts/viewers remain network-wide by design; unscoped `store_ops` see nothing. Executed: 18 DB tests + 3 browser tests. |
| P1-8 | **(v4)** Writes through SECURITY DEFINER functions bypassed RLS, so a manager of one region could have changed another region's incident. | **Fixed**: scope triggers on incidents/actions/notes/events/evidence and scope-first checks in five functions; assignment to a user who cannot see the incident is refused. Executed. |
| P1-9 | **(v4)** The upload action's cleanup would have silently failed on real Storage (users have no delete policy). | **Fixed**: server removes orphans with the service role for exact-shape paths with no row (`src/lib/evidence-cleanup.ts`). Executed only against the stand-in storage. |

### P2 / P3
Command Center and navigation rebuilt; Resolve tabs kept the table layout; four stale browser specs corrected (the app was right in each case: signals page renders cards, template link text, import status text, resolve default layout); Fraunces replaced by Manrope; ML scores relabelled "score, uncalibrated" in the UI and code comments (previously described as "calibrated-looking probabilities" and shown as percentages). README retains older stage notes with old counts; they are now marked historical.

## Executed vs not executed (v4)
| Claim | Evidence |
|---|---|
| Scope, authorization and storage-policy logic | **Executed**: PGlite on the real migrations (storage = minimal stub schema), 18 tests in `scope.pglite.test.ts`, plus browser journey H. |
| Evidence upload/download in a browser | **Executed** against a local stand-in storage gateway that calls the same SQL helper functions. |
| Hosted Supabase (Auth, Storage, policies, bucket) | **Not executed.** See `docs/HOSTED_SUPABASE_CHECKLIST.md`. |
| AI provider (Scout) | **Not executed** against any real provider; rules fallback only. |
| Email / SMS / push / websockets / scheduler | **Not implemented**; nothing simulates them (`docs/INTEGRATIONS.md`). |
| Python embedding/SVM service | **Not in the archive**; not integrated or claimed (`docs/ML.md`). TypeScript ML preserved. |
| Node 26 and intermediate Node versions | **Not executed** (declared range only). |

## Remaining limitations
Managers can list all user names; ingestion history is not store-scoped (hidden from store staff only); priority thresholds are reasoned defaults; `reset_demo_data` leaves stored evidence files; no human visual review of every screen.
