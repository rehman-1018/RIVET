-- Stage 11 (Phase 2 — ZENITH'26 R5 Voice-of-Store Engine Integration):
-- Additive, idempotent migration preserving all Stage 1-10 tables, enums, and workflows while adding:
--   1. public.issue_taxonomy (all 33 official R5 categories IT01-IT30 & NI01-NI03 + legacy mapping)
--   2. Store extensions (format, size_sqft, avg_weekly_footfall, opened_date, locality, qr_token, is_synthetic)
--   3. Feedback & Incident extensions (issue_type_id, actionable_flag, model_version, source_channel, data_source, is_synthetic)
--   4. Immutable R5 tables (r5_week_calendar, r5_raw_feedback, r5_training_labels, r5_emerging_flags, r5_eval_runs)
--   5. Nullable email / Phone OTP & QR source extensions on users, customers, customer_submissions + sms_outbox
--   6. Strict RLS, least-privilege ACLs, and service_role-only idempotent batch upsert RPCs

-- ---------- 1. Official 33-Category Issue Taxonomy ----------
create table if not exists public.issue_taxonomy (
  issue_type_id text primary key check (issue_type_id ~ '^(IT(0[1-9]|[12][0-9]|30)|NI0[1-3])$'),
  issue_type text not null,
  description text not null,
  owner_function text not null check (owner_function in ('Store Ops','Supply Chain','Merchandising','Digital','HR','None (not actionable)')),
  policy_severity_floor severity_level not null default 'low',
  policy_reason text not null default '',
  is_actionable_category smallint not null check (is_actionable_category in (0, 1)),
  examples text not null default '',
  legacy_category feedback_category not null,
  legacy_department department_type not null default 'Store Operations',
  created_at timestamptz not null default now()
);

insert into public.issue_taxonomy (
  issue_type_id, issue_type, description, owner_function, policy_severity_floor, policy_reason, is_actionable_category, examples, legacy_category, legacy_department
) values
  ('IT01', 'Long checkout queue / slow billing', 'Customers wait too long at billing; too few counters open; slow scanning.', 'Store Ops', 'low', '', 1, 'Waited 40 min at billing, only 2 counters open | Q at POS too long in evening peak', 'checkout_queue', 'Store Operations'),
  ('IT02', 'Understaffing / staff shortage on floor', 'Not enough staff on the floor or at counters; absenteeism; shift gaps.', 'HR', 'low', '', 1, 'No one in fruits section to weigh | 3 staff absent today, managed with 2 tills', 'staff_behavior', 'HR'),
  ('IT03', 'Unhelpful or poorly trained staff', 'Staff indifferent, ignore customers, do not know products or policies (no abuse or cheating).', 'HR', 'low', '', 1, 'Asked for ragi flour, staff just shrugged | Floor boy did not know about the offer', 'staff_behavior', 'HR'),
  ('IT04', 'Staff misconduct (abusive, harassment, cheating customers)', 'Abusive language, shouting, harassment, physical aggression, deliberate overcharging or cheating by staff.', 'HR', 'high', 'staff misconduct', 1, 'Billing staff shouted and used abusive language | Guard called a customer a thief in front of everyone', 'staff_behavior', 'HR'),
  ('IT05', 'Staff welfare grievance', 'Internal staff grievances: salary or incentive delays, overtime, weekly off, breaks, uniforms.', 'HR', 'low', '', 1, 'Salary not credited yet | Weekly off cancelled again for 2 staff', 'staff_behavior', 'HR'),
  ('IT06', 'Hygiene lapse (pests, dirty food areas, foul smell)', 'Pests (cockroaches, rats, flies), dirty food counters or bakery, foul smell, unclean washroom.', 'Store Ops', 'high', 'hygiene', 1, 'Cockroach near bakery counter | Rat droppings in the grocery aisle', 'cleanliness', 'Store Operations'),
  ('IT07', 'Store untidy / poor upkeep', 'Clutter, cartons in aisles, messy or unlabelled shelves, broken trolleys (no hygiene risk).', 'Store Ops', 'low', '', 1, 'Cartons lying in every aisle | Shelves are a mess, cannot find anything', 'cleanliness', 'Store Operations'),
  ('IT08', 'Physical safety hazard (wet floor, wiring, falling stock)', 'Slip or trip hazards, wet floors, exposed wiring, falling stock, blocked fire exit, broken glass.', 'Store Ops', 'high', 'safety', 1, 'Floor wet near entrance, no caution board | Loose wire hanging near billing', 'security', 'Store Operations'),
  ('IT09', 'Roof leak / water seepage', 'Water leaking from roof or AC ducts, seepage on walls or shelves, buckets kept in aisles.', 'Store Ops', 'low', '', 1, 'Water dripping from ceiling in aisle 6 | Seepage on the wall behind atta shelf', 'facilities', 'Store Operations'),
  ('IT10', 'Refrigeration / cold-chain failure', 'Freezer or chiller not cooling; frozen goods thawed or melted; dairy warm or spoiled because of temperature.', 'Store Ops', 'high', 'food safety', 1, 'Ice cream tubs soft and dripping | Chiller showing 14 degrees, curd sour', 'refrigeration', 'Store Operations'),
  ('IT11', 'Equipment breakdown (AC, lift, lights, scale, POS)', 'Non-refrigeration equipment broken: AC, lift/escalator, lights, weighing scale, billing machine, card machine.', 'Store Ops', 'low', '', 1, 'AC not working, store very hot | Weighing scale in veg section showing error', 'ac_temperature', 'Store Operations'),
  ('IT12', 'Carry-bag charge / checkout packing', 'Complaints about being charged for carry bags, poor packing at checkout.', 'Store Ops', 'low', '', 1, 'Charged Rs 15 for a carry bag without asking | Eggs packed under heavy items', 'checkout_queue', 'Store Operations'),
  ('IT13', 'Parking, access or store timings', 'Parking problems, entry/exit access, ramp, store opened late or closed early.', 'Store Ops', 'low', '', 1, 'No parking space, guard rude about it | Store closed at 9:30 though board says 10', 'facilities', 'Store Operations'),
  ('IT14', 'Out of stock / empty shelves', 'Regular items not available, empty shelves, repeated stock-outs.', 'Supply Chain', 'low', '', 1, 'Toor dal out of stock for a week | Milk over by 9 am every day', 'stock_shortage', 'Supply Chain'),
  ('IT15', 'Poor quality fresh produce', 'Rotten or stale fruits, vegetables, bread; poor fresh quality (not temperature-related).', 'Supply Chain', 'low', '', 1, 'Half the tomatoes were rotten | Bananas black inside', 'product_quality', 'Supply Chain'),
  ('IT16', 'Expired / near-expiry product on shelf', 'Expired or about-to-expire items on shelf or delivered; old stock not rotated.', 'Store Ops', 'high', 'food safety', 1, 'Bread on shelf was 2 days past expiry | Got biscuits that expired last month', 'product_quality', 'Store Operations'),
  ('IT17', 'Foreign object / contamination in product', 'Insects, stones, hair, plastic, glass or metal pieces found in a product.', 'Merchandising', 'high', 'food safety', 1, 'Found worms in the atta | Small stone in rice packet', 'product_quality', 'Merchandising'),
  ('IT18', 'Allergen / ingredient labelling error', 'Wrong or missing ingredient/allergen information, wrong veg/non-veg mark, label does not match contents.', 'Merchandising', 'high', 'allergen', 1, 'Green veg dot on a product that contains egg | Sesame present but not declared on the label', 'product_quality', 'Merchandising'),
  ('IT19', 'Shelf price vs bill price mismatch', 'Price on shelf tag differs from price charged at billing; wrong price tags.', 'Merchandising', 'low', '', 1, 'Shelf said Rs 99, billed Rs 120 | Old price tags still on shelf', 'pricing_mismatch', 'Merchandising'),
  ('IT20', 'Promotion / offer not applied', 'Advertised offer, discount or buy-one-get-one not applied at billing or online.', 'Merchandising', 'low', '', 1, 'Buy 1 get 1 on shampoo not given | 20% off on oil not applied in bill', 'promotions', 'Merchandising'),
  ('IT21', 'Private-label product quality', 'Saffron own-brand (Saffron Select / Saffron Kitchen) products: taste, texture, quantity, packaging quality.', 'Merchandising', 'low', '', 1, 'Saffron Select atta makes hard rotis | Saffron Kitchen namkeen packet half empty', 'product_quality', 'Merchandising'),
  ('IT22', 'Assortment request / product not carried', 'Store does not carry a product or variety customers want (not a temporary stock-out).', 'Merchandising', 'low', '', 1, 'Please keep Jain products | No sugar-free options at all', 'product_availability', 'Merchandising'),
  ('IT23', 'Online order delivery delay / missed slot', 'Home delivery late, missed slot, order not delivered.', 'Supply Chain', 'low', '', 1, 'Ordered for 7-9 pm slot, came next morning | Order still not delivered', 'delivery', 'Supply Chain'),
  ('IT24', 'Wrong or missing items in online order', 'Items missing from delivery, wrong item or wrong variant delivered, substitution without consent.', 'Supply Chain', 'low', '', 1, '2 items missing from my order | Got toned milk instead of full cream', 'delivery', 'Supply Chain'),
  ('IT25', 'Damaged or leaking items on delivery', 'Items arrived broken, crushed, leaking or with torn packaging.', 'Supply Chain', 'low', '', 1, 'Oil pouch leaking all over the bag | 4 eggs broken', 'delivery', 'Supply Chain'),
  ('IT26', 'App / website crash, login or bug', 'App or website not opening, crashing, login/OTP problems, cart or search bugs.', 'Digital', 'low', '', 1, 'App crashes at checkout | OTP not coming', 'app_website', 'Digital'),
  ('IT27', 'Payment failure / money debited but order failed', 'UPI/card payment failed, amount debited without order or bill, double debit.', 'Digital', 'medium', 'customer money held without service (RBI turn-around-time rules for failed digital payments)', 1, 'Money debited but order failed | UPI failed at counter but amount deducted', 'billing_payment', 'Digital'),
  ('IT28', 'Refund / return not processed', 'Refund or return pending, refund amount wrong, no update on refund.', 'Digital', 'low', '', 1, 'Refund pending for 12 days | Returned item but refund not received', 'returns_refunds', 'Digital'),
  ('IT29', 'Loyalty points / coupon problem', 'Saffron Rewards points not credited or not redeemable, coupon code not working.', 'Digital', 'low', '', 1, 'Points not credited for last 3 bills | Coupon code shows invalid', 'loyalty', 'Digital'),
  ('IT30', 'Billing error at counter (double scan, wrong weight/qty)', 'Honest billing mistakes at the counter: item scanned twice, wrong weight or quantity, wrong variant billed.', 'Store Ops', 'low', '', 1, 'Milk scanned twice | Billed 2 kg onions, I took 1 kg', 'billing_payment', 'Store Operations'),
  ('NI01', 'Praise / compliment', 'Positive feedback; nothing to fix.', 'None (not actionable)', 'low', '', 0, 'Great store, staff very helpful | Fresh veggies today', 'other', 'Store Operations'),
  ('NI02', 'General comment / suggestion / question', 'Neutral comments, questions, routine notes, second-hand chatter; not an operational problem.', 'None (not actionable)', 'low', '', 0, 'When will you open in Wakad? | Handover done, all ok', 'other', 'Store Operations'),
  ('NI03', 'Spam / irrelevant', 'Spam, adverts, gibberish, content unrelated to the store.', 'None (not actionable)', 'low', '', 0, 'Earn 5000 daily from home click link | asdf', 'other', 'Store Operations')
on conflict (issue_type_id) do update set
  issue_type = excluded.issue_type,
  description = excluded.description,
  owner_function = excluded.owner_function,
  policy_severity_floor = excluded.policy_severity_floor,
  policy_reason = excluded.policy_reason,
  is_actionable_category = excluded.is_actionable_category,
  examples = excluded.examples,
  legacy_category = excluded.legacy_category,
  legacy_department = excluded.legacy_department;

-- ---------- 2. Store Metadata, Feedback, & Incident Extensions ----------
alter table public.stores
  add column if not exists state text,
  add column if not exists format text,
  add column if not exists size_sqft int check (size_sqft is null or size_sqft > 0),
  add column if not exists avg_weekly_footfall int check (avg_weekly_footfall is null or avg_weekly_footfall > 0),
  add column if not exists opened_date date,
  add column if not exists locality text,
  add column if not exists qr_token text,
  add column if not exists is_synthetic boolean not null default false;

create unique index if not exists stores_qr_token_uidx on public.stores(qr_token) where qr_token is not null;
create index if not exists stores_locality_idx on public.stores(lower(locality)) where locality is not null;
create index if not exists stores_synthetic_idx on public.stores(is_synthetic, region);

-- Backfill stable non-secret QR token for stores that lack one
update public.stores
set qr_token = 'QR-' || upper(regexp_replace(store_code, '[^A-Za-z0-9_-]', '', 'g'))
where qr_token is null;

alter table public.feedback
  alter column store_id drop not null,
  add column if not exists inferred_store_id uuid references public.stores(id) on delete set null,
  add column if not exists issue_type_id text references public.issue_taxonomy(issue_type_id),
  add column if not exists actionable_flag smallint check (actionable_flag is null or actionable_flag in (0, 1)),
  add column if not exists model_version text,
  add column if not exists prediction_evidence jsonb,
  add column if not exists data_source text not null default 'operational'
    check (data_source in ('operational','r5_synthetic','csv','portal','qr')),
  add column if not exists source_channel text,
  add column if not exists is_synthetic boolean not null default false;

create index if not exists feedback_issue_type_time_idx on public.feedback(issue_type_id, "timestamp" desc) where issue_type_id is not null;
create index if not exists feedback_inferred_store_time_idx on public.feedback(inferred_store_id, "timestamp" desc) where inferred_store_id is not null;
create index if not exists feedback_data_source_idx on public.feedback(data_source, is_synthetic);

-- Update feedback RLS to safely handle unassigned digital/delivery records (store_id is null)
-- without exposing them to store_ops or customer/viewer accounts.
drop policy if exists feedback_read on public.feedback;
create policy feedback_read on public.feedback for select to authenticated using (
  case
    when store_id is not null then public.can_see_store(store_id)
    when inferred_store_id is not null then public.can_see_store(inferred_store_id)
    else public.app_role() in ('admin','manager','analyst')
  end
);

drop policy if exists feedback_write on public.feedback;
create policy feedback_write on public.feedback for update to authenticated
  using (
    public.can_write()
    and (
      case
        when store_id is not null then public.can_see_store(store_id)
        when inferred_store_id is not null then public.can_see_store(inferred_store_id)
        else public.app_role() in ('admin','manager','analyst')
      end
    )
  )
  with check (
    public.can_write()
    and (
      case
        when store_id is not null then public.can_see_store(store_id)
        when inferred_store_id is not null then public.can_see_store(inferred_store_id)
        else public.app_role() in ('admin','manager','analyst')
      end
    )
  );

drop policy if exists classification_corrections_read on public.classification_corrections;
create policy classification_corrections_read on public.classification_corrections for select to authenticated
  using (exists (
    select 1 from public.feedback f
    where f.id = feedback_id
      and (
        case
          when f.store_id is not null then public.can_see_store(f.store_id)
          when f.inferred_store_id is not null then public.can_see_store(f.inferred_store_id)
          else public.app_role() in ('admin','manager','analyst')
        end
      )
  ));

alter table public.incidents
  add column if not exists issue_type_id text references public.issue_taxonomy(issue_type_id),
  add column if not exists owner_function text,
  add column if not exists escalation_rule text,
  add column if not exists is_synthetic boolean not null default false;

create index if not exists incidents_issue_type_idx on public.incidents(issue_type_id) where issue_type_id is not null;

-- ---------- 3. Dedicated Immutable R5 Challenge Tables ----------
create table if not exists public.r5_week_calendar (
  week_index smallint primary key check (week_index >= 1),
  week_start date not null unique,
  week_end date not null check (week_end >= week_start),
  labelled_period text not null check (labelled_period in ('train','test'))
);

create table if not exists public.r5_raw_feedback (
  feedback_id text primary key,
  channel text not null check (channel in ('online_review','in_app','staff_shift_note','call_centre_ticket','qr_feedback')),
  created_at_local text not null,
  created_at timestamptz not null,
  raw_store_id text not null default '',
  inferred_store_id uuid references public.stores(id) on delete set null,
  rating smallint check (rating is null or rating between 1 and 5),
  raw_text text not null,
  week_index smallint references public.r5_week_calendar(week_index),
  as_of_week_start date,
  is_synthetic boolean not null default true,
  imported_at timestamptz not null default now()
);
create index if not exists r5_raw_week_store_idx on public.r5_raw_feedback(as_of_week_start, raw_store_id);
create index if not exists r5_raw_inferred_store_idx on public.r5_raw_feedback(inferred_store_id, created_at desc);

create table if not exists public.r5_training_labels (
  feedback_id text primary key references public.r5_raw_feedback(feedback_id) on delete cascade,
  issue_type_id text not null references public.issue_taxonomy(issue_type_id),
  severity severity_level not null,
  actionable smallint not null check (actionable in (0, 1)),
  week_index smallint not null check (week_index between 1 and 13),
  created_at timestamptz not null default now()
);
create index if not exists r5_train_issue_idx on public.r5_training_labels(issue_type_id);

create table if not exists public.r5_emerging_flags (
  id uuid primary key default gen_random_uuid(),
  as_of_week_start date not null,
  store_id uuid not null references public.stores(id) on delete restrict,
  store_code text not null,
  issue_type_id text not null references public.issue_taxonomy(issue_type_id),
  confidence numeric(4,3) not null check (confidence between 0 and 1),
  z_score numeric(8,3),
  footfall_rate numeric(10,4),
  evidence_feedback_ids text[] not null check (array_length(evidence_feedback_ids, 1) >= 2),
  model_version text not null,
  is_synthetic boolean not null default true,
  created_at timestamptz not null default now(),
  unique (as_of_week_start, store_code, issue_type_id)
);
create index if not exists r5_flags_week_idx on public.r5_emerging_flags(as_of_week_start desc, store_id);

create table if not exists public.r5_eval_runs (
  id uuid primary key default gen_random_uuid(),
  model_version text not null,
  dataset_split text not null default 'train_cv',
  classification_score numeric(6,5) not null,
  issue_macro_f1 numeric(6,5) not null,
  severity_weighted_f1 numeric(6,5) not null,
  actionable_f1 numeric(6,5) not null,
  lead_score numeric(6,5),
  primary_score numeric(6,5),
  precision_statement jsonb not null default '{}'::jsonb,
  details jsonb not null default '{}'::jsonb,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists r5_eval_created_idx on public.r5_eval_runs(created_at desc);

alter table public.issue_taxonomy enable row level security;
alter table public.r5_week_calendar enable row level security;
alter table public.r5_raw_feedback enable row level security;
alter table public.r5_training_labels enable row level security;
alter table public.r5_emerging_flags enable row level security;
alter table public.r5_eval_runs enable row level security;

drop policy if exists issue_taxonomy_read on public.issue_taxonomy;
create policy issue_taxonomy_read on public.issue_taxonomy for select to authenticated
  using (public.app_role() in ('admin','manager','analyst','store_ops'));

drop policy if exists r5_week_calendar_read on public.r5_week_calendar;
create policy r5_week_calendar_read on public.r5_week_calendar for select to authenticated
  using (public.app_role() in ('admin','manager','analyst','store_ops'));

drop policy if exists r5_raw_feedback_read on public.r5_raw_feedback;
create policy r5_raw_feedback_read on public.r5_raw_feedback for select to authenticated using (
  public.app_role() in ('admin','manager','analyst','store_ops')
  and (
    case
      when raw_store_id <> '' then exists (
        select 1 from public.stores s where s.store_code = raw_store_id and public.can_see_store(s.id)
      )
      when inferred_store_id is not null then public.can_see_store(inferred_store_id)
      else public.app_role() in ('admin','manager','analyst')
    end
  )
);

-- Training-only labels restricted strictly to admin & analyst (never viewer/store_ops/anon).
drop policy if exists r5_training_labels_read on public.r5_training_labels;
create policy r5_training_labels_read on public.r5_training_labels for select to authenticated
  using (public.app_role() in ('admin','analyst'));

drop policy if exists r5_emerging_flags_read on public.r5_emerging_flags;
create policy r5_emerging_flags_read on public.r5_emerging_flags for select to authenticated
  using (
    public.app_role() in ('admin','manager','analyst','store_ops')
    and public.can_see_store(store_id)
  );

drop policy if exists r5_eval_runs_read on public.r5_eval_runs;
create policy r5_eval_runs_read on public.r5_eval_runs for select to authenticated
  using (public.app_role() in ('admin','analyst','manager'));

-- ---------- 4. Customer Phone OTP, QR Store Channels & Resolution SMS Outbox ----------
alter table public.users alter column email drop not null;
alter table public.users
  add column if not exists phone_e164 text,
  add column if not exists phone_verified boolean not null default false;
create unique index if not exists users_phone_e164_uidx on public.users(phone_e164) where phone_e164 is not null;

-- Update handle_new_user to support both email-only and phone-only Auth users cleanly without failing NOT NULL email constraints.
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
    'pending',
    'staff',
    v_confirmed,
    case when v_confirmed then now() else null end,
    v_provider,
    v_city
  )
  on conflict (id) do nothing;

  return new;
end $$;

alter table public.customers
  alter column email drop not null,
  add column if not exists phone_e164 text,
  add column if not exists phone_verified boolean not null default false,
  add column if not exists sms_opt_in boolean not null default true;
create unique index if not exists customers_phone_e164_uidx on public.customers(phone_e164) where phone_e164 is not null;

alter table public.customer_submissions
  add column if not exists source_channel text not null default 'portal'
    check (source_channel in ('portal','qr_feedback')),
  add column if not exists phone_e164 text;

drop policy if exists cust_sub_insert on public.customer_submissions;
create policy cust_sub_insert on public.customer_submissions for insert to authenticated
  with check (
    customer_id = auth.uid()
    and feedback_id is null
    and processing_status = 'pending'
    and retry_count = 0
    and exists (
      select 1 from public.users u
      where u.id = auth.uid()
        and u.account_type = 'customer'
        and u.account_status = 'approved'
        and u.is_active = true
        and (
          u.email_verified = true
          or exists (
            select 1 from public.customers c
            where c.user_id = auth.uid()
              and c.phone_verified = true
          )
        )
    )
  );

create table if not exists public.sms_outbox (
  id uuid primary key default gen_random_uuid(),
  idempotency_key text not null unique,
  incident_id uuid references public.incidents(id) on delete set null,
  submission_id uuid references public.customer_submissions(id) on delete set null,
  customer_user_id uuid references public.customers(user_id) on delete set null,
  recipient_phone text not null,
  template text not null check (template in ('issue_resolved','status_update')),
  body text not null check (length(btrim(body)) between 10 and 600),
  followup_url text,
  consent_verified boolean not null default false,
  status text not null default 'pending' check (status in ('pending','processing','sent','failed','skipped_unconfigured')),
  attempts int not null default 0 check (attempts >= 0),
  max_attempts int not null default 5 check (max_attempts >= 1),
  next_retry_at timestamptz not null default now(),
  provider_message_id text,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sms_outbox_pending_idx on public.sms_outbox(status, next_retry_at) where status in ('pending','failed');
create index if not exists sms_outbox_phone_rate_idx on public.sms_outbox(recipient_phone, created_at desc);
drop trigger if exists sms_outbox_updated on public.sms_outbox;
create trigger sms_outbox_updated before update on public.sms_outbox for each row execute function public.set_updated_at();

alter table public.sms_outbox enable row level security;
drop policy if exists sms_outbox_read on public.sms_outbox;
create policy sms_outbox_read on public.sms_outbox for select to authenticated
  using (public.app_role() = 'admin');

-- ---------- 5. Repeatable Batch Upsert RPCs (service_role only) ----------
create or replace function public.r5_upsert_stores(p_rows jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare v_cnt int := 0;
begin
  with src as (
    select * from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as x(
      store_code text, store_name text, city text, state text, region text,
      format text, size_sqft int, avg_weekly_footfall int, opened_date date, locality text, is_synthetic boolean
    )
  ), up as (
    insert into public.stores (
      store_code, store_name, city, state, region, format, size_sqft, avg_weekly_footfall, opened_date, locality, qr_token, is_demo, is_synthetic
    )
    select
      s.store_code, s.store_name, s.city, s.state, s.region, s.format, s.size_sqft, s.avg_weekly_footfall, s.opened_date, s.locality,
      'QR-' || upper(regexp_replace(s.store_code, '[^A-Za-z0-9_-]', '', 'g')),
      false,
      coalesce(s.is_synthetic, true)
    from src s
    on conflict (store_code) do update set
      store_name = excluded.store_name,
      city = excluded.city,
      state = coalesce(excluded.state, stores.state),
      region = excluded.region,
      format = coalesce(excluded.format, stores.format),
      size_sqft = coalesce(excluded.size_sqft, stores.size_sqft),
      avg_weekly_footfall = coalesce(excluded.avg_weekly_footfall, stores.avg_weekly_footfall),
      opened_date = coalesce(excluded.opened_date, stores.opened_date),
      locality = coalesce(excluded.locality, stores.locality),
      is_synthetic = stores.is_synthetic or excluded.is_synthetic
    returning 1
  ) select count(*) into v_cnt from up;
  return v_cnt;
end $$;

create or replace function public.r5_upsert_weeks(p_rows jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare v_cnt int := 0;
begin
  with src as (
    select * from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as x(
      week_index smallint, week_start date, week_end date, labelled_period text
    )
  ), up as (
    insert into public.r5_week_calendar (week_index, week_start, week_end, labelled_period)
    select week_index, week_start, week_end, labelled_period from src
    on conflict (week_index) do update set
      week_start = excluded.week_start,
      week_end = excluded.week_end,
      labelled_period = excluded.labelled_period
    returning 1
  ) select count(*) into v_cnt from up;
  return v_cnt;
end $$;

create or replace function public.r5_upsert_raw_feedback(p_rows jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare v_cnt int := 0;
begin
  with src as (
    select * from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as x(
      feedback_id text, channel text, created_at_local text, created_at timestamptz,
      raw_store_id text, inferred_store_code text, rating smallint, raw_text text,
      week_index smallint, as_of_week_start date, is_synthetic boolean
    )
  ), up as (
    insert into public.r5_raw_feedback (
      feedback_id, channel, created_at_local, created_at, raw_store_id, inferred_store_id,
      rating, raw_text, week_index, as_of_week_start, is_synthetic
    )
    select
      s.feedback_id, s.channel, s.created_at_local, s.created_at, coalesce(s.raw_store_id, ''),
      st.id, s.rating, s.raw_text, s.week_index, s.as_of_week_start, coalesce(s.is_synthetic, true)
    from src s
    left join public.stores st on st.store_code = nullif(coalesce(nullif(s.raw_store_id, ''), s.inferred_store_code), '')
    on conflict (feedback_id) do update set
      inferred_store_id = coalesce(r5_raw_feedback.inferred_store_id, excluded.inferred_store_id),
      week_index = coalesce(r5_raw_feedback.week_index, excluded.week_index),
      as_of_week_start = coalesce(r5_raw_feedback.as_of_week_start, excluded.as_of_week_start)
    returning 1
  ) select count(*) into v_cnt from up;
  return v_cnt;
end $$;

create or replace function public.r5_upsert_training_labels(p_rows jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare v_cnt int := 0;
begin
  with src as (
    select * from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as x(
      feedback_id text, issue_type_id text, severity severity_level, actionable smallint, week_index smallint
    )
  ), up as (
    insert into public.r5_training_labels (feedback_id, issue_type_id, severity, actionable, week_index)
    select feedback_id, issue_type_id, severity, actionable, week_index from src
    on conflict (feedback_id) do update set
      issue_type_id = excluded.issue_type_id,
      severity = excluded.severity,
      actionable = excluded.actionable,
      week_index = excluded.week_index
    returning 1
  ) select count(*) into v_cnt from up;
  return v_cnt;
end $$;

create or replace function public.r5_upsert_flags(p_rows jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare v_cnt int := 0;
begin
  with src as (
    select * from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as x(
      as_of_week_start date, store_code text, issue_type_id text, confidence numeric,
      z_score numeric, footfall_rate numeric, evidence_feedback_ids text[], model_version text, is_synthetic boolean
    )
  ), up as (
    insert into public.r5_emerging_flags (
      as_of_week_start, store_id, store_code, issue_type_id, confidence, z_score, footfall_rate, evidence_feedback_ids, model_version, is_synthetic
    )
    select
      s.as_of_week_start, st.id, s.store_code, s.issue_type_id, s.confidence, s.z_score, s.footfall_rate,
      s.evidence_feedback_ids, s.model_version, coalesce(s.is_synthetic, true)
    from src s
    join public.stores st on st.store_code = s.store_code
    on conflict (as_of_week_start, store_code, issue_type_id) do update set
      confidence = excluded.confidence,
      z_score = excluded.z_score,
      footfall_rate = excluded.footfall_rate,
      evidence_feedback_ids = excluded.evidence_feedback_ids,
      model_version = excluded.model_version
    returning 1
  ) select count(*) into v_cnt from up;
  return v_cnt;
end $$;

-- Preserve explicit minimal table ACLs and lock R5 write RPCs strictly to service_role.
revoke all on public.issue_taxonomy, public.r5_week_calendar, public.r5_raw_feedback, public.r5_training_labels, public.r5_emerging_flags, public.r5_eval_runs, public.sms_outbox from public, anon, authenticated;
grant select on public.issue_taxonomy, public.r5_week_calendar, public.r5_raw_feedback, public.r5_training_labels, public.r5_emerging_flags, public.r5_eval_runs, public.sms_outbox to authenticated;
grant all on public.issue_taxonomy, public.r5_week_calendar, public.r5_raw_feedback, public.r5_training_labels, public.r5_emerging_flags, public.r5_eval_runs, public.sms_outbox to service_role;

revoke all on function public.r5_upsert_stores(jsonb) from public, anon, authenticated;
grant execute on function public.r5_upsert_stores(jsonb) to service_role;
revoke all on function public.r5_upsert_weeks(jsonb) from public, anon, authenticated;
grant execute on function public.r5_upsert_weeks(jsonb) to service_role;
revoke all on function public.r5_upsert_raw_feedback(jsonb) from public, anon, authenticated;
grant execute on function public.r5_upsert_raw_feedback(jsonb) to service_role;
revoke all on function public.r5_upsert_training_labels(jsonb) from public, anon, authenticated;
grant execute on function public.r5_upsert_training_labels(jsonb) to service_role;
revoke all on function public.r5_upsert_flags(jsonb) from public, anon, authenticated;
grant execute on function public.r5_upsert_flags(jsonb) to service_role;

-- Extend ingest_batch additively to persist automatic R5 ML fields (issue_type_id, actionable_flag, model_version, owner_function, is_synthetic)
create or replace function public.ingest_batch(p_job jsonb, p_feedback jsonb, p_incidents jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_demo boolean := coalesce((p_job->>'is_demo')::boolean, false);
  v_total int := jsonb_array_length(coalesce(p_feedback, '[]'::jsonb));
  v_job uuid; v_saved int := 0; v_new_inc int := 0; v_new_sig int := 0;
  r jsonb; v_store uuid; v_inc uuid; v_inserted boolean; v_old_sys priority_level; v_old_ovr boolean; v_new_p priority_level; v_n int;
begin
  insert into ingestion_jobs(file_name, source, status, records_processed, records_rejected, errors, is_demo)
  values (coalesce(p_job->>'file_name','batch'), coalesce(p_job->>'source','api'), 'processing',
          coalesce((p_job->>'records_processed')::int, v_total), coalesce((p_job->>'records_rejected')::int, 0),
          coalesce(p_job->'errors','[]'::jsonb), v_demo)
  returning id into v_job;

  with src as (
    select * from jsonb_to_recordset(p_feedback) as x(
      external_id text, store_code text, channel text, original_text text,
      normalized_text text, language text, rating int, ts timestamptz, category text, severity text, actionable text,
      department text, confidence numeric, content_hash text,
      issue_type_id text, actionable_flag smallint, model_version text, prediction_evidence jsonb,
      data_source text, is_synthetic boolean
    )
  ), ins as (
    insert into feedback(external_id, store_id, channel, original_text, normalized_text, language, rating, "timestamp",
      category, severity, actionable, department, confidence, content_hash, processing_status, ingestion_job_id, is_demo,
      issue_type_id, actionable_flag, model_version, prediction_evidence, data_source, is_synthetic)
    select s.external_id, st.id, s.channel::channel_type, s.original_text, s.normalized_text, s.language, s.rating, s.ts,
      s.category::feedback_category, s.severity::severity_level, s.actionable::actionability, s.department::department_type,
      s.confidence, s.content_hash, 'processed', v_job, v_demo,
      s.issue_type_id, s.actionable_flag, s.model_version, s.prediction_evidence,
      coalesce(s.data_source, 'operational'), coalesce(s.is_synthetic, v_demo)
    from src s join stores st on st.store_code = s.store_code
    on conflict do nothing returning 1
  ) select count(*) into v_saved from ins;

  update feedback f set duplicate_of = o.id
  from jsonb_to_recordset(p_feedback) as x(content_hash text, duplicate_hash text)
  join feedback o on o.content_hash = x.duplicate_hash
  where f.content_hash = x.content_hash and x.duplicate_hash is not null and f.duplicate_of is null;

  for r in select * from jsonb_array_elements(coalesce(p_incidents, '[]'::jsonb)) loop
    select id into v_store from stores where store_code = r->>'store_code';
    continue when v_store is null;
    select system_priority, priority_overridden into v_old_sys, v_old_ovr from incidents where dedupe_key = r->>'dedupe_key';
    v_new_p := coalesce(r->>'priority','P3')::priority_level;
    insert into incidents(title, category, severity, confidence, store_id, region, department, status, first_detected_at,
      last_observed_at, baseline_count, observed_count, anomaly_score, corroboration_score, summary, dedupe_key, is_signal,
      signal_detected_at, conventional_threshold_at, detection_lead_hours, baseline_source, priority_score, priority_factors,
      resolved_at, is_demo, priority, system_priority, priority_reason, priority_rule, priority_decision,
      issue_type_id, owner_function, is_synthetic)
    values (r->>'title', (r->>'category')::feedback_category, (r->>'severity')::severity_level, (r->>'confidence')::numeric,
      v_store, r->>'region', (r->>'department')::department_type, coalesce(r->>'status','new')::incident_status,
      (r->>'first_detected_at')::timestamptz, (r->>'last_observed_at')::timestamptz, (r->>'baseline_count')::numeric,
      (r->>'observed_count')::int, (r->>'anomaly_score')::numeric, (r->>'corroboration_score')::numeric, r->>'summary',
      r->>'dedupe_key', coalesce((r->>'is_signal')::boolean, false), (r->>'signal_detected_at')::timestamptz,
      (r->>'conventional_threshold_at')::timestamptz, (r->>'detection_lead_hours')::numeric, r->>'baseline_source',
      (r->>'priority_score')::smallint, coalesce(r->'priority_factors','[]'::jsonb), (r->>'resolved_at')::timestamptz, v_demo,
      v_new_p, v_new_p, r->>'priority_reason', r->>'priority_rule', coalesce(r->'priority_decision','[]'::jsonb),
      r->>'issue_type_id', r->>'owner_function', coalesce((r->>'is_synthetic')::boolean, v_demo))
    on conflict (dedupe_key) do update set
      last_observed_at = greatest(incidents.last_observed_at, excluded.last_observed_at),
      observed_count = excluded.observed_count, anomaly_score = excluded.anomaly_score,
      corroboration_score = excluded.corroboration_score, priority_score = excluded.priority_score,
      priority_factors = excluded.priority_factors, summary = excluded.summary,
      is_signal = incidents.is_signal or excluded.is_signal,
      signal_detected_at = coalesce(incidents.signal_detected_at, excluded.signal_detected_at),
      conventional_threshold_at = coalesce(incidents.conventional_threshold_at, excluded.conventional_threshold_at),
      detection_lead_hours = coalesce(incidents.detection_lead_hours, excluded.detection_lead_hours),
      issue_type_id = coalesce(incidents.issue_type_id, excluded.issue_type_id),
      owner_function = coalesce(incidents.owner_function, excluded.owner_function)
    returning id, (xmax = 0) into v_inc, v_inserted;

    if not v_inserted and v_old_sys is not null and v_new_p < v_old_sys then
      update incidents set system_priority = v_new_p, priority_reason = r->>'priority_reason', priority_rule = r->>'priority_rule',
        priority_decision = coalesce(r->'priority_decision','[]'::jsonb), severity = greatest(severity, (r->>'severity')::severity_level),
        priority = case when v_old_ovr then priority else v_new_p end where id = v_inc and status not in ('resolved','dismissed');
      if found and not v_old_ovr then
        insert into incident_events(incident_id, event_type, description, metadata)
        values (v_inc, 'priority_changed', 'System priority escalated from ' || v_old_sys || ' to ' || v_new_p, jsonb_build_object('from', v_old_sys, 'to', v_new_p, 'reason', r->>'priority_reason', 'by', 'system'));
        select count(*) into v_n from incident_events where incident_id = v_inc and event_type = 'priority_changed';
        perform public.notify_recipients(v_inc, case when v_new_p = 'P1' then 'critical_incident' else 'priority_escalated' end, r->>'title',
          r->>'priority_reason', 'incident:' || v_inc::text || ':sysprio:' || v_n, v_new_p = 'P1', '{}', case when v_new_p = 'P1' then 'Assign an owner and begin the response now.' else null end);
      end if;
    end if;

    insert into incident_feedback(incident_id, feedback_id, relation)
    select v_inc, f.id, (m->>'relation')::feedback_relation
    from jsonb_array_elements(r->'feedback') m join feedback f on f.content_hash = m->>'hash'
    on conflict do nothing;

    if v_inserted then
      v_new_inc := v_new_inc + 1;
      insert into incident_events(incident_id, event_type, description, metadata, created_at)
      values (v_inc, 'feedback_received', 'First report received', jsonb_build_object('count_at_creation', r->'observed_count'), (r->>'first_detected_at')::timestamptz),
             (v_inc, 'incident_created', 'Incident created by grouping engine', '{}'::jsonb, (r->>'incident_created_at')::timestamptz);
      if coalesce((r->>'is_signal')::boolean, false) then
        v_new_sig := v_new_sig + 1;
        insert into incident_events(incident_id, event_type, description, metadata, created_at)
        values (v_inc, 'signal_detected', 'Store baseline exceeded', jsonb_build_object('anomaly_score', r->'anomaly_score', 'baseline', r->'baseline_count', 'baseline_source', r->'baseline_source'), (r->>'signal_detected_at')::timestamptz),
               (v_inc, 'alert_generated', 'Emerging-signal alert generated', '{}'::jsonb, (r->>'signal_detected_at')::timestamptz);
      end if;
      if r->>'status' = 'resolved' then
        insert into incident_events(incident_id, event_type, description, created_at)
        values (v_inc, 'resolved', 'Marked resolved', (r->>'resolved_at')::timestamptz);
      end if;
      if v_new_p = 'P1' and r->>'status' is distinct from 'resolved' then
        perform public.notify_recipients(v_inc, 'critical_incident', r->>'title', r->>'priority_reason', 'incident:' || v_inc::text || ':created', true, '{}', 'Assign an owner and begin the response now.');
      elsif coalesce((r->>'is_signal')::boolean, false) then
        insert into notifications(type, title, body, incident_id, dedupe_key)
        values ('signal_detected', r->>'title', r->>'summary', v_inc, 'incident:' || v_inc::text || ':created')
        on conflict (dedupe_key) do nothing;
      end if;
    end if;
  end loop;

  update ingestion_jobs set status = 'completed', records_saved = v_saved,
    duplicates = coalesce((p_job->>'duplicates')::int, 0) + (v_total - v_saved),
    new_incidents = v_new_inc, new_signals = v_new_sig, completed_at = now()
  where id = v_job;
  return jsonb_build_object('job_id', v_job, 'saved', v_saved, 'already_present', v_total - v_saved, 'new_incidents', v_new_inc, 'new_signals', v_new_sig);
end $$;

revoke all on function public.ingest_batch(jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.ingest_batch(jsonb, jsonb, jsonb) to service_role;
