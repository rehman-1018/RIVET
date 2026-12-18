# External integrations: what exists and what does not

Nothing here is simulated. Where an integration is not implemented the app says nothing about it, and no code path reports a successful send.

| Integration | Status | Details |
|---|---|---|
| **Supabase Postgres / Auth** | Implemented | Used by the app. Verified against a local stand-in stack (real PostgreSQL 16 + PostgREST + a small auth gateway), **not** against a hosted project. See `docs/HOSTED_SUPABASE_CHECKLIST.md`. |
| **Supabase Storage** (evidence) | Implemented, policies executed only against a stub | Upload/download/sign calls are real `supabase-js` storage calls. The storage policies were executed in PGlite against a minimal `storage` schema stub and in the browser journey against a local storage stand-in. **Never run on hosted Supabase.** |
| **AI provider for Scout** (`AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL`, optional `AI_BASE_URL`) | Code present, **never exercised against a real provider** | `src/lib/scout/provider.ts` can call Anthropic or an OpenAI-compatible API. Unset keys mean the rules engine answers (this is the only mode ever run here). Tests use injected fake `fetch` functions to check request/response handling and validation; they do not prove a live provider works. |
| **Email** | **Not implemented** | No SMTP/API client, no templates, no recipients' email use. |
| **SMS** | **Not implemented** | |
| **Push / web push / mobile push** | **Not implemented** | No service worker, no subscriptions. |
| **Real-time subscriptions (websockets)** | **Not implemented** | The shell re-reads server state every 20 s while the tab is visible and on tab focus (`router.refresh()`). Alerts can therefore appear up to ~20 s late in another open session. |
| **Background overdue scheduler** | **Not implemented** | `generate_overdue_notifications()` is idempotent and is called when an operator loads the Command Center. If nobody opens the app, no overdue notification is created. A production deployment would call it from `pg_cron`, a Supabase scheduled function or a cron-triggered route using the service role; this was not built or tested. |
| **Python embedding / SVM service** | **Not in this archive** | See `docs/ML.md`. |
| **Sentence-embedding model (Transformers.js)** | Optional, off by default, not installed | Needs `npm i @huggingface/transformers` and a model download; not exercised in the verification runs. |

## What "notification" means in this product
In-app notifications only: rows in `notifications`, shown in the bell, the emergency modal/banner and `/notifications`. See `docs/NOTIFICATIONS.md`.
