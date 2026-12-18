-- Read-only checks. Run in the Supabase SQL Editor AFTER applying migrations. Every row should say ok = true.
select 'registration_requests table' as check, to_regclass('public.registration_requests') is not null as ok
union all select 'user_role_audit table', to_regclass('public.user_role_audit') is not null
union all select 'approval_policy table', to_regclass('public.approval_policy') is not null
union all select 'users.account_status column', exists (select 1 from information_schema.columns where table_schema='public' and table_name='users' and column_name='account_status')
union all select 'submit_registration_request()', exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='submit_registration_request')
union all select 'decide_registration_request()', exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='decide_registration_request')
union all select 'on_auth_user_created trigger', exists (select 1 from pg_trigger where tgname='on_auth_user_created')
union all select 'RLS on registration_requests', (select relrowsecurity from pg_class where oid='public.registration_requests'::regclass)
union all select 'anon cannot execute submit_registration_request', not has_function_privilege('anon', 'public.submit_registration_request(uuid,text,text,user_role,text,text,uuid,text)', 'execute')
union all select 'at least one approved admin exists', exists (select 1 from public.users where role='admin' and account_status='approved' and is_active);

-- After a test registration (use a throwaway email), confirm it landed as pending with no privileges:
-- select u.email, u.role, u.account_status, r.status, r.requested_role from public.users u join public.registration_requests r on r.user_id = u.id order by r.created_at desc limit 5;
