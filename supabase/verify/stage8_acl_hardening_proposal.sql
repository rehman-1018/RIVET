-- RIVET Stage 8 ACL Hardening Proposal (FOR HUMAN REVIEW & EXPLICIT APPROVAL ONLY)
-- Target project: Falcon Team Rivet1 (byxmuacrmnkqiwsmzsjg)
-- DO NOT run automatically. Verify project ref and backups before executing.

-- ---------- 1. PRE-CHANGE READ-ONLY VERIFICATION & SNAPSHOT ----------
-- Capture and save outputs BEFORE executing Section 2:
SELECT
  c.relname AS table_name,
  pg_get_userbyid(c.relowner) AS table_owner,
  COALESCE(NULLIF(r.rolname, ''), 'PUBLIC') AS grantee,
  string_agg(a.privilege_type, ', ' ORDER BY a.privilege_type) AS privileges,
  c.relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN LATERAL aclexplode(c.relacl) AS a ON true
LEFT JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public'
  AND c.relname IN (
    'approval_policy', 'registration_requests', 'user_role_audit',
    'workload_config', 'workload_batches', 'workload_recommendations'
  )
GROUP BY c.relname, c.relowner, r.rolname, c.relrowsecurity
ORDER BY c.relname, grantee;

-- Check default ACLs in public schema for future tables created by postgres:
SELECT
  pg_get_userbyid(defaclrole) AS owner_role,
  defaclobjtype AS object_type,
  COALESCE(NULLIF(r.rolname, ''), 'PUBLIC') AS grantee,
  string_agg(a.privilege_type, ', ' ORDER BY a.privilege_type) AS default_privileges
FROM pg_default_acl d
LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
LEFT JOIN LATERAL aclexplode(d.defaclacl) AS a ON true
LEFT JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public' OR d.defaclnamespace = 0
GROUP BY d.defaclrole, d.defaclobjtype, r.rolname
ORDER BY owner_role, object_type, grantee;

-- Confirm RLS policies, workload_config.mode ('auto'), and evidence storage before changes:
SELECT tablename, policyname, permissive, roles, cmd FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'approval_policy', 'registration_requests', 'user_role_audit',
    'workload_config', 'workload_batches', 'workload_recommendations'
  )
ORDER BY tablename, policyname;

SELECT key, mode, auto_assign_critical, max_batch_size FROM public.workload_config;
SELECT id, public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = 'evidence';

-- ---------- 2. STAGE 8 ACL HARDENING SQL (ATOMIC TRANSACTION) ----------
-- Preserves table ownership (postgres), triggers, and SECURITY DEFINER RPC execution.
-- Revokes SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER/MAINTAIN from PUBLIC, anon, authenticated,
-- restores strictly SELECT to authenticated (enforced by existing RLS), and retains CRUD for service_role.
/*
BEGIN;

REVOKE ALL PRIVILEGES ON TABLE
  public.approval_policy,
  public.registration_requests,
  public.user_role_audit,
  public.workload_config,
  public.workload_batches,
  public.workload_recommendations
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.approval_policy,
  public.registration_requests,
  public.user_role_audit,
  public.workload_config,
  public.workload_batches,
  public.workload_recommendations
TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.approval_policy,
  public.registration_requests,
  public.user_role_audit,
  public.workload_config,
  public.workload_batches,
  public.workload_recommendations
TO service_role;

COMMIT;
*/

-- ---------- 3. POST-CHANGE VERIFICATION ----------
-- Re-run Section 1 pg_class.relacl query and confirm:
--   - PUBLIC: no row / no grants
--   - anon: no row / no grants
--   - authenticated: SELECT only, with rls_enabled = true
--   - service_role: DELETE, INSERT, SELECT, UPDATE
--   - postgres: remains table_owner with full ownership privileges
--   - workload_config.mode: unchanged ('auto')

-- ---------- 4. EXACT EMERGENCY ROLLBACK SQL (FROM PRE-CHANGE SNAPSHOT) ----------
-- Only use if an unforeseen client regression occurs; restores Section 1 pre-change grants.
-- Confirm whether PUBLIC held any privileges in Section 1 before running.
/*
BEGIN;

GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLE
  public.approval_policy,
  public.registration_requests,
  public.user_role_audit,
  public.workload_config,
  public.workload_batches,
  public.workload_recommendations
TO anon, authenticated;

COMMIT;
*/
