-- The relay: how a phone reaches its owner's computer when J.A.S.S.I runs on that computer.
-- The phone's request is one row; the computer (signed in as the same person) sees it arrive, does the work on
-- the computer and writes the answer back into the row. Nothing of J.A.S.S.I's own code runs in Supabase.
-- Rows are locked to their owner and are deleted as soon as they are answered (or after ten minutes).
create table public.relay_calls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  request jsonb not null check (pg_column_size(request) <= 300000),
  response jsonb check (response is null or pg_column_size(response) <= 2000000),
  done_at timestamptz
);
create index relay_calls_waiting on public.relay_calls (user_id, created_at) where response is null;
alter table public.relay_calls enable row level security;
create policy "my calls: read" on public.relay_calls for select to authenticated using ((select auth.uid()) = user_id);
create policy "my calls: ask" on public.relay_calls for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "my calls: answer" on public.relay_calls for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "my calls: clear" on public.relay_calls for delete to authenticated using ((select auth.uid()) = user_id);
revoke all on public.relay_calls from anon, authenticated;
grant select, delete on public.relay_calls to authenticated;
grant insert (request) on public.relay_calls to authenticated;
grant update (response, done_at) on public.relay_calls to authenticated;

-- The computer hears about new rows at once (Supabase Realtime), instead of asking again and again.
alter publication supabase_realtime add table public.relay_calls;
