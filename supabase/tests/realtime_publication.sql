begin;

create extension if not exists pgtap with schema extensions;

select plan(9);
set local "request.jwt.claim.role" = 'service_role';

select ok(exists(select 1 from pg_catalog.pg_publication_tables
    where (pubname, schemaname, tablename) = ('supabase_realtime', 'public', name)),
  name || ' is in supabase_realtime')
from unnest(array[
  'sessions', 'agent_runs', 'agent_run_messages', 'agent_run_events', 'session_artifacts',
  'session_phase_completions', 'session_pull_requests', 'bot_messages', 'bot_turns'
]) name;

select * from finish();

commit;
