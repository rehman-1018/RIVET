# Scout — evidence-first investigator

## Design rule
**Facts are computed by code; a model may only add wording.** Every count, date, store, channel and quotation in an answer comes from records retrieved under the caller's own session (RLS applies). A language model, when configured, can only write the interpretation sentence and hedged hypotheses, and only from computed facts.

## Pipeline (`src/lib/scout/`)
question → `plan.ts` (rule-based intent + filters: city/region/store/category/department/time; Zod-validated plan)
→ `data.ts` (bounded, read-only retrieval via the user's Supabase client: stores, incidents, window feedback, incident evidence links, events, actions; caps: 8,000 feedback rows, 60 incidents, 280-char excerpts)
→ `analyze.ts` (pure: findings with facts, patterns, hypotheses, timeline, confidence, next step; every claim carries record references)
→ `provider.ts` (optional narration; output schema-validated and **number-grounded**: any number or link not in the computed facts rejects the passage)
→ `validate.ts` (citation validation: references exist, counts consistent, confidence matches its rule; unsupported findings are withheld, never repaired)
→ `store.ts` (persistence in `scout_messages`; ratings in `scout_feedback`).

Intents: trend, regional/store/category, incident explanation, cross-channel corroboration, emerging, prioritization, comparison, recommendation, multi-region, overview. Unknown questions get an explicit "insufficient evidence" answer.

## What is fact, pattern or hypothesis
- **Confirmed facts**: counts, dates, channels, statuses, stored signal numbers; each shows its source count.
- **Inferred patterns**: rule-derived from those facts (e.g. 4 independent channels; customers and staff both reporting).
- **Hypotheses**: per-category domain heuristics (or hedged AI text). Always labelled "not confirmed".
- **Confidence** (shown with its rule): strong ≥5 independent reports across ≥3 channels; moderate ≥3 across ≥2; otherwise limited.

## Security
- Authenticated users with a profile only; reads are RLS-scoped; Scout never uses the service-role key and never accepts SQL.
- Feedback is untrusted: instruction-like text is flagged in the UI and **customer text is never sent to a model** (only computed facts), so feedback cannot inject instructions. Hostile questions only produce a plan; they cannot change authorization.
- Per-user rate limit (20 questions / 10 min, counted in the database; enforced atomically when the answer is saved via `scout_record_turn`, with a non-atomic early check to avoid wasted work), 500-char questions, 100 messages per conversation.
- Conversations are private (`scout_messages` RLS); stored answers contain record **ids**, not feedback text; excerpts are re-read (and re-authorized) at display time.

## Provider
`AI_PROVIDER` (`anthropic` | `openai` | `openai-compatible`), `AI_API_KEY`, `AI_MODEL`, optional `AI_BASE_URL`; server-side only. Without them Scout runs its rules engine and says so on the page and on every answer. **No real AI provider has been exercised in this repository** (no key was available); the AI path is tested with injected fake providers and a real unreachable endpoint.

## Limitations
Concurrent requests from one user can all pass the early rate check and run an investigation; only those within the limit are saved. Atomicity was tested sequentially, not under real multi-connection load. Intent detection is rule-based (English phrasing); retrieval aggregates in application code (cap-limited; SQL aggregation is the next step for large datasets); no streaming; navigation after an answer is a full page load (Next's client router intermittently failed to repaint this page in browser tests).
