-- Stage 5A: Scout. Additive. Conversations reuse scout_messages (session_id = conversation id; own-row RLS already exists).
-- Assistant messages store the structured answer in `sources` as evidence REFERENCES (ids), never copied feedback text.
create table public.scout_feedback (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.scout_messages(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  rating text not null check (rating in ('useful','not_useful')),
  comment text check (comment is null or length(comment) <= 1000),
  created_at timestamptz not null default now(),
  unique (message_id, user_id)
);
alter table public.scout_feedback enable row level security;
create policy scout_feedback_own on public.scout_feedback for all to authenticated
  using (user_id = auth.uid() and exists (select 1 from public.scout_messages m where m.id = message_id and m.user_id = auth.uid()))
  with check (user_id = auth.uid() and exists (select 1 from public.scout_messages m where m.id = message_id and m.user_id = auth.uid()));
grant select, insert, update, delete on public.scout_feedback to authenticated;
create index scout_messages_rate_idx on public.scout_messages(user_id, role, created_at desc);
alter table public.scout_messages add constraint scout_messages_size check (length(content) <= 20000 and pg_column_size(sources) <= 262144);
