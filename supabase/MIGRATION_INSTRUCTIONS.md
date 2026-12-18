# RIVET Database Migration Instructions

Apply all migrations in `supabase/migrations/` in exact filename order. Do **not** skip migration `20261210000001_roles_approvals_realtime_workload.sql`, as self-service registration (`submit_registration_request`), approval tracking (`registration_requests`, `approval_policy`, `user_role_audit`), and `users.account_status` depend on it.

## Migration Order
1. `20261125000001_rivet_schema.sql`
2. `20261126000001_incident_operations.sql`
3. `20261127000001_scout.sql`
4. `20261128000001_stage5_corrections.sql`
5. `20261201000001_priority_workflow_evidence.sql`
6. `20261201000002_ingest_priority.sql`
7. `20261202000001_scoped_access_storage.sql`
8. `20261210000001_roles_approvals_realtime_workload.sql` *(Required for Create Account, Admin/Manager approval queue, and AI workload distribution)*

## How to Apply Safely to Your Hosted Supabase Project

### Option A — Supabase SQL Editor (non-destructive)
1. Open your Supabase Dashboard → **SQL Editor**.
2. Open `supabase/migrations/20261210000001_roles_approvals_realtime_workload.sql`, paste its full contents, and click **Run**.
3. The migration is additive and idempotent (`add column if not exists`, `create table if not exists`, `create or replace function`, `on conflict do nothing`), preserving all existing users, stores, feedback, and incidents.

### Option B — Supabase CLI
```bash
npx supabase link --project-ref <your-project-ref>
npx supabase db push
```

## Verification SQL Queries
Run these read-only checks in Supabase SQL Editor after applying the migration:

```sql
-- 1. Confirm user lifecycle columns exist
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'users'
  and column_name in ('account_status', 'is_active', 'city', 'department');

-- 2. Confirm approval and workload tables exist
select table_name
from information_schema.tables
where table_schema = 'public'
  and table_name in ('registration_requests', 'approval_policy', 'user_role_audit', 'workload_config', 'workload_batches', 'workload_recommendations');

-- 3. Confirm registration and decision RPC functions exist
select routine_name
from information_schema.routines
where routine_schema = 'public'
  and routine_name in ('submit_registration_request', 'decide_registration_request', 'admin_manage_user', 'update_approval_policy', 'apply_workload_assignment');
```
