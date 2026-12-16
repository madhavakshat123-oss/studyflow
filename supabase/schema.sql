-- StudyFlow database for Supabase.
-- Run once: Supabase dashboard -> SQL Editor -> New query -> paste this file -> Run.
-- Safe to run again (it uses IF NOT EXISTS / OR REPLACE).
--
-- Design
-- * One record store for every kind of app record (tracks, topics, items, logs, ...).
--   The app keeps the same records in IndexedDB and syncs them here.
-- * Conflicts: last write wins per record, decided by the client timestamp
--   `updated_at`. Progress is derived from append-only logs, so logging on two
--   devices never conflicts.
-- * Every overwritten or deleted version is copied to sf_record_history (backup).
-- * Row Level Security: every row is visible and writable only by its owner.
-- * The app only ever uses the publishable/anon key. Never put the
--   service-role key in the app.

create sequence if not exists public.sf_rev_seq;

create table if not exists public.sf_records (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('tracks','topics','items','logs','commitments','pins','settings','planHistory')),
  id text not null,
  data jsonb not null,
  updated_at bigint not null,          -- client time in ms; newest wins
  deleted boolean not null default false,
  rev bigint not null default nextval('public.sf_rev_seq'),  -- server change counter for pulls
  server_updated_at timestamptz not null default now(),
  primary key (user_id, kind, id)
);
create index if not exists sf_records_user_rev on public.sf_records (user_id, rev);

alter table public.sf_records enable row level security;
drop policy if exists "sf_records owner" on public.sf_records;
create policy "sf_records owner" on public.sf_records
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Backup of every previous version (kept 180 days by sf_prune_history()).
create table if not exists public.sf_record_history (
  history_id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null,
  id text not null,
  data jsonb not null,
  updated_at bigint not null,
  deleted boolean not null,
  archived_at timestamptz not null default now()
);
create index if not exists sf_record_history_user on public.sf_record_history (user_id, kind, id, archived_at desc);
alter table public.sf_record_history enable row level security;
drop policy if exists "sf_record_history owner read" on public.sf_record_history;
create policy "sf_record_history owner read" on public.sf_record_history
  for select to authenticated using (user_id = auth.uid());

create or replace function public.sf_archive_version() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.sf_record_history (user_id, kind, id, data, updated_at, deleted)
  values (old.user_id, old.kind, old.id, old.data, old.updated_at, old.deleted);
  return new;
end $$;

drop trigger if exists sf_records_archive on public.sf_records;
create trigger sf_records_archive
  before update on public.sf_records
  for each row execute function public.sf_archive_version();

-- Push a batch of records; each is stored only if newer than the server copy.
create or replace function public.sf_push(records jsonb) returns integer
language plpgsql security invoker set search_path = public as $$
declare n integer;
begin
  if auth.uid() is null then
    raise exception 'not signed in';
  end if;
  insert into public.sf_records as r (user_id, kind, id, data, updated_at, deleted)
  select auth.uid(), x->>'kind', x->>'id', x->'data', (x->>'updated_at')::bigint, coalesce((x->>'deleted')::boolean, false)
  from jsonb_array_elements(records) as x
  on conflict (user_id, kind, id) do update
    set data = excluded.data,
        updated_at = excluded.updated_at,
        deleted = excluded.deleted,
        rev = nextval('public.sf_rev_seq'),
        server_updated_at = now()
    where r.updated_at < excluded.updated_at;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.sf_prune_history(keep_days integer default 180) returns integer
language sql security invoker set search_path = public as $$
  with d as (
    delete from public.sf_record_history
    where user_id = auth.uid() and archived_at < now() - make_interval(days => keep_days)
    returning 1
  ) select count(*)::integer from d;
$$;
-- Pruning needs a delete policy for the owner.
drop policy if exists "sf_record_history owner delete" on public.sf_record_history;
create policy "sf_record_history owner delete" on public.sf_record_history
  for delete to authenticated using (user_id = auth.uid());

-- Read-only feed for the iPhone widget (Scriptable). The widget holds a random
-- 48-character token instead of your password; regenerate it in the app to revoke.
create table if not exists public.sf_widget (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  token text unique not null,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.sf_widget enable row level security;
drop policy if exists "sf_widget owner" on public.sf_widget;
create policy "sf_widget owner" on public.sf_widget
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create or replace function public.sf_widget_feed(widget_token text) returns jsonb
language sql security definer stable set search_path = public as $$
  select w.payload || jsonb_build_object('updated_at', w.updated_at)
  from public.sf_widget w
  where length(widget_token) >= 32 and w.token = widget_token;
$$;

-- Permissions: signed-in users sync; the anon role may only read a widget feed by token.
grant usage, select on sequence public.sf_rev_seq to authenticated;
revoke all on function public.sf_push(jsonb) from public, anon;
grant execute on function public.sf_push(jsonb) to authenticated;
revoke all on function public.sf_prune_history(integer) from public, anon;
grant execute on function public.sf_prune_history(integer) to authenticated;
revoke all on function public.sf_archive_version() from public, anon, authenticated;
revoke all on function public.sf_widget_feed(text) from public;
grant execute on function public.sf_widget_feed(text) to anon, authenticated;
