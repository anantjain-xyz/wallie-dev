begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();
\set workflow_fixture_namespace 65070000
\ir fixtures/factory_workflow_lifecycle.psql

-- The workflow route calls the _for_user command, which also locks the actor
-- and the factory. Those locks must not block a worker that is publishing.
insert into auth.users(id, email) values (pg_temp.workflow_fixture_id(2), 'lifecycle-manager@example.test');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.workflow_fixture_id(22), pg_temp.workflow_fixture_id(11), pg_temp.workflow_fixture_id(2), 'human', 'member');
select public.grant_factory_membership(workspace_id, factory_id, pg_temp.workflow_fixture_id(1),
  pg_temp.workflow_fixture_id(slot), 'manager') from workflow_fixture_scope cross join unnest(array[21, 22]) member(slot);

create temp table control_targets as
select root.scenario, root.workspace_id, root.factory_id, format(
  'select public.control_factory_workflow_lifecycle_for_user(%L,%L,%L,%L,1,%L,%L)::text',
  root."sessionId", root.workspace_id, root.factory_id, pg_temp.workflow_fixture_id(actor_slot),
  gen_random_uuid(), action) as control_query
from lifecycle_roots root
join (values ('running-child', 1, 'cancel'), ('queued-child', 1, 'pause'), ('late-registration', 2, 'cancel'))
  command(scenario, actor_slot, action) using (scenario);
create temp table adoption_targets as
select child.scenario, publication.run_id, format(
  'select public.adopt_session_checkpoint_publication(%L,%L,null,null)::text',
  publication.run_id, publication.claim_id) as adopt_query
from lifecycle_children child
cross join lateral pg_temp.prepare_child_publication(child.scenario) publication;
commit;

create function pg_temp.wait_until_blocked(p_application text) returns boolean language plpgsql as $$
declare deadline timestamptz := clock_timestamp() + interval '8 seconds';
begin
  while not exists (select 1 from pg_stat_activity waiter
    where waiter.datname = current_database() and waiter.application_name = p_application
      and cardinality(pg_blocking_pids(waiter.pid)) > 0) loop
    if clock_timestamp() >= deadline then return false; end if;
    perform pg_sleep(0.02);
  end loop;
  return true;
end;
$$;
-- Returns the reply, or the error that the connection received.
create function pg_temp.reply_of(p_connection text) returns text language plpgsql as $$
declare reply text;
begin
  select result.value into reply from extensions.dblink_get_result(p_connection, false) result(value text);
  reply := coalesce(reply, extensions.dblink_error_message(p_connection));
  perform * from extensions.dblink_get_result(p_connection, false) result(value text);
  return reply;
end;
$$;

select extensions.dblink_connect(name, coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'))
from unnest(array['lifecycle_blocker', 'lifecycle_adopter', 'lifecycle_control']) connection(name);
select extensions.dblink_exec(name, format(
  'set application_name = %L; set statement_timeout = ''15s''; set request.jwt.claim.role = ''service_role''', name))
from unnest(array['lifecycle_blocker', 'lifecycle_adopter', 'lifecycle_control']) connection(name);

-- A run update holds adoption after it locked the child session. The command
-- then reaches that session with its own locks held.
create function pg_temp.race_control(p_scenario text, p_expected_status text) returns setof text language plpgsql as $$
declare control_query text; adoption adoption_targets; reply text;
begin
  select target.control_query into strict control_query from control_targets target where target.scenario = p_scenario;
  select * into strict adoption from adoption_targets target where target.scenario = p_scenario;
  perform extensions.dblink_exec('lifecycle_blocker', 'begin');
  perform extensions.dblink_exec('lifecycle_blocker',
    format('update public.agent_runs set updated_at = now() where id = %L', adoption.run_id));
  perform extensions.dblink_send_query('lifecycle_adopter', adoption.adopt_query);
  return next extensions.ok(pg_temp.wait_until_blocked('lifecycle_adopter'), p_scenario || ': adoption waits for the run');
  perform extensions.dblink_send_query('lifecycle_control', control_query);
  return next extensions.ok(pg_temp.wait_until_blocked('lifecycle_control'), p_scenario || ': the command waits for the child session');
  perform extensions.dblink_exec('lifecycle_blocker', 'commit');
  return next extensions.is(pg_temp.reply_of('lifecycle_adopter'), 'true', p_scenario || ': adoption completes');
  reply := pg_temp.reply_of('lifecycle_control');
  return next extensions.ok(coalesce(pg_input_is_valid(reply, 'jsonb')
    and reply::jsonb->>'lifecycleStatus' = p_expected_status and reply::jsonb->'retired' = '[]'::jsonb, false),
    p_scenario || ': the command completes after the accepted attempt (' || left(reply, 80) || ')');
end;
$$;
select pg_temp.race_control('running-child', 'canceled');
select pg_temp.race_control('queued-child', 'paused');

-- The command still waits for a revocation and rechecks the grant after it.
select extensions.dblink_exec('lifecycle_blocker', 'begin');
select count(*) from control_targets target cross join lateral extensions.dblink('lifecycle_blocker', format(
  'select id from public.revoke_factory_membership(%L,%L,%L,%L)', target.workspace_id, target.factory_id,
  pg_temp.workflow_fixture_id(1), pg_temp.workflow_fixture_id(22))) revoked(id uuid)
where target.scenario = 'late-registration';
select extensions.dblink_send_query('lifecycle_control', control_query)
from control_targets where scenario = 'late-registration';
select ok(pg_temp.wait_until_blocked('lifecycle_control'), 'the command waits for a pending manager revocation');
select extensions.dblink_exec('lifecycle_blocker', 'commit');
select ok(pg_temp.reply_of('lifecycle_control') like '%Factory manager access is required.%',
  'a revocation that commits first refuses the waiting command');

select extensions.dblink_disconnect(name)
from unnest(array['lifecycle_blocker', 'lifecycle_adopter', 'lifecycle_control']) connection(name);

begin;
set local request.jwt.claim.role = 'service_role';
delete from public.workspaces where id = pg_temp.workflow_fixture_id(11);
delete from auth.users where id in (pg_temp.workflow_fixture_id(1), pg_temp.workflow_fixture_id(2));
select public.set_git_continuity_release(false, current.revision, initial.reason)
from lifecycle_release_before initial cross join public.get_git_continuity_release_state() current
where not initial.enabled and current.enabled;
select * from finish();
commit;
