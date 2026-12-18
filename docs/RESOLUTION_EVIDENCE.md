# Proof of resolution

A complaint is not resolved because someone clicked a button.

## Evidence
Kinds: before/after/inspection photo, maintenance report, repair document, staff verification note, invoice/work-order reference, other. Stored in the **private** Supabase Storage bucket `evidence` (object path `<incident id>/<uuid>-<safe name>`); only metadata is in Postgres (table `evidence`). No base64 in the database, no public URLs; the incident page uses **5-minute signed URLs** created under the viewer's own session.

Validation, in three layers: (1) server action: ≤ 10 MB, magic-byte sniffing (JPEG/PNG/WebP/PDF/UTF-8 text), extension must match content, file name sanitised; (2) database: `mime_type` allow-list, `size_bytes ≤ 10 MiB`, path must start with the incident id and contain no `..`; (3) bucket: size and mime limits plus storage policies calling `can_upload_evidence` / `can_view_evidence`. If the metadata row is refused after the file was stored, the file is removed.

Access: visible to the uploader, the incident's/tasks' assignee and managers/admins **who are also inside the incident's store/region scope** (RLS on `evidence` and `storage.objects`; both call the same `can_view_evidence`). Storage object names must be exactly `<incident uuid>/<file>`; nested, traversal and other-bucket names are refused.

**Deletion and overwrite:** there is no UPDATE or DELETE policy on the evidence bucket, so users cannot delete or replace evidence (write-once, for audit). A file whose metadata row was refused is removed by the server with the service role (`src/lib/evidence-cleanup.ts`), only for exact-shape paths with no referencing row. Evidence metadata rows cannot be edited or deleted by users either. Analysts and unrelated store staff cannot read it. No fake or placeholder proof is ever generated.

## States
Evidence: awaiting verification → approved / rejected / more requested (reason mandatory). Incident `verification_status`: not submitted, awaiting verification, approved, rejected, more requested.

## Rules enforced in the database
- Only assignees (or managers) submit evidence; closed incidents accept none.
- Reviewing is manager/admin only and **never the uploader**. Rejection returns the task to *in progress* and notifies the uploader.
- `set_incident_status` and `set_action_status` can **no longer set `resolved`**. Only `resolve_incident` can.
- **P1 and P2** need at least one *approved* evidence item and cannot be resolved by the person who did the work. An **administrator** may record a documented exception (≥ 10 characters) which is stored on the incident and in the audit trail. P3/P4 may be resolved by a manager without evidence.
- Resolution writes, in one transaction: incident status, `resolved_at`, `resolved_by` (worker), `verified_by` (verifier), resolution note, all linked tasks → resolved, an audit event with hours-to-resolve, and notifications.
- `reopen_incident` (manager, reason mandatory) restores the incident to active views; evidence history is kept.

The incident page shows original complaint, action taken, evidence with reviewer decisions, worker, verifier, timestamp and duration.

## Known limitations
- Real Supabase Storage was **not** available. The storage policy SQL was executed in PGlite against a minimal `storage` schema stub (17 tests incl. upload, download, update/delete denial, bad paths) and the browser journey used a local storage stand-in that delegates to the same helper functions. The policies have **not** run on hosted Supabase; see `docs/HOSTED_SUPABASE_CHECKLIST.md`.
- `reset_demo_data` deletes evidence rows but not stored files; delete orphaned objects in the bucket after resetting.
- No virus scanning; PDFs and text are served as-is via signed URLs.
