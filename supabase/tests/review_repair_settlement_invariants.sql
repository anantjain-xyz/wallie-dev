-- Which finished automatic repairs one settle call closes, over every mix of healthy, broken and still
-- running repairs. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.pick(seed text, size integer) returns integer language sql immutable as $$
  select (('x' || substr(md5(seed), 1, 7))::bit(28)::integer % size)
$$;
create function pg_temp.repair_id(kind integer, slot integer) returns uuid language sql immutable as $$
  select ('6e9a0000-' || lpad(kind::text, 4, '0') || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
-- A broken repair names a run without an attempt number, which its review message must carry.
create function pg_temp.add_repair(slot integer, kind text, phase text) returns void language sql as $$
  insert into public.sessions(id, workspace_id, factory_id, pipeline_id, current_stage_id, number, title, phase_status,
    current_artifact_id, current_artifact_version)
  select pg_temp.repair_id(1, slot), pipeline.workspace_id, pipeline.factory_id, pipeline.id, stage.id, 950000 + slot, 'Repair ' || slot,
    phase::public.pipeline_phase_status, pg_temp.repair_id(2, slot), 1
  from public.pipelines pipeline join public.pipeline_stages stage on stage.pipeline_id = pipeline.id and stage.slug = 'plan'
  where pipeline.id = 'd1b2c3d4-0001-4000-8000-000000000001';
  insert into public.session_artifacts(id, session_id, workspace_id, stage_id, stage_slug, version, artifact_json)
  select current_artifact_id, id, workspace_id, current_stage_id, 'plan', 1, '"Reviewed"'
  from public.sessions where id = pg_temp.repair_id(1, slot);
  insert into public.agent_jobs(id, workspace_id, session_id, trigger_type, status)
  select pg_temp.repair_id(3, slot), workspace_id, id, 'manual_run', case kind when 'running' then 'running' else 'error' end::public.agent_job_status
  from public.sessions where id = pg_temp.repair_id(1, slot);
  insert into public.agent_runs(id, workspace_id, agent_id, agent_prompt_revision_id, session_id, agent_job_id, attempt_count, run_type, model_provider, model_name, status)
  select pg_temp.repair_id(5, slot), workspace_id, gen_random_uuid(), gen_random_uuid(), id, pg_temp.repair_id(3, slot), case when kind <> 'broken' then 1 end, 'project', 'codex', 'fixture',
    case kind when 'running' then 'running' else 'error' end::public.agent_run_status
  from public.sessions where id = pg_temp.repair_id(1, slot);
  insert into public.session_review_repairs(id, workspace_id, session_id, artifact_id, stage_id, artifact_version, source_run_id,
    checkpoint_run_id, pr_epoch_id, pr_number, head_sha, observation_id, failed_checks, evidence, rendered_feedback_text, outcome,
    repair_number, job_id, run_id, created_at)
  select pg_temp.repair_id(4, slot), workspace_id, id, current_artifact_id, current_stage_id, 1, pg_temp.repair_id(5, slot), gen_random_uuid(),
    gen_random_uuid(), 1, repeat('a', 40), gen_random_uuid(), '[{"name":"CI"}]', '{}', 'Fix CI', 'started', 1, pg_temp.repair_id(3, slot),
    pg_temp.repair_id(5, slot), '2001-01-01'::timestamptz + make_interval(hours => slot)
  from public.sessions where id = pg_temp.repair_id(1, slot);
$$;

create temp table settle_case(kinds text[], phases text[], batch integer, expected integer[], settled integer[], returned integer, error text);
do $$
declare
  kinds text[]; phases text[]; batch integer; expected integer[]; settled integer[]; returned integer; error text;
begin
  set local client_min_messages = error;
  for kinds in select array[a, b, c, d] from unnest(array['healthy', 'broken', 'running']) a, unnest(array['healthy', 'broken', 'running']) b,
    unnest(array['healthy', 'broken', 'running']) c, unnest(array['healthy', 'broken', 'running']) d
  loop
    phases := array(select (array['in_progress', 'rejected', 'approved'])[1 + pg_temp.pick(kinds::text || slot, 3)] from generate_series(1, 4) slot);
    batch := (array[1, 2, 3, 4, 20])[1 + pg_temp.pick('batch' || kinds::text, 5)];
    -- An approved session needs no review, so its repair closes even when broken.
    select array_agg(slot order by slot) filter (where kinds[slot] <> 'broken' or phases[slot] = 'approved') into expected
    from (select slot from generate_series(1, 4) slot where kinds[slot] <> 'running' order by slot limit batch) taken;
    returned := null; error := null; settled := null;
    begin
      set local session_replication_role = replica;
      perform pg_temp.add_repair(slot, kinds[slot], phases[slot]) from generate_series(1, 4) slot;
      set local session_replication_role = origin;
      begin
        returned := public.settle_session_review_repairs(batch);
      exception when others then error := sqlerrm;
      end;
      select array_agg(slot order by slot) into settled from generate_series(1, 4) slot
      join public.session_review_repairs repair on repair.id = pg_temp.repair_id(4, slot) where repair.outcome <> 'started';
      raise exception 'undo' using errcode = 'P0U0U';
    exception when sqlstate 'P0U0U' then null;
    end;
    insert into settle_case values (kinds, phases, batch, coalesce(expected, '{}'), coalesce(settled, '{}'), returned, error);
  end loop;
end;
$$;

-- Fix: f6779748 (#1114)
select is_empty($$
  select * from settle_case where settled is distinct from expected or returned is distinct from cardinality(expected)
$$, 'one settle call closes every finished repair in its batch, whichever of the others fail');

select * from finish();
rollback;
