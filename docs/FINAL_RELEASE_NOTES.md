# RIVET final release — registration fix, cinematic intro, audit

## 1. Create Account: root cause and fix
**Observed:** Create Account failed and nothing was stored.
**What the source shows:** the exact text "Database is not supported yet" does not exist anywhere in this codebase, so it is not produced by RIVET. The code path is `LoginForm → registerAction / POST /api/auth/register → registerUserAccount → Supabase Auth createUser → RPC submit_registration_request`. Everything the RPC needs (`registration_requests`, `user_role_audit`, `approval_policy`, `users.account_status`, the new `handle_new_user`) is created only by `supabase/migrations/20261210000001_roles_approvals_realtime_workload.sql`. That migration passes against real Postgres semantics in the PGlite suite, so the code is correct **when it is applied**.
**Most probable cause (not verifiable without your project):** that migration has not been applied to the hosted Supabase project. The RPC then fails with PostgREST `PGRST202` / `PGRST205`, and the old code collapsed every such failure into a generic "Database operation failed" message after creating (then deleting) an Auth identity, so the real cause was invisible.
**Fixes made:**
- Preflight check *before* any identity is created; an unmigrated database now returns an explicit, actionable message naming the migration file, and creates nothing.
- Schema-missing errors (`PGRST202/204/205`, `42883`, `42P01`, `42703`) are classified and surfaced instead of hidden (`isSchemaMissingError`, `mapAdminDbError`).
- Success is reported only when the RPC returned the stored request row.
- Partial-failure safety: the Auth identity is deleted if persistence fails; if that cleanup also fails the response says so, and a retry with the same email+password is reconciled (password verified with the anon key first) instead of "already exists" forever. Pending requests are idempotent; approved/rejected accounts are never reopened or revealed.
- Polished PENDING_APPROVAL confirmation screen with the required wording.
No RLS, role or approval policy was weakened. The service-role key remains server-only (`npm run check:bundle` passes).

## 2. Registration & approval workflow (already present, verified, unchanged)
Create Account → Auth identity (trigger forces `role=viewer`, `account_status=pending`) → `submit_registration_request` (one transaction: profile, request, audit row, approver notifications) → pending gate in `(app)/layout.tsx` → Admin/Manager decide via `decide_registration_request` (self-approval, scope and role-escalation guards, row lock against double decisions, audit + applicant notification) → approved users get a role, rejected users see the reason. `/users` lists pending/decided requests with history; `GET/POST /api/approvals` is server-authorised.

## 3. Intro (15 s, Canvas 2D, no new dependencies)
Files: `src/lib/intro-timeline.ts` (single clock + palette), `src/lib/intro-renderer.ts` (lazy-loaded canvas film), `src/lib/intro-audio.ts` (procedural Web Audio score), `src/components/RivetIntro.tsx`.
Scenes: 0–3 network awakens; 3–7 five feedback fragments travel to their stores; 7–10 amber trails + intelligence hub; 10–13 five extruded brushed-titanium letters (Manrope 800, the app's brand face) lock one by one, amber sweep at 12.55 s, impact; 13–15 backdrop dissolves into the real sign-in page. The look is perspective-projected Canvas 2D with extruded geometry, not WebGL/Three.js.
Controls: Skip Intro (and Esc), mute + volume (preferences persisted), Enable Sound. Audio never starts before a user gesture (unless the browser already reports user activation), is capped by a compressor, joins the timeline mid-way if enabled late, and is destroyed at 15 s or on skip/unmount.
Fallbacks: `prefers-reduced-motion` → static logo + "Continue to sign in" (auto-continues); canvas unavailable or 1-core/1 GB devices → 4.6 s CSS wordmark intro; any renderer error falls back instead of blocking sign-in.

## 4. Setup
```
npm ci
cp .env.example .env.local        # fill NEXT_PUBLIC_SUPABASE_URL / ANON_KEY / SUPABASE_SERVICE_ROLE_KEY
npm run dev                       # or: npm run build && npm start
```
### Migrations (hosted project)
```
npx supabase link --project-ref <your-ref>
npx supabase db push              # applies every file in supabase/migrations in order
```
or paste each file, in filename order, into the Supabase SQL Editor (the one that matters here is `20261210000001_…`). Then run `supabase/verify/registration_schema.sql`; every row must be `true`. Make sure at least one approved admin exists (`npm run seed` / `npm run demo:setup`) so there is someone to approve requests.

## 5. Test results (this environment: Node 22.23.5, 1 CPU core, no Supabase credentials)
| Test | Result | Notes |
|---|---|---|
| TypeScript (`tsc --noEmit`) | Pass | no errors |
| Lint (`next lint`) | Pass | no warnings or errors |
| Unit tests (`vitest run`) | Pass | 330 passed, 30 skipped (live-Supabase suites), 28 files; baseline before changes was 311 passed |
| New tests | Pass | `register.test.ts` (9), `intro.test.tsx` (13); legacy intro tests updated for the new design |
| Production build (`next build`) | Pass | built with dummy public env vars; `check:bundle` found no secrets |
| Approval / rejection / security logic | Pass (PGlite) | existing real-SQL tests: self-approval blocked, escalation blocked, out-of-scope blocked, double decision blocked, pending users denied reads/writes, reject + suspend, last-admin protection |
| Intro animation (real Chromium, production build) | Pass | cinematic mode, all 5 scenes observed, completed at 15.2 s, sign-in form visible, no page errors; 1-core fallback path also exercised (completes in ~4.6 s) |
| Playwright e2e (`npm run e2e`) | Not run | needs a live Supabase project and seeded accounts |
| Supabase registration (live) | Not verified | no credentials here |
| Admin approval (live) | Not verified | no credentials here |
| Sound | Partially verified | scheduling/lifecycle/gesture rules unit-tested against a mocked AudioContext; I could not listen to it, so mix balance and loudness are unverified by ear |

To verify live: `npm run test:live` (set `RIVET_LIVE=1` env per `tests/live/env.ts`) and `npm run e2e` against a dev/test project, never production.

## 6. Known limitations
- The Create Account root cause is inferred from the source; confirm by running the verify SQL against your project.
- Real frame rate was not measured: the sandbox has one CPU core and software rendering. The renderer degrades its glow passes automatically when frames run slow.
- The 3D look is Canvas 2D projection, not true WebGL/PBR; the wordmark uses the app's Manrope typeface rather than a separate logo file (none exists in the repo besides the SVG mark).
- The project-wide audit was limited to what the test suite and build exercise; mobile layouts, filters, reports and ingestion were not re-verified in a browser beyond the existing automated tests.
