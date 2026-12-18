# Notifications and activity

**Activity** (`incident_events`) records what happened. **Notifications** (`notifications`) tell a person something needs their attention. They are separate tables and separate screens (both shown on `/notifications`).

## Generation (server-side, in the same transaction as the change)
`notify_recipients(...)` (database function, not callable by app users) inserts one row **per recipient** with `dedupe_key = <event key>:<user id>` and `on conflict do nothing`, so a re-sent event, a refresh or a duplicate ingest never creates a second alert.

Recipients: all **admins**; **managers** whose `scope_region` / `store_id` cover the incident (no scope = network manager); **store_ops** of that incident's store; plus explicit extras (assignee). Analysts and viewers are not alerted. Scope fields can only be changed by the service role (RLS check on `users`).

| Event | Type | Emergency |
|---|---|---|
| P1 incident created by ingestion, or system priority escalated to P1 | `critical_incident` | yes |
| Manager raises priority to P1 | `critical_incident` | yes |
| Priority raised (not to P1) | `priority_escalated` | no |
| Owner/task assigned | `task_assigned` (assignee) | no |
| Task overdue | `action_overdue` (once per task per due date) | no |
| Evidence submitted / verification requested | `evidence_submitted` / `verification_required` | no |
| Evidence rejected or more requested | `evidence_rejected` (uploader) | no |
| Help requested / escalated | `help_requested` / `incident_escalated` | no |
| Resolved / reopened | `incident_resolved` / `incident_reopened` | no |

## Read vs acknowledge
`notification_reads` stores per-user `read_at` and `acknowledged_at`. `acknowledge_notification` is idempotent, only works on notifications visible to the caller, and writes one `alert_acknowledged` audit event per user. An unacknowledged emergency alert **re-appears as the modal on a fresh page load and as a banner for the rest of the session** (minimising is stored in `sessionStorage` only); it is gone only after acknowledgement, which is stored in the database and is per user.

## Delivery and its limits
- Delivered: **in-app** (bell, count, modal/banner, notification centre). The browser re-reads server state every 20 s while the tab is visible and on tab focus; there are no websockets.
- **Not implemented:** push notifications, email, SMS. Nothing in the UI or docs claims them.
- Overdue notifications are generated lazily when an operator opens the Command Center (`generate_overdue_notifications`, idempotent). **There is no background scheduler**; if nobody opens the app, none are produced (see `docs/INTEGRATIONS.md`).
- Broadcast notifications (`user_id` null, emerging signals) are readable only by users who can see the incident they describe.
