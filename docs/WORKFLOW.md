# End-to-end workflow

```
Feedback → classification → priority decision → incident (grouped, de-duplicated) → alert to the right managers
  → assignment → task acknowledged → work started → evidence submitted → manager verification → resolution → audit
```

| Step | Who | Function / screen | Persisted as |
|---|---|---|---|
| Ingest | analyst/manager/admin (CSV) or seed | `ingest_batch` | feedback, incident, `incident_created` event, per-recipient P1 alerts |
| Assign owner | manager/admin | `assign_incident` (incident page, Command Center row) | `owner_assigned` event, `task_assigned` notification |
| Create task | manager/admin | `create_incident_action` | action + `action_started` event |
| Acknowledge / start / ask for help | the assignee or a manager | `set_action_status` | `task_acknowledged` / `work_started` / `help_requested` |
| Submit evidence | assignee or manager | `uploadEvidenceAction` → `register_evidence` | evidence row + file, `evidence_submitted`, incident awaits verification |
| Ready for verification | assignee or manager | `request_verification` (P1/P2 need evidence) | `verification_requested`, managers notified |
| Review evidence | manager/admin (not the uploader) | `review_evidence` | `evidence_approved` / `evidence_rejected` / `more_evidence_requested` |
| Resolve | manager/admin (not the worker for P1/P2) | `resolve_incident` | status, resolver, verifier, `resolved` event |
| Reopen | manager/admin | `reopen_incident` | `reopened` event |
| Change priority | manager/admin | `set_incident_priority` | `priority_changed` event, override flag |

All transitions are validated in the database. Frontend buttons are hidden by role only as a convenience; direct INSERT/UPDATE/DELETE on incidents, actions, notes, events, evidence and notifications is revoked from `authenticated`, so the functions above are the only way in.

## Roles
| Role | Can |
|---|---|
| admin | everything below, plus resolve P1/P2 with a documented exception |
| manager | assign, create tasks, change priority, verify evidence, resolve, reopen, dismiss |
| analyst | read everything allowed by RLS, change status (not dismiss/new), add notes, ingest CSV |
| store_ops | work assigned tasks, add notes, submit evidence on incidents they are assigned to |
| viewer | read only |

## Read and write scope
Migration 7 restricts what each signed-in user can read and change (incidents, feedback, events, tasks, notes, evidence, stores, reports, broadcast notifications): `admin` is never restricted; a user with a `store_id` is limited to that store; otherwise `scope_region` limits to a region; otherwise managers/analysts/viewers remain network-wide (existing behaviour) and `store_ops` see nothing until a store is assigned. Writes are checked by triggers because the workflow functions are SECURITY DEFINER; work cannot be assigned to someone who cannot see the incident. Tested in `tests/scope.pglite.test.ts` (18 tests) and browser journey H.

Remaining limits: managers can read the `users` list (names and roles) for the whole network; `list_assignable_users` returns all assignable staff; `detection_config` and ingestion-job history are not store-scoped (jobs are hidden from store staff only).
