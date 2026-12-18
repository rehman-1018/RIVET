-- Fix Phone OTP customer provisioning in handle_new_user trigger.
-- Phone-only Supabase Auth signups (provider='phone' with null email) belong to the Customer Portal,
-- whereas email/OAuth signups remain least-privilege pending staff/viewer accounts awaiting admin verification.
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_j jsonb := to_jsonb(new);
  v_meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_app jsonb := coalesce(v_j->'raw_app_meta_data', '{}'::jsonb);
  v_has_confirmed_col boolean := v_j ? 'email_confirmed_at';
  v_has_phone_col boolean := v_j ? 'phone_confirmed_at';
  v_confirmed boolean := case
    when v_has_confirmed_col then nullif(v_j->>'email_confirmed_at', '') is not null
    else false
  end;
  v_phone_verified boolean := case
    when v_has_phone_col then nullif(v_j->>'phone_confirmed_at', '') is not null
    else false
  end;
  v_phone text := nullif(btrim(coalesce(v_j->>'phone', '')), '');
  v_email text := nullif(lower(btrim(coalesce(new.email, ''))), '');
  v_provider text := coalesce(nullif(btrim(v_app->>'provider'), ''), case when v_phone is not null and v_email is null then 'phone' else 'email' end);
  v_is_phone_customer boolean := (v_provider = 'phone' and v_email is null and v_phone is not null);
  v_name text := left(
    coalesce(nullif(btrim(v_meta->>'full_name'), ''), nullif(btrim(v_meta->>'name'), ''), nullif(split_part(coalesce(v_email, ''), '@', 1), ''), v_phone, 'Customer'),
    120
  );
  v_city text := nullif(left(btrim(coalesce(v_meta->>'city', '')), 80), '');
begin
  insert into public.users(id, name, email, phone_e164, phone_verified, role, account_status, account_type, email_verified, email_verified_at, auth_provider, city)
  values (
    new.id,
    v_name,
    v_email,
    v_phone,
    v_phone_verified,
    'viewer',
    case when v_is_phone_customer and v_phone_verified then 'approved' else 'pending' end,
    case when v_is_phone_customer then 'customer' else 'staff' end,
    v_confirmed,
    case when v_confirmed then now() else null end,
    v_provider,
    v_city
  )
  on conflict (id) do nothing;

  return new;
end $$;
