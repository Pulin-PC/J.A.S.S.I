-- The live voice agent (ElevenLabs Agents) for everyone, on one ElevenLabs account, without anyone holding its key.
-- Vault holds the agents key ('elevenlabs_agents_key': ElevenAgents + User access only) and the shared agent's id
-- ('elevenlabs_agent_id'). Only the "voice-agent" Edge Function, running with the service role, can read them.
-- The agent itself (voice, prompt, model, turn-taking) is edited in the ElevenLabs dashboard, never from here.

-- Calls opened per person per day, next to the existing speech-to-text / text-to-speech counts.
alter table public.voice_usage add column if not exists agent_calls integer not null default 0;

create function public.voice_agent_config() returns json
language sql security definer set search_path = '' stable as $$
  select json_build_object(
    'key',   (select decrypted_secret from vault.decrypted_secrets where name = 'elevenlabs_agents_key' limit 1),
    'agent', (select decrypted_secret from vault.decrypted_secrets where name = 'elevenlabs_agent_id' limit 1))
$$;
revoke all on function public.voice_agent_config() from public, anon, authenticated;
grant execute on function public.voice_agent_config() to service_role;

-- Count one call, refusing it when the person's or everyone's daily limit would be passed. Returns true if allowed.
create function public.voice_agent_charge(p_user uuid, p_user_cap integer, p_total_cap integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare d date := (now() at time zone 'Asia/Kolkata')::date; mine integer; total integer;
begin
  perform pg_advisory_xact_lock(hashtext('voice_agent_charge'));
  insert into public.voice_usage (user_id, day) values (p_user, d) on conflict do nothing;
  select agent_calls into mine from public.voice_usage where user_id = p_user and day = d;
  select coalesce(sum(agent_calls), 0) into total from public.voice_usage where day = d;
  if mine + 1 > p_user_cap or total + 1 > p_total_cap then return false; end if;
  update public.voice_usage set agent_calls = agent_calls + 1 where user_id = p_user and day = d;
  return true;
end $$;
revoke all on function public.voice_agent_charge(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.voice_agent_charge(uuid, integer, integer) to service_role;
