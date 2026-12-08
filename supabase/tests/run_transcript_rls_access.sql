begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- Fixture identities ----------------------------------------------------------------
create function pg_temp.tid(category integer, slot integer default 1) returns uuid
language sql immutable as $$
  select ('7a700000-' || lpad(category::text, 4, '0') || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid;
$$;

-- Users (category 0): 1 owner, 2 admin, 3 default-factory member, 4 revoked factory
-- member, 5 inactive member, 6 no membership, 7 other-workspace owner, 8 inactive admin,
-- 9 sibling-factory-only member.
insert into auth.users(id, email)
select pg_temp.tid(0, slot), 'run-transcript-rls-' || slot || '@example.test' from generate_series(1, 9) slot;

insert into public.workspaces(id, slug, name) values
  (pg_temp.tid(1, 1), 'run-transcript-rls', 'Run transcript RLS'),
  (pg_temp.tid(1, 2), 'run-transcript-rls-other', 'Run transcript RLS other');
insert into public.factories(id, workspace_id, name, slug, is_default) values
  (pg_temp.tid(2, 2), pg_temp.tid(1, 1), 'Sibling factory', 'transcript-sibling', false);
create temp table fixture_factories as
select 1 as slot, id, workspace_id from public.factories where workspace_id = pg_temp.tid(1, 1) and is_default
union all select 2, pg_temp.tid(2, 2), pg_temp.tid(1, 1)
union all select 3, id, workspace_id from public.factories where workspace_id = pg_temp.tid(1, 2) and is_default;

-- Members (category 3). Active human members inherit the default factory.
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.tid(3, 1), pg_temp.tid(1, 1), pg_temp.tid(0, 1), 'human', 'owner'),
  (pg_temp.tid(3, 2), pg_temp.tid(1, 1), pg_temp.tid(0, 2), 'human', 'admin'),
  (pg_temp.tid(3, 3), pg_temp.tid(1, 1), pg_temp.tid(0, 3), 'human', 'member'),
  (pg_temp.tid(3, 4), pg_temp.tid(1, 1), pg_temp.tid(0, 4), 'human', 'member'),
  (pg_temp.tid(3, 5), pg_temp.tid(1, 1), pg_temp.tid(0, 5), 'human', 'member'),
  (pg_temp.tid(3, 7), pg_temp.tid(1, 2), pg_temp.tid(0, 7), 'human', 'owner'),
  (pg_temp.tid(3, 8), pg_temp.tid(1, 1), pg_temp.tid(0, 8), 'human', 'admin'),
  (pg_temp.tid(3, 9), pg_temp.tid(1, 1), pg_temp.tid(0, 9), 'human', 'member');
update public.factory_members set revoked_at = clock_timestamp(), revoked_by_member_id = pg_temp.tid(3, 1),
  revoke_reason = 'Run transcript RLS fixture'
where member_id in (pg_temp.tid(3, 4), pg_temp.tid(3, 9)) and revoked_at is null;
insert into public.factory_members(workspace_id, factory_id, member_id, role, granted_by_member_id)
values (pg_temp.tid(1, 1), pg_temp.tid(2, 2), pg_temp.tid(3, 9), 'member', pg_temp.tid(3, 1));

-- Pipelines (category 4) and stages (category 5), one per factory.
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.tid(4, slot), workspace_id, id, 'Transcript RLS ' || slot, slot <> 2 from fixture_factories;
insert into public.pipeline_stages(id, workspace_id, pipeline_id, slug, name, position, prompt_template_md)
select pg_temp.tid(5, slot), workspace_id, pg_temp.tid(4, slot), 'plan', 'Plan', 1, 'Plan' from fixture_factories;

-- Runs (category 7) in sessions (category 6):
--   1 default factory, 2 sibling factory, 3 benchmark session in the default factory,
--   4 default factory with an expired transcript, 5 other workspace,
--   6 default factory with an expiry recorded against another workspace (never
--     visible through the expiry table's own policy, so the transcript stays readable).
create temp table fixture_runs(slot integer primary key, factory_slot integer, purpose text);
insert into fixture_runs values (1, 1, 'production'), (2, 2, 'production'), (3, 1, 'benchmark'),
  (4, 1, 'production'), (5, 3, 'production'), (6, 1, 'production');
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id,
  current_stage_id, execution_purpose)
select pg_temp.tid(6, run.slot), factory.workspace_id, factory.id,
  case when run.purpose = 'benchmark' then -99007700 - run.slot else 99007700 + run.slot end,
  'Transcript RLS ' || run.slot, 'Exercise transcript access', pg_temp.tid(4, run.factory_slot),
  pg_temp.tid(5, run.factory_slot), run.purpose
from fixture_runs run join fixture_factories factory on factory.slot = run.factory_slot;
insert into public.agent_runs(id, workspace_id, session_id, stage_id, stage_slug, stage_name,
  model_provider, model_name, run_type, status)
select pg_temp.tid(7, run.slot), factory.workspace_id, pg_temp.tid(6, run.slot), pg_temp.tid(5, run.factory_slot),
  'plan', 'Plan', 'codex', 'gpt-5.5', 'project', 'success'
from fixture_runs run join fixture_factories factory on factory.slot = run.factory_slot;

-- Each run gets run.slot + 1 events and run.slot + 2 messages so counts identify runs.
insert into public.agent_run_events(agent_run_id, workspace_id, attempt_count, sequence, kind, payload)
select pg_temp.tid(7, run.slot), factory.workspace_id, 1, sequence, 'text', jsonb_build_object('text', 'event ' || sequence)
from fixture_runs run join fixture_factories factory on factory.slot = run.factory_slot
cross join lateral generate_series(1, run.slot + 1) sequence;
insert into public.agent_run_messages(workspace_id, agent_run_id, kind, message_md)
select factory.workspace_id, pg_temp.tid(7, run.slot), 'worker_progress', 'message ' || n
from fixture_runs run join fixture_factories factory on factory.slot = run.factory_slot
cross join lateral generate_series(1, run.slot + 2) n;
insert into public.agent_run_transcript_expirations(run_id, workspace_id) values
  (pg_temp.tid(7, 4), pg_temp.tid(1, 1)),
  (pg_temp.tid(7, 6), pg_temp.tid(1, 2));

create temp table fixture_counts as
select run.slot, pg_temp.tid(7, run.slot) as run_id, factory.workspace_id as event_workspace_id,
  run.slot + 1 as events, run.slot + 2 as messages
from fixture_runs run join fixture_factories factory on factory.slot = run.factory_slot;
grant select on fixture_counts to authenticated;

-- What the caller sees, by run slot, as "slot:events/messages".
create function pg_temp.visible_transcripts() returns text language sql stable as $$
  select coalesce(string_agg(fixture.slot || ':' ||
      (select count(*) from public.agent_run_events event where event.agent_run_id = fixture.run_id) || '/' ||
      (select count(*) from public.agent_run_messages message where message.agent_run_id = fixture.run_id),
    ' ' order by fixture.slot), '')
  from fixture_counts fixture;
$$;
-- The previous policy semantics, rebuilt from the RLS of agent_runs (internal.can_access_session)
-- and agent_run_transcript_expirations, evaluated as the same caller.
create function pg_temp.expected_transcripts() returns text language sql stable as $$
  select coalesce(string_agg(fixture.slot || ':' ||
      case when run_visible and not expiry_visible then fixture.events else 0 end || '/' ||
      case when run_visible then fixture.messages else 0 end,
    ' ' order by fixture.slot), '')
  from fixture_counts fixture
  cross join lateral (select
    exists (select 1 from public.agent_runs run where run.id = fixture.run_id) as run_visible,
    exists (select 1 from public.agent_run_transcript_expirations expiry
      where expiry.run_id = fixture.run_id and expiry.workspace_id = fixture.event_workspace_id) as expiry_visible
  ) access;
$$;

-- Helper hardening --------------------------------------------------------------------
select ok(prosecdef and provolatile = 's' and proconfig = array['search_path=""'],
  oid::regprocedure || ' is a stable definer with an empty search path')
from pg_proc where oid in ('internal.can_access_agent_run(uuid)'::regprocedure,
  'internal.can_read_agent_run_events(uuid,uuid)'::regprocedure);
select ok(has_function_privilege('authenticated', signature, 'EXECUTE'),
  'authenticated can evaluate ' || signature)
from (values ('internal.can_access_agent_run(uuid)'), ('internal.can_read_agent_run_events(uuid,uuid)')) helper(signature);
select ok(not has_function_privilege(role_name, signature, 'EXECUTE'),
  role_name || ' cannot execute ' || signature)
from (values ('anon'), ('public')) roles(role_name)
cross join (values ('internal.can_access_agent_run(uuid)'), ('internal.can_read_agent_run_events(uuid,uuid)')) helper(signature);
select is((select count(*)::integer from pg_policies where schemaname = 'public'
    and tablename in ('agent_run_events', 'agent_run_messages')), 2,
  'each transcript table keeps exactly one policy');
select is((select array_agg(tablename || ':' || cmd || ':' || array_to_string(roles, ',') order by tablename) from pg_policies
    where schemaname = 'public' and tablename in ('agent_run_events', 'agent_run_messages')),
  array['agent_run_events:SELECT:authenticated', 'agent_run_messages:SELECT:authenticated'],
  'transcript policies remain select-only for authenticated');
select ok(relrowsecurity, relname || ' keeps row level security enabled')
from pg_class where oid in ('public.agent_run_events'::regclass, 'public.agent_run_messages'::regclass);

-- Identity matrix ---------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';

set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000001';
select is(pg_temp.visible_transcripts(), '1:2/3 2:3/4 3:0/0 4:0/6 5:0/0 6:7/8',
  'workspace owner reads every production run in both factories, except expired events');
select is(pg_temp.visible_transcripts(), pg_temp.expected_transcripts(), 'owner matches the previous policy');

set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000002';
select is(pg_temp.visible_transcripts(), '1:2/3 2:3/4 3:0/0 4:0/6 5:0/0 6:7/8',
  'workspace admin reads every production run in both factories');
select is(pg_temp.visible_transcripts(), pg_temp.expected_transcripts(), 'admin matches the previous policy');

set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000003';
select is(pg_temp.visible_transcripts(), '1:2/3 2:0/0 3:0/0 4:0/6 5:0/0 6:7/8',
  'factory member reads only their factory''s production runs');
select is(pg_temp.visible_transcripts(), pg_temp.expected_transcripts(), 'factory member matches the previous policy');

set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000009';
select is(pg_temp.visible_transcripts(), '1:0/0 2:3/4 3:0/0 4:0/0 5:0/0 6:0/0',
  'sibling-factory member reads only the sibling factory');
select is(pg_temp.visible_transcripts(), pg_temp.expected_transcripts(), 'sibling member matches the previous policy');

set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000004';
select is(pg_temp.visible_transcripts(), '1:0/0 2:0/0 3:0/0 4:0/0 5:0/0 6:0/0',
  'revoked factory member reads nothing');
select is(pg_temp.visible_transcripts(), pg_temp.expected_transcripts(), 'revoked member matches the previous policy');

set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000006';
select is(pg_temp.visible_transcripts(), '1:0/0 2:0/0 3:0/0 4:0/0 5:0/0 6:0/0', 'non-member reads nothing');
select is(pg_temp.visible_transcripts(), pg_temp.expected_transcripts(), 'non-member matches the previous policy');

set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000007';
select is(pg_temp.visible_transcripts(), '1:0/0 2:0/0 3:0/0 4:0/0 5:6/7 6:0/0',
  'another workspace owner reads only their own workspace');
select is(pg_temp.visible_transcripts(), pg_temp.expected_transcripts(), 'other workspace matches the previous policy');

set local request.jwt.claim.sub = '';
set local request.jwt.claim.role = 'service_role';
select is(pg_temp.visible_transcripts(), '1:2/3 2:3/4 3:0/0 4:0/6 5:6/7 6:7/8',
  'a service-role claim reads every production run, still excluding benchmark sessions and expired events');
select is(pg_temp.visible_transcripts(), pg_temp.expected_transcripts(), 'service-role claim matches the previous policy');
set local request.jwt.claim.role = 'authenticated';

-- Realtime evaluates the policy with request.jwt.claims and an exact primary-key probe.
set local request.jwt.claim.sub = '';
set local request.jwt.claims = '{"sub":"7a700000-0000-4000-8000-000000000003","role":"authenticated"}';
select ok(exists(select 1 from public.agent_run_events
    where agent_run_id = pg_temp.tid(7, 1) and attempt_count = 1 and sequence = 2),
  'a realtime-style primary-key probe admits a factory member');
select ok(not exists(select 1 from public.agent_run_events
    where agent_run_id = pg_temp.tid(7, 2) and attempt_count = 1 and sequence = 2),
  'a realtime-style primary-key probe refuses another factory');
select ok(not exists(select 1 from public.agent_run_events
    where agent_run_id = pg_temp.tid(7, 4) and attempt_count = 1 and sequence = 1),
  'a realtime-style primary-key probe refuses an expired transcript');
select ok(exists(select 1 from public.agent_run_messages
    where agent_run_id = pg_temp.tid(7, 1) and kind = 'worker_progress'),
  'a realtime-style message probe admits a factory member');
set local request.jwt.claims = '';

-- Inactive memberships.
reset role;
update public.workspace_members set is_active = false where id in (pg_temp.tid(3, 5), pg_temp.tid(3, 8));
set local role authenticated;
set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000005';
select is(pg_temp.visible_transcripts(), '1:0/0 2:0/0 3:0/0 4:0/0 5:0/0 6:0/0',
  'inactive member reads nothing despite a factory grant');
select is(pg_temp.visible_transcripts(), pg_temp.expected_transcripts(), 'inactive member matches the previous policy');
set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000008';
select is(pg_temp.visible_transcripts(), '1:0/0 2:0/0 3:0/0 4:0/0 5:0/0 6:0/0', 'inactive admin reads nothing');
select is(pg_temp.visible_transcripts(), pg_temp.expected_transcripts(), 'inactive admin matches the previous policy');

-- Plan shape: the app's page query never scans agent_runs or uses a hashed subplan, so
-- its cost does not grow with the number of runs in the database.
create function pg_temp.page_plan(target_run uuid) returns text language plpgsql as $$
declare plan json;
begin
  execute format('explain (format json, costs off) select sequence, kind, payload from public.agent_run_events
    where agent_run_id = %L and attempt_count = 1 order by sequence desc limit 200', target_run) into plan;
  return plan::text;
end;
$$;
create function pg_temp.message_plan(target_run uuid) returns text language plpgsql as $$
declare plan json;
begin
  execute format('explain (format json, costs off) select created_at, id, kind, message_md from public.agent_run_messages
    where agent_run_id = %L order by created_at desc limit 200', target_run) into plan;
  return plan::text;
end;
$$;
set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000001';
select ok(pg_temp.page_plan(pg_temp.tid(7, 1)) !~ '"Relation Name": "agent_runs"'
    and pg_temp.page_plan(pg_temp.tid(7, 1)) !~* 'subplan',
  'the transcript page plan has no subplan over agent_runs');
select ok(pg_temp.message_plan(pg_temp.tid(7, 1)) !~ '"Relation Name": "agent_runs"'
    and pg_temp.message_plan(pg_temp.tid(7, 1)) !~* 'subplan',
  'the message page plan has no subplan over agent_runs');
select ok(pg_temp.page_plan(pg_temp.tid(7, 1)) ~ 'can_read_agent_run_events',
  'the transcript page is filtered by the per-row helper');

reset role;
set local role anon;
select throws_ok('select * from public.agent_run_events', '42501', 'permission denied for table agent_run_events',
  'anonymous callers cannot read events');
select throws_ok('select * from public.agent_run_messages', '42501', 'permission denied for table agent_run_messages',
  'anonymous callers cannot read messages');
reset role;

-- Deletion requested: even the owner loses access.
update public.workspaces set deletion_requested_at = clock_timestamp() where id = pg_temp.tid(1, 1);
set local role authenticated;
set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000001';
select is(pg_temp.visible_transcripts(), '1:0/0 2:0/0 3:0/0 4:0/0 5:0/0 6:0/0',
  'owner of a workspace with deletion requested reads nothing');
select is(pg_temp.visible_transcripts(), pg_temp.expected_transcripts(), 'deletion request matches the previous policy');
set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000003';
select is(pg_temp.visible_transcripts(), '1:0/0 2:0/0 3:0/0 4:0/0 5:0/0 6:0/0',
  'factory member of a workspace with deletion requested reads nothing');
set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000007';
select is(pg_temp.visible_transcripts(), '1:0/0 2:0/0 3:0/0 4:0/0 5:6/7 6:0/0',
  'another workspace is unaffected by the deletion request');
reset role;

-- Direct helper calls answer only for the caller's own access.
set local role authenticated;
set local request.jwt.claim.sub = '7a700000-0000-4000-8000-000000000007';
select ok(not internal.can_access_agent_run(pg_temp.tid(7, 1)),
  'a direct helper call reveals nothing about another workspace''s run');
select ok(internal.can_access_agent_run(pg_temp.tid(7, 5)), 'a direct helper call admits the caller''s own run');
select ok(not internal.can_access_agent_run(null), 'a null run is never accessible');
select ok(not internal.can_access_agent_run('ffffffff-ffff-4fff-8fff-ffffffffffff'), 'an unknown run is never accessible');
reset role;

select * from finish();
rollback;
