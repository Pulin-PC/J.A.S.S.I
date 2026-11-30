-- Who may use J.A.S.S.I's shared services (the phone link and the hosted voice).
-- Invite only: emails already using J.A.S.S.I are on access_list and get in at their first sign-in. Anyone else
-- who signs in becomes a pending request that the owner approves or denies from their own J.A.S.S.I app.
-- J.A.S.S.I on a person's own computer works without any of this; only the shared services check it.

-- The owner records the voice key setup path closed in 0003; the key itself lives in Vault as 'elevenlabs_api_key'.
create table public.access_list (
  email text primary key check (email = lower(email)),
  role text not null default 'member' check (role in ('owner', 'member')),
  added_at timestamptz not null default now()
);
alter table public.access_list enable row level security;   -- no policies: only the database's own functions read it
revoke all on public.access_list from anon, authenticated;

alter table public.profiles add column approved boolean not null default false;   -- not updatable by the person (column grants)

create table public.access_requests (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  name text not null default '',
  picture text not null default '',
  requested_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied')),
  decided_at timestamptz
);
alter table public.access_requests enable row level security;
revoke all on public.access_requests from anon, authenticated;

create function public.is_approved() returns boolean language sql security definer set search_path = '' stable as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and approved)
$$;
create function public.is_owner() returns boolean language sql security definer set search_path = '' stable as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and approved and role = 'owner')
$$;
revoke all on function public.is_approved() from public, anon;
revoke all on function public.is_owner() from public, anon;
grant execute on function public.is_approved() to authenticated, service_role;
grant execute on function public.is_owner() to authenticated;

-- The owner sees every request; a person sees only their own.
create policy "requests: mine or the owner's view" on public.access_requests for select to authenticated
  using ((select auth.uid()) = user_id or (select public.is_owner()));
grant select on public.access_requests to authenticated;

-- 'approved' | 'pending' | 'denied' | 'none', for the person asking.
create function public.my_access() returns text language sql security definer set search_path = '' stable as $$
  select case when exists (select 1 from public.profiles where id = (select auth.uid()) and approved) then 'approved'
              else coalesce((select status from public.access_requests where user_id = (select auth.uid())), 'none') end
$$;
revoke all on function public.my_access() from public, anon;
grant execute on function public.my_access() to authenticated;

-- The owner's yes or no. Nobody else can call it successfully, and the owner can't remove their own access.
create function public.decide_access(p_user uuid, p_approve boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() or p_user = auth.uid() then return false; end if;
  update public.access_requests set status = case when p_approve then 'approved' else 'denied' end, decided_at = now() where user_id = p_user;
  update public.profiles set approved = p_approve where id = p_user and role <> 'owner';
  return found;
end $$;
revoke all on function public.decide_access(uuid, boolean) from public, anon;
grant execute on function public.decide_access(uuid, boolean) to authenticated;

-- First sign-in: on the invite list -> straight in (with its role); otherwise -> a pending request for the owner.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare inv public.access_list%rowtype;
begin
  insert into public.profiles (id, email, name, picture)
  values (new.id, coalesce(new.email, ''),
          left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''), 120),
          left(coalesce(new.raw_user_meta_data ->> 'avatar_url', new.raw_user_meta_data ->> 'picture', ''), 2000))
  on conflict (id) do nothing;
  select * into inv from public.access_list where email = lower(coalesce(new.email, ''));
  if found and new.email_confirmed_at is not null then
    update public.profiles set approved = true, role = inv.role where id = new.id;
  else
    insert into public.access_requests (user_id, email, name, picture)
    select id, email, name, picture from public.profiles where id = new.id
    on conflict (user_id) do nothing;
  end if;
  return new;
end $$;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- An email confirmed after the first insert (rare with Google) still gets its invite.
create function public.handle_user_confirmed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare inv public.access_list%rowtype;
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null then
    select * into inv from public.access_list where email = lower(coalesce(new.email, ''));
    if found then
      update public.profiles set approved = true, role = inv.role where id = new.id;
      update public.access_requests set status = 'approved', decided_at = now() where user_id = new.id;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.handle_user_confirmed() from public, anon, authenticated;
create trigger on_auth_user_confirmed after update of email_confirmed_at on auth.users for each row execute function public.handle_user_confirmed();

-- The shared services only for approved people.
drop policy "my calls: ask" on public.relay_calls;
create policy "my calls: ask" on public.relay_calls for insert to authenticated with check ((select auth.uid()) = user_id and (select public.is_approved()));
drop policy "my calls: answer" on public.relay_calls;
create policy "my calls: answer" on public.relay_calls for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id and (select public.is_approved()));
drop policy "my devices: add" on public.devices;
create policy "my devices: add" on public.devices for insert to authenticated with check ((select auth.uid()) = user_id and (select public.is_approved()));
drop policy "my devices: change" on public.devices;
create policy "my devices: change" on public.devices for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id and (select public.is_approved()));
drop policy "my log: add" on public.logs;
create policy "my log: add" on public.logs for insert to authenticated with check ((select auth.uid()) = user_id and (select public.is_approved()));

-- The owner, and the test account the apps are tested with.
insert into public.access_list (email, role) values ('pulin.chaudhari@gmail.com', 'owner');
update public.profiles set approved = true where email = 'relay-test@jassi.invalid';
