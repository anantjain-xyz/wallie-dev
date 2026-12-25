-- What the lifecycle triggers refuse when a writer bypasses the lifecycle functions.
-- All fixtures roll back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.lc_id(slot integer) returns uuid language sql immutable as $$
  select ('07e4b50d-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into public.sessions(id, workspace_id, number, title, prompt_md, creator_member_id, pipeline_id, current_stage_id)
select pg_temp.lc_id(slot), stage.workspace_id, 97004000 + slot, 'Lifecycle invariant ' || slot, 'Fixture.',
  'c1b2c3d4-0001-4000-8000-000000000001', stage.pipeline_id, stage.id
from generate_series(1, 3) slot
cross join (select stage.* from public.pipeline_stages stage join public.pipelines pipeline on pipeline.id = stage.pipeline_id
  where stage.workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001' and pipeline.is_default
  order by stage.position limit 1) stage;

create temp table job_attempt_move as
select row_number() over ()::integer as slot, 'agent_jobs' as table_name, source::text as from_status, target::text as to_status,
  from_attempt, to_attempt, null::text as outcome
from unnest(enum_range(null::public.agent_job_status)) source cross join unnest(enum_range(null::public.agent_job_status)) target
cross join generate_series(0, 3) from_attempt cross join generate_series(0, 3) to_attempt
union all
select 1000 + row_number() over ()::integer, 'agent_runs', source::text, target::text, 1, 1, null
from unnest(enum_range(null::public.agent_run_status)) source cross join unnest(enum_range(null::public.agent_run_status)) target;

-- Every pair of statuses and attempt counts is tried on one job row and one run row, each put in
-- its starting state with triggers off and rolled back afterwards.
insert into public.agent_jobs(id, workspace_id, session_id, stage_id, stage_slug, stage_name, trigger_type,
  status, attempt_count, git_continuity_release_revision)
select pg_temp.lc_id(100), session.workspace_id, session.id, stage.id, stage.slug, stage.name, 'assignment', 'queued', 0,
  (select revision from public.get_git_continuity_release_state())
from public.sessions session join public.pipeline_stages stage on stage.id = session.current_stage_id
where session.id = pg_temp.lc_id(1);
insert into public.agent_runs(id, workspace_id, session_id, agent_job_id, stage_id, stage_slug, stage_name,
  model_provider, model_name, run_type, status, attempt_count)
select pg_temp.lc_id(200), job.workspace_id, job.session_id, job.id, job.stage_id, job.stage_slug, job.stage_name,
  'codex', 'gpt-5.5', 'project', 'queued', 1 from public.agent_jobs job where job.id = pg_temp.lc_id(100);
do $$
declare move record; result text; row_id uuid;
begin
  for move in select * from job_attempt_move loop
    row_id := pg_temp.lc_id(case move.table_name when 'agent_jobs' then 100 else 200 end);
    begin
      set local session_replication_role = replica;
      execute format('update public.%I set status = %L, attempt_count = %L where id = %L',
        move.table_name, move.from_status, move.from_attempt, row_id);
      set local session_replication_role = origin;
      begin
        execute format('update public.%I set status = %L, attempt_count = %L where id = %L',
          move.table_name, move.to_status, move.to_attempt, row_id);
        result := 'accepted';
      exception when check_violation then
        result := 'refused';
      end;
      raise exception using errcode = 'P0099';
    exception when sqlstate 'P0099' then null;
    end;
    update job_attempt_move set outcome = result where slot = move.slot;
  end loop;
end;
$$;

-- Fix: 07e4b50d (#1169)
select is_empty($$
  select table_name, from_status, to_status, from_attempt, to_attempt, outcome from job_attempt_move
  where from_attempt <= to_attempt and outcome is distinct from case
    when from_status = to_status or from_status in ('queued', 'started', 'running')
      or (table_name, from_status, to_status) = ('agent_jobs', 'canceled', 'queued') then 'accepted' else 'refused' end
$$, 'a finished job or run never changes status, except that a canceled job can be queued again');

-- Fix: 07e4b50d (#1169)
select is_empty($$
  select from_status, to_status, from_attempt, to_attempt, outcome from job_attempt_move
  where table_name = 'agent_jobs' and to_attempt < from_attempt and outcome is distinct from 'refused'
$$, 'no job update lowers attempt_count, whatever the statuses');

-- Fix: 07e4b50d (#1169)
-- Every write is tried from every status, with and without the artifact, as an insert and as an update.
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
select pg_temp.lc_id(300), session.workspace_id, session.id, stage.id, stage.slug, 1, to_jsonb('# Fixture'::text)
from public.sessions session join public.pipeline_stages stage on stage.id = session.current_stage_id
where session.id = pg_temp.lc_id(2);
create temp table review_write as
select row_number() over ()::integer as slot, source.status as from_status, had_artifact, target.status as to_status, has_artifact,
  null::text as outcome
from (select unnest(enum_range(null::public.pipeline_phase_status)) as status union all select null) source
cross join unnest(array[true, false]) had_artifact
cross join unnest(enum_range(null::public.pipeline_phase_status)) target(status)
cross join unnest(array[true, false]) has_artifact
where not (source.status is null and had_artifact)
  and not coalesce(source.status = 'awaiting_review' and not had_artifact, false);
do $$
declare attempt record; result text;
begin
  for attempt in select * from review_write loop
    begin
      if attempt.from_status is not null then
        set local session_replication_role = replica;
        update public.sessions set phase_status = attempt.from_status,
          current_artifact_id = case when attempt.had_artifact then pg_temp.lc_id(300) end where id = pg_temp.lc_id(2);
        set local session_replication_role = origin;
      end if;
      begin
        if attempt.from_status is null then
          insert into public.sessions(id, workspace_id, number, title, prompt_md, creator_member_id, pipeline_id,
            current_stage_id, phase_status, current_artifact_id)
          select pg_temp.lc_id(4), workspace_id, 97004099, title, prompt_md, creator_member_id, pipeline_id,
            current_stage_id, attempt.to_status, case when attempt.has_artifact then pg_temp.lc_id(300) end
          from public.sessions where id = pg_temp.lc_id(2);
        else
          update public.sessions set phase_status = attempt.to_status,
            current_artifact_id = case when attempt.has_artifact then pg_temp.lc_id(300) end where id = pg_temp.lc_id(2);
        end if;
        result := 'accepted';
      exception when others then
        result := sqlerrm;
      end;
      raise exception using errcode = 'P0099';
    exception when sqlstate 'P0099' then null;
    end;
    update review_write set outcome = result where slot = attempt.slot;
  end loop;
end;
$$;
select is_empty($$
  select from_status, had_artifact, to_status, has_artifact, outcome from review_write
  where outcome is distinct from case when to_status = 'awaiting_review' and not has_artifact
    then 'A session in awaiting_review must name its current artifact.' else 'accepted' end
$$, 'no insert or update puts a session in review without an artifact, or takes the artifact away');

-- Fix: 07e4b50d (#1169)
select is_empty(
  $$select id, title from public.sessions where phase_status = 'awaiting_review' and current_artifact_id is null$$,
  'no session in the seeded database waits for review without an artifact');

-- Fix: 07e4b50d (#1169)
-- Limits 0-6 and no pinned policy (null), with counts up to three past the limit, written by an insert and by an update.
insert into public.execution_policy_revisions(id, workspace_id, revision, requirements, created_by)
select pg_temp.lc_id(400 + slot), 'b1b2c3d4-0001-4000-8000-000000000001', 97000 + slot,
  jsonb_build_object('version', 1, 'maxRepairAttempts', slot, 'maxExecutionMs', 3600000,
    'maxTotalTokens', null, 'maxCostUsd', null), 'a1b2c3d4-0001-4000-8000-000000000001'
from generate_series(0, 6) slot;
create temp table repair_write as
select row_number() over ()::integer as slot, nullif(limit_slot, 7) as repair_limit, limit_slot, attempts, by_insert,
  null::text as outcome
from generate_series(0, 7) limit_slot cross join generate_series(0, 9) attempts cross join unnest(array[true, false]) by_insert;
do $$
declare attempt record; result text;
begin
  for attempt in select * from repair_write loop
    begin
      begin
        insert into public.sessions(id, workspace_id, number, title, prompt_md, creator_member_id, pipeline_id,
          current_stage_id, execution_policy_revision_id, execution_repair_attempts)
        select pg_temp.lc_id(5), workspace_id, 97004098, title, prompt_md, creator_member_id, pipeline_id, current_stage_id,
          pg_temp.lc_id(400 + attempt.repair_limit), case when attempt.by_insert then attempt.attempts else 0 end
        from public.sessions where id = pg_temp.lc_id(3);
        if not attempt.by_insert then
          update public.sessions set execution_repair_attempts = attempt.attempts where id = pg_temp.lc_id(5);
        end if;
        result := 'accepted';
      exception when check_violation then
        result := 'refused';
      end;
      raise exception using errcode = 'P0099';
    exception when sqlstate 'P0099' then null;
    end;
    update repair_write set outcome = result where slot = attempt.slot;
  end loop;
end;
$$;
select is_empty($$
  select repair_limit, attempts, by_insert, outcome from repair_write
  where outcome is distinct from case when attempts <= coalesce(repair_limit, attempts) then 'accepted' else 'refused' end
$$, 'a session''s repair attempts never exceed the limit in its pinned execution policy');

select * from finish();
rollback;
