-- Read-only Stage Two verification checks. Run in Supabase SQL Editor AFTER applying 20261211000001_stage2_portal_auth_outbox_jobs.sql.
select 'customers table' as check, to_regclass('public.customers') is not null as ok
union all select 'customer_submissions table', to_regclass('public.customer_submissions') is not null
union all select 'email_outbox table', to_regclass('public.email_outbox') is not null
union all select 'workload_jobs table', to_regclass('public.workload_jobs') is not null
union all select 'assignment_audit table', to_regclass('public.assignment_audit') is not null
union all select 'users.account_type column', exists (select 1 from information_schema.columns where table_schema='public' and table_name='users' and column_name='account_type')
union all select 'users.email_verified column', exists (select 1 from information_schema.columns where table_schema='public' and table_name='users' and column_name='email_verified')
union all select 'list_portal_stores() rpc', exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='list_portal_stores')
union all select 'sync_my_email_verification() rpc', exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='sync_my_email_verification')
union all select 'incident_auto_workload_enqueue trigger', exists (select 1 from pg_trigger where tgname='incident_auto_workload_enqueue')
union all select 'RLS on customer_submissions', (select relrowsecurity from pg_class where oid='public.customer_submissions'::regclass)
union all select 'RLS on email_outbox', (select relrowsecurity from pg_class where oid='public.email_outbox'::regclass)
union all select 'RLS on workload_jobs', (select relrowsecurity from pg_class where oid='public.workload_jobs'::regclass)
union all select 'RLS on assignment_audit', (select relrowsecurity from pg_class where oid='public.assignment_audit'::regclass);
