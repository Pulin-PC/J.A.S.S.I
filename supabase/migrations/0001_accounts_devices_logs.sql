-- J.A.S.S.I on your own computer: what Supabase keeps. Each person's computer runs J.A.S.S.I itself;
-- Supabase holds only the account list, each person's devices and their event log.
-- Every table is locked to its owner (row level security): nobody can read or change another person's rows.

-- ---------------------------------------------------------------- people
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  name text not null default '' check (char_length(name) <= 120),
  picture text not null default '' check (char_length(picture) <= 2000),
  role text not null default 'member' check (role in ('owner', 'member')),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
create policy "read my profile" on public.profiles for select to authenticated using ((select auth.uid()) = id);
create policy "edit my profile" on public.profiles for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);
-- A person may change only their name and picture. Never their role or email.
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (name, picture) on public.profiles to authenticated;

-- A profile row appears when someone signs in for the first time.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, name, picture)
  values (new.id, coalesce(new.email, ''),
          left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''), 120),
          left(coalesce(new.raw_user_meta_data ->> 'avatar_url', new.raw_user_meta_data ->> 'picture', ''), 2000))
  on conflict (id) do nothing;
  return new;
end $$;
revoke all on function public.handle_new_user() from public, anon, authenticated;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- devices (the computer that runs J.A.S.S.I, and the phones paired to it)
create table public.devices (
  id text not null check (id ~ '^dev_[A-Za-z0-9_-]{4,40}$'),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  primary key (user_id, id),   -- per person: nobody can take or block another person's device id
  kind text not null check (kind in ('computer', 'phone')),
  platform text not null check (platform in ('macos', 'windows', 'android')),
  name text not null default '' check (char_length(name) <= 60),
  last_seen timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.devices enable row level security;
create policy "my devices: read" on public.devices for select to authenticated using ((select auth.uid()) = user_id);
create policy "my devices: add" on public.devices for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "my devices: change" on public.devices for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "my devices: remove" on public.devices for delete to authenticated using ((select auth.uid()) = user_id);
revoke all on public.devices from anon, authenticated;
grant select, insert, delete on public.devices to authenticated;
grant update (name, last_seen) on public.devices to authenticated;

-- ---------------------------------------------------------------- event log (text only; the same events server/eventlog.js keeps)
create table public.logs (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  device_id text,
  ts timestamptz not null default now(),
  kind text not null check (kind in ('session', 'heard', 'said', 'speech_end', 'ask', 'step', 'tool', 'run', 'approve', 'action', 'error')),
  turn text not null default '' check (turn ~ '^[A-Za-z0-9_-]{0,40}$'),
  data jsonb not null default '{}'::jsonb check (pg_column_size(data) <= 65536),
  foreign key (user_id, device_id) references public.devices (user_id, id) on delete set null (device_id)
);
create index logs_user_ts on public.logs (user_id, ts desc);
create index logs_device on public.logs (user_id, device_id);
alter table public.logs enable row level security;
create policy "my log: read" on public.logs for select to authenticated using ((select auth.uid()) = user_id);
create policy "my log: add" on public.logs for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "my log: clear" on public.logs for delete to authenticated using ((select auth.uid()) = user_id);
revoke all on public.logs from anon, authenticated;
grant select, insert, delete on public.logs to authenticated;
