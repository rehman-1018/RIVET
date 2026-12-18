# Items that need a real hosted Supabase project (not verified here)

Nothing below was executed against hosted Supabase. Run these before trusting the deployment.

1. **Apply all 7 migrations in order** in the SQL editor or with the CLI, then `npm run demo:setup` (needs the service-role key). Confirm no errors, especially the `do $$` block that creates the `evidence` bucket and `storage.objects` policies.
2. **Bucket settings**: `evidence` is private, 10 MiB limit, MIME allow-list (JPEG, PNG, WebP, PDF, text). Check in Storage → Policies that only `evidence_obj_select` and `evidence_obj_insert` exist for `authenticated` on that bucket and that there is **no** update/delete policy.
3. **Policy behaviour on real Storage** (needs signed-in test users in the hosted Auth): assigned store staff can upload to `<incident id>/<file>`; another store's staff, analysts and viewers cannot upload or read; a manager outside the incident's region cannot read; nobody can overwrite or delete an object with a user session; a signed URL expires after 5 minutes.
4. **Column names** `storage.objects.name` / `bucket_id` and the helper `storage.foldername()` are assumed. The policies call `public.evidence_object_incident(name)` instead of `foldername`, so only `name` and `bucket_id` matter.
5. **Auth**: hosted email auth settings, password policy, and that `handle_new_user` creates `public.users` rows with role `viewer`. Assign roles, `scope_region` and `store_id` with the service role (users cannot edit them).
6. **Service-role key** only in server environment variables (Vercel), never `NEXT_PUBLIC_*`. Run `npm run check:bundle` on the production build.
7. **Orphan cleanup**: the upload action removes an orphaned object with the service role. Confirm `SUPABASE_SERVICE_ROLE_KEY` is set in the deployment or orphans will remain (they are unreachable without a metadata row).
8. **Scheduler**: create the job that calls `generate_overdue_notifications()` if overdue alerts must exist when nobody is using the app (not built).
9. **Live suites** `RIVET_LIVE=1 npm run test:live` against the hosted project (they create and then clean up test rows; use a non-production project).
10. **Rate limits / quotas** of hosted PostgREST and Storage, and latency of the 20-second refresh loop at your user count.
