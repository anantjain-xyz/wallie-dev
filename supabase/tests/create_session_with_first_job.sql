begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;

select plan(37);
set local "request.jwt.claim.role" = 'service_role';
-- Resolve the fixture's current review token; stale-token cases live in atomic_approval_handoff.sql.
create function pg_temp.approve_current_review(target uuid, workspace uuid, version integer, reviewer uuid)
returns table (id uuid, pipeline_id uuid, current_stage_id uuid, current_stage_slug text,
  phase_status public.pipeline_phase_status, workspace_id uuid, linear_issue_url text,
  archived_at timestamptz, current_artifact_version integer, rejection_count integer,
  job_id uuid, run_id uuid, job_created boolean) language sql as $$
  select result.* from public.sessions session
  cross join lateral public.approve_session_stage(target, workspace, session.current_stage_id,
    (select artifact.id from public.session_artifacts artifact where artifact.session_id = target
      and artifact.stage_id = session.current_stage_id and artifact.version = version),
    version, reviewer, 'codex', 'gpt-5.5', 'project', session.artifact_review_revision) result
  where session.id = target;
$$;

-- These selection fixtures model an already-finished legacy publisher.
create function pg_temp.prepare_review_fixture(target uuid) returns void language plpgsql as $$
begin
  update public.agent_jobs set status = 'success' where session_id = target and status in ('queued','started','running');
  update public.agent_runs set status = 'success' where session_id = target and status in ('queued','started','running');
  insert into public.session_artifacts(workspace_id,session_id,stage_id,stage_slug,version,artifact_json)
  select s.workspace_id,s.id,s.current_stage_id,stage.slug,s.current_artifact_version,to_jsonb('Reviewed fixture'::text)
  from public.sessions s join public.pipeline_stages stage on stage.id=s.current_stage_id where s.id=target
  on conflict(session_id,stage_slug,version) do nothing;
  -- A session in review names its artifact (zz_enforce_session_review_artifact_*),
  -- so the fixture enters review here, together with the pointer.
  update public.sessions session set phase_status='awaiting_review',current_artifact_id=artifact.id
  from public.session_artifacts artifact
  where session.id=target and artifact.session_id=session.id and artifact.stage_id=session.current_stage_id
    and artifact.version=session.current_artifact_version;
end;
$$;


select hasnt_function(
  'public',
  'claim_agent_job',
  array['uuid', 'integer'],
  'superseded targeted job-claim RPC is absent'
);
select hasnt_function(
  'public',
  'next_session_number',
  array['uuid', 'uuid'],
  'superseded standalone session-number RPC is absent'
);

select has_function(
  'public',
  'create_session_with_first_job',
  array['uuid', 'uuid', 'text', 'text', 'text', 'text', 'text', 'text', 'uuid', 'uuid', 'uuid[]'],
  'transactional create RPC exists'
);
select function_privs_are(
  'public',
  'create_session_with_first_job',
  array['uuid', 'uuid', 'text', 'text', 'text', 'text', 'text', 'text', 'uuid', 'uuid', 'uuid[]'],
  'service_role',
  array['EXECUTE'],
  'service_role can execute the create RPC'
);
select ok(
  not has_function_privilege(
    'anon',
    'public.create_session_with_first_job(uuid,uuid,text,text,text,text,text,text,uuid,uuid,uuid[])',
    'EXECUTE'
  ),
  'anon cannot execute the create RPC'
);
select ok(
  not has_function_privilege(
    'authenticated',
    'public.create_session_with_first_job(uuid,uuid,text,text,text,text,text,text,uuid,uuid,uuid[])',
    'EXECUTE'
  ),
  'authenticated cannot execute the create RPC'
);
select is(
  (
    select config
    from pg_catalog.pg_proc procedure
    join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
    cross join lateral unnest(procedure.proconfig) config
    where namespace.nspname = 'public'
      and procedure.proname = 'create_session_with_first_job'
      and config like 'search_path=%'
  ),
  'search_path=""',
  'security definer RPC has an empty search_path'
);
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.sessions'::regclass),
  'sessions keeps RLS enabled'
);
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.agent_jobs'::regclass),
  'agent_jobs keeps RLS enabled'
);
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.agent_runs'::regclass),
  'agent_runs keeps RLS enabled'
);
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.session_selected_stages'::regclass),
  'session_selected_stages has RLS enabled'
);
select is(
  (
    select string_agg(enum_value.enumlabel, ',' order by enum_value.enumsortorder)
    from pg_catalog.pg_enum enum_value
    join pg_catalog.pg_type enum_type on enum_type.oid = enum_value.enumtypid
    join pg_catalog.pg_namespace namespace on namespace.oid = enum_type.typnamespace
    where namespace.nspname = 'public'
      and enum_type.typname = 'pipeline_phase_status'
  ),
  'in_progress,awaiting_review,approved,rejected',
  'pipeline phase enum exposes only the renamed active value'
);
select is(
  (
    select column_default
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'sessions'
      and column_name = 'phase_status'
  ),
  '''in_progress''::pipeline_phase_status',
  'new sessions default to the renamed active phase'
);
set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = '00000000-0000-4000-8000-000000000099';
select is(
  (select count(*)::integer from public.sessions),
  0,
  'RLS hides sessions from an authenticated user without membership'
);
reset role;
set local "request.jwt.claim.role" = 'service_role';

create temp table test_baseline as
select last_issue_number
from internal.workspace_issue_counters
where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001';

create temp table first_result as
select *
from public.create_session_with_first_job(
  'b1b2c3d4-0001-4000-8000-000000000001',
  'c1b2c3d4-0001-4000-8000-000000000001',
  'Atomic create proof',
  'Create the session transactionally.',
  'codex',
  'gpt-5.5',
  null,
  null,
  '12b2c3d4-0001-4000-8000-000000000001',
  null
);

select is((select count(*)::integer from first_result), 1, 'RPC returns one navigation row');
select is((select workspace_slug from first_result), 'acme-corp', 'RPC returns workspace slug');
select ok(
  exists (
    select 1
    from public.sessions session
    join first_result result on result.session_id = session.id
    where session.number = result.session_number
      and session.pipeline_id = 'd1b2c3d4-0001-4000-8000-000000000001'
      and session.phase_status = 'in_progress'
  ),
  'session is numbered and pinned to the default pipeline'
);
select ok(
  exists (
    select 1
    from public.agent_jobs job
    join first_result result on result.job_id = job.id
    where job.session_id = result.session_id
      and job.dedupe_key = 'session:' || result.session_id::text || ':active'
      and job.trigger_type = 'assignment'
      and job.status = 'queued'
      and job.stage_slug = 'plan'
  ),
  'first job uses the active-session dedupe key and stage snapshot'
);
select ok(
  exists (
    select 1
    from public.agent_runs run
    join first_result result on result.run_id = run.id
    where run.agent_job_id = result.job_id
      and run.session_id = result.session_id
      and run.run_type = 'code'
      and run.model_provider = 'codex'
      and run.model_name = 'gpt-5.5'
  ),
  'first run is linked to the job with the requested model'
);
select is(
  (
    select count(*)::integer
    from public.session_selected_stages selection
    join first_result result on result.session_id = selection.session_id
  ),
  (
    select count(*)::integer
    from public.pipeline_stages stage
    where stage.pipeline_id = 'd1b2c3d4-0001-4000-8000-000000000001'
  ),
  'omitted selection captures every current pipeline stage'
);

create temp table selected_result as
select *
from public.create_session_with_first_job(
  'b1b2c3d4-0001-4000-8000-000000000001',
  'c1b2c3d4-0001-4000-8000-000000000001',
  'Selected stages proof',
  'Skip the plan stage.',
  'codex',
  'gpt-5.5',
  null,
  null,
  '12b2c3d4-0001-4000-8000-000000000001',
  null,
  array[
    (select id from public.pipeline_stages where pipeline_id = 'd1b2c3d4-0001-4000-8000-000000000001' and slug = 'build'),
    (select id from public.pipeline_stages where pipeline_id = 'd1b2c3d4-0001-4000-8000-000000000001' and slug = 'land')
  ]
);

select is(
  (
    select stage.slug
    from public.sessions session
    join selected_result result on result.session_id = session.id
    join public.pipeline_stages stage on stage.id = session.current_stage_id
  ),
  'build',
  'session starts at the earliest selected stage'
);
select is(
  (
    select count(*)::integer
    from public.session_selected_stages selection
    join selected_result result on result.session_id = selection.session_id
  ),
  2,
  'explicit selection persists only the requested stages'
);

update public.sessions session
set current_artifact_version = 1
from selected_result result
where session.id = result.session_id;

select pg_temp.prepare_review_fixture((select session_id from selected_result));

create temp table selected_approval_result as
select approved.*
from selected_result result
cross join lateral pg_temp.approve_current_review(
  result.session_id,
  'b1b2c3d4-0001-4000-8000-000000000001',
  1,
  'c1b2c3d4-0001-4000-8000-000000000001'
) approved;

select is(
  (select current_stage_slug from selected_approval_result),
  'land',
  'approval advances directly to the next selected stage'
);
select is(
  (select phase_status::text from selected_approval_result),
  'in_progress',
  'approval returns the renamed active phase for the next selected stage'
);

update public.sessions session
set current_artifact_version = 1
from selected_result result
where session.id = result.session_id;

select pg_temp.prepare_review_fixture((select session_id from selected_result));

create temp table terminal_approval_result as
select approved.*
from selected_result result
cross join lateral pg_temp.approve_current_review(
  result.session_id,
  'b1b2c3d4-0001-4000-8000-000000000001',
  1,
  'c1b2c3d4-0001-4000-8000-000000000001'
) approved;

select ok(
  (select archived_at is not null and phase_status = 'approved' from terminal_approval_result),
  'approval archives after the final selected stage'
);
select throws_ok(
  $$
    select *
    from public.create_session_with_first_job(
      'b1b2c3d4-0001-4000-8000-000000000001',
      'c1b2c3d4-0001-4000-8000-000000000001',
      'No stages', 'Must fail.', 'codex', 'gpt-5.5',
      null, null, null, null, array[]::uuid[]
    )
  $$,
  '22023',
  'Select at least one pipeline stage',
  'explicit empty selection is rejected'
);
select throws_ok(
  $$
    select *
    from public.create_session_with_first_job(
      'b1b2c3d4-0001-4000-8000-000000000001',
      'c1b2c3d4-0001-4000-8000-000000000001',
      'Unknown stage', 'Must fail.', 'codex', 'gpt-5.5',
      null, null, null, null, array[gen_random_uuid()]
    )
  $$,
  'P0003',
  'Selected pipeline stages changed or do not belong to this pipeline',
  'unknown or foreign selected stages are rejected'
);
select throws_ok(
  $$
    insert into public.agent_jobs (
      workspace_id, session_id, requested_by_member_id, stage_id,
      stage_slug, stage_name, trigger_type, dedupe_key
    )
    select
      'b1b2c3d4-0001-4000-8000-000000000001', result.session_id,
      'c1b2c3d4-0001-4000-8000-000000000001', job.stage_id,
      job.stage_slug, job.stage_name, 'assignment', job.dedupe_key
    from first_result result
    join public.agent_jobs job on job.id = result.job_id
  $$,
  '23505',
  null,
  'active job dedupe index rejects a duplicate'
);

create function pg_temp.fail_atomic_create()
returns trigger
language plpgsql
as $$
begin
  if new.model_name = 'force-run-failure' then
    raise exception 'forced run failure' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger fail_atomic_create
before insert on public.agent_runs
for each row execute function pg_temp.fail_atomic_create();

create temp table rollback_before as
select
  (select count(*) from public.sessions) as session_count,
  (select count(*) from public.agent_jobs) as job_count,
  (select count(*) from public.session_selected_stages) as selected_stage_count,
  (
    select last_issue_number
    from internal.workspace_issue_counters
    where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
  ) as last_issue_number;

select throws_ok(
  $$
    select *
    from public.create_session_with_first_job(
      'b1b2c3d4-0001-4000-8000-000000000001',
      'c1b2c3d4-0001-4000-8000-000000000001',
      'Must roll back',
      'Force the run insert to fail.',
      'codex', 'force-run-failure', null, null, null, null
    )
  $$,
  'P0001',
  'forced run failure',
  'run insertion failure aborts the RPC'
);
select is(
  (select count(*) from public.sessions),
  (select session_count from rollback_before),
  'failed RPC leaves no session'
);
select is(
  (select count(*) from public.agent_jobs),
  (select job_count from rollback_before),
  'failed RPC leaves no job'
);
select is(
  (select count(*) from public.session_selected_stages),
  (select selected_stage_count from rollback_before),
  'failed RPC leaves no selected-stage rows'
);
select is(
  (
    select last_issue_number
    from internal.workspace_issue_counters
    where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
  ),
  (select last_issue_number from rollback_before),
  'failed RPC rolls back number allocation'
);

drop trigger fail_atomic_create on public.agent_runs;

-- Release the counter-row lock taken by the happy-path call before separate
-- dblink sessions race on it. pgTAP state and temp result tables are session
-- scoped, so the plan continues across this transaction boundary.
commit;
begin;
set local "request.jwt.claim.role" = 'service_role';

do $$
declare
  connection_name text;
  query text;
begin
  for index in 1..20 loop
    connection_name := 'create_' || index;
    perform extensions.dblink_connect(
      connection_name,
      coalesce(
        nullif(current_setting('wallie.test_db_connection', true), ''),
        'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'
      )
    );
    query := format(
      $query$
        select created.session_id, created.session_number
        from (select set_config('request.jwt.claim.role', 'service_role', false) as role) config
        cross join lateral public.create_session_with_first_job(
          'b1b2c3d4-0001-4000-8000-000000000001',
          'c1b2c3d4-0001-4000-8000-000000000001',
          %L || left(config.role, 0), 'Concurrent create proof.',
          'codex', 'gpt-5.5', null, null, null, null
        ) created
      $query$,
      'Concurrent create ' || index
    );
    perform extensions.dblink_send_query(connection_name, query);
  end loop;
end;
$$;

create temp table concurrent_results (
  session_id uuid,
  session_number integer
);

do $$
declare
  connection_name text;
begin
  for index in 1..20 loop
    connection_name := 'create_' || index;
    insert into concurrent_results
    select result.session_id, result.session_number
    from extensions.dblink_get_result(connection_name) as result(
      session_id uuid,
      session_number integer
    );
    perform extensions.dblink_disconnect(connection_name);
  end loop;
end;
$$;

select is((select count(*)::integer from concurrent_results), 20, '20 concurrent creates succeed');
select is(
  (select count(distinct session_number)::integer from concurrent_results),
  20,
  '20 concurrent creates allocate unique workspace numbers'
);
select is(
  (
    select count(*)::integer
    from concurrent_results result
    join public.sessions session on session.id = result.session_id
    join public.agent_jobs job on job.session_id = result.session_id
    join public.agent_runs run on run.agent_job_id = job.id
  ),
  20,
  'every concurrent session has its first job and run'
);
select is(
  (
    select count(*)::integer
    from public.sessions session
    left join public.agent_jobs job on job.session_id = session.id
    where session.id in (select session_id from concurrent_results)
      and job.id is null
  ),
  0,
  'no concurrent session is stranded without a job'
);

-- Delete every session this file committed before rewinding the counter, so a
-- later file cannot be handed a number that is still in use.
delete from public.sessions
where id in (select session_id from first_result)
   or id in (select session_id from selected_result)
   or id in (select session_id from concurrent_results);

update internal.workspace_issue_counters
set last_issue_number = (select last_issue_number from test_baseline),
    updated_at = now()
where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001';

select * from finish();

commit;
