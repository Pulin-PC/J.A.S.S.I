-- Voice for everyone, without anyone holding the ElevenLabs key. The key lives encrypted in Supabase Vault
-- (secret name 'elevenlabs_api_key'). Only the "voice" Edge Function, running with the service role, can read it.
-- Signed-in people call that function; each person and the whole project have daily limits so nobody can drain the credits.
create table public.voice_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null default (now() at time zone 'Asia/Kolkata')::date,
  stt_requests integer not null default 0,
  tts_chars integer not null default 0,
  primary key (user_id, day)
);
alter table public.voice_usage enable row level security;   -- no policies: nobody but the service role touches it
revoke all on public.voice_usage from anon, authenticated;

-- The key, for the voice function only.
create function public.voice_key() returns text
language sql security definer set search_path = '' stable as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'elevenlabs_api_key' limit 1
$$;
revoke all on function public.voice_key() from public, anon, authenticated;
grant execute on function public.voice_key() to service_role;

-- Count one use, refusing it when the person's or the project's daily limit would be passed. Returns true if allowed.
create function public.voice_charge(p_user uuid, p_kind text, p_amount integer, p_user_cap integer, p_total_cap integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare d date := (now() at time zone 'Asia/Kolkata')::date; mine integer; total integer;
begin
  if p_kind not in ('stt', 'tts') or p_amount < 1 then return false; end if;
  perform pg_advisory_xact_lock(hashtext('voice_charge'));
  insert into public.voice_usage (user_id, day) values (p_user, d) on conflict do nothing;
  if p_kind = 'stt' then
    select stt_requests into mine from public.voice_usage where user_id = p_user and day = d;
    select coalesce(sum(stt_requests), 0) into total from public.voice_usage where day = d;
  else
    select tts_chars into mine from public.voice_usage where user_id = p_user and day = d;
    select coalesce(sum(tts_chars), 0) into total from public.voice_usage where day = d;
  end if;
  if mine + p_amount > p_user_cap or total + p_amount > p_total_cap then return false; end if;
  if p_kind = 'stt' then update public.voice_usage set stt_requests = stt_requests + p_amount where user_id = p_user and day = d;
  else update public.voice_usage set tts_chars = tts_chars + p_amount where user_id = p_user and day = d; end if;
  return true;
end $$;
revoke all on function public.voice_charge(uuid, text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.voice_charge(uuid, text, integer, integer, integer) to service_role;
