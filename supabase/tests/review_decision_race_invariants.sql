-- Two people decide on the same artifact version at the same moment. The first decision must
-- commit to be visible to the second, so the fixture workspace is committed through dblink and
-- deleted at the end.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();

create function pg_temp.rri_id(slot integer) returns uuid language sql immutable as $$
  select ('8707ce9b-0002-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.remote(connection text, query text) returns text language plpgsql as $$
declare answer text;
begin
  select result into answer from extensions.dblink(connection, query) remote(result text);
  return answer;
end;
$$;
do $$
declare connection text;
begin
  foreach connection in array array['rri_first', 'rri_second'] loop
    perform extensions.dblink_connect(connection, coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
      'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
    perform pg_temp.remote(connection, 'select set_config(''request.jwt.claim.role'', ''service_role'', false)');
  end loop;
end;
$$;
create function pg_temp.remove_fixture() returns void language sql as $$
  select extensions.dblink_exec('rri_first', format('delete from internal.bot_session_events where workspace_id = %L', pg_temp.rri_id(1)));
  select extensions.dblink_exec('rri_first', format('delete from public.workspaces where id = %L', pg_temp.rri_id(1)));
  select extensions.dblink_exec('rri_first', format('delete from auth.users where id = %L', pg_temp.rri_id(2)));
$$;
select pg_temp.remove_fixture();
-- The connection reservation keeps the queue from claiming the jobs that the decisions create.
select extensions.dblink_exec('rri_first', format($fixture$
  insert into auth.users(id, email) values (%2$L, 'review-race@example.test');
  insert into public.workspaces(id, slug, name) values (%1$L, 'review-race-invariants', 'Review race');
  insert into public.workspace_members(id, workspace_id, user_id, kind, role) values (%3$L, %1$L, %2$L, 'human', 'owner');
  insert into public.workspace_sandbox_connection_mutations(workspace_id, provider, expires_at)
  select %1$L, provider, now() + interval '1 hour' from unnest(array['vercel', 'e2b', 'daytona']) provider;
  insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
  select %4$L, workspace_id, id, 'Race', true from public.factories where workspace_id = %1$L and is_default;
  insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
  select ('8707ce9b-0002-4000-8000-' || lpad((10 + slot)::text, 12, '0'))::uuid, %4$L, %1$L, slot, 'stage-' || slot, 'Stage', 'Prompt'
  from generate_series(1, 2) slot
$fixture$, pg_temp.rri_id(1), pg_temp.rri_id(2), pg_temp.rri_id(3), pg_temp.rri_id(4)));

-- A committed session whose first selected stage awaits review; with one stage, approval is final.
create function pg_temp.session_in_review(stages integer) returns uuid language plpgsql as $$
declare target uuid;
begin
  target := pg_temp.remote('rri_first', format('select session_id::text from public.create_session_with_first_job(%L, %L, ''Race'',
    ''Generated'', ''codex'', ''gpt-5.5'', selected_pipeline_id => %L, selected_stage_ids => %L)', pg_temp.rri_id(1), pg_temp.rri_id(3),
    pg_temp.rri_id(4), (select array_agg(pg_temp.rri_id(10 + slot)) from generate_series(1, stages) slot)));
  perform extensions.dblink_exec('rri_first', format($review$
    begin;
    set local session_replication_role = replica;
    update public.agent_runs set status = 'success', attempt_count = 1 where session_id = %1$L;
    update public.agent_jobs set status = 'success', attempt_count = 1 where session_id = %1$L;
    set local session_replication_role = origin;
    insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
    select md5(id::text)::uuid, workspace_id, id, current_stage_id, 'stage-1', 1, '"Generated artifact"' from public.sessions where id = %1$L;
    update public.sessions set phase_status = 'awaiting_review', current_artifact_version = 1, current_artifact_id = md5(id::text)::uuid
    where id = %1$L;
    commit
  $review$, target));
  return target;
end;
$$;
-- The decision as each reviewer's page sends it: with the identity of the version it displayed.
create function pg_temp.decision(kind text, target uuid) returns text language sql as $$
  select pg_temp.remote('rri_first', format(case when kind = 'approve' then
    'select format(''select count(*)::text from public.approve_session_stage(%%L, %%L, %%L, %%L, %%L, %%L, ''''codex'''', ''''gpt-5.5'''', ''''project'''', %%L)'',
      id, workspace_id, current_stage_id, current_artifact_id, current_artifact_version, %2$L, artifact_review_revision) from public.sessions where id = %1$L'
    else
    'select format(''select count(*)::text from public.submit_session_follow_up_once(%%L, %%L, %%L, %%L, %%L, %%L, ''''Please change it'''', %%L, %%L,
        null, ''''codex'''', ''''gpt-5.5'''', ''''project'''', %%L)'',
      id, workspace_id, factory_id, current_artifact_version, current_stage_id, current_artifact_id,
      case when %3$L then artifact_review_revision end, case when %3$L then gen_random_uuid() end, %2$L) from public.sessions where id = %1$L'
    end, target, pg_temp.rri_id(3), kind = 'reject with receipt'))
$$;
create function pg_temp.recorded(connection text, target uuid) returns text language sql as $$
  select pg_temp.remote(connection, format('select format(''%%s at %%s, %%s rejections, %%s approvals, %%s feedback, work %%s'',
      phase_status, (select slug from public.pipeline_stages where id = current_stage_id), rejection_count,
      (select count(*) from public.session_phase_completions where session_id = %1$L),
      (select count(*) from public.session_artifact_feedback where session_id = %1$L),
      (select string_agg(job.stage_slug || '':'' || job.trigger_type || '':'' || run.status, '','' order by job.id) from public.agent_jobs job
        join public.agent_runs run on run.agent_job_id = job.id where job.session_id = %1$L and job.status in (''queued'', ''started'', ''running'')))
    from public.sessions where id = %1$L', target))
$$;
create temp table race(first text, second text, stages integer, waited boolean, first_rows integer, after_first text, second_rows integer, after_both text, refusal text);
do $$
declare shape record; target uuid; second_query text; second_pid integer; answer race; busy boolean;
begin
  second_pid := pg_temp.remote('rri_second', 'select pg_backend_pid()')::integer;
  for shape in select first, second, stages from unnest(array['approve', 'reject', 'reject with receipt']) first,
    unnest(array['approve', 'reject', 'reject with receipt']) second, generate_series(1, 2) stages loop
    answer := row(shape.first, shape.second, shape.stages, false, null, null, 0, null, null);
    target := pg_temp.session_in_review(shape.stages);
    second_query := pg_temp.decision(shape.second, target);
    perform extensions.dblink_exec('rri_first', 'begin');
    answer.first_rows := pg_temp.remote('rri_first', pg_temp.decision(shape.first, target));
    answer.after_first := pg_temp.recorded('rri_first', target);
    perform extensions.dblink_send_query('rri_second', second_query);
    -- Let the second decision run until it finishes or waits for the uncommitted first one.
    for poll in 1..500 loop
      answer.waited := exists (select 1 from pg_catalog.pg_locks where pid = second_pid and not granted);
      busy := extensions.dblink_is_busy('rri_second') = 1;
      exit when answer.waited or not busy;
      perform pg_catalog.pg_sleep(0.01);
    end loop;
    perform extensions.dblink_exec('rri_first', 'commit');
    begin
      select result into answer.second_rows from extensions.dblink_get_result('rri_second') remote(result integer);
      perform * from extensions.dblink_get_result('rri_second') remote(result text);
    exception when others then
      answer.refusal := sqlstate || ' ' || sqlerrm;
      perform * from extensions.dblink_get_result('rri_second', false) remote(result text);
    end;
    answer.after_both := pg_temp.recorded('rri_first', target);
    insert into race select answer.*;
  end loop;
exception when others then
  insert into race(refusal) values ('fixture: ' || sqlerrm);
end;
$$;

-- Fix: 8707ce9b (#408)
select is_empty($$select first, second, stages, after_first, after_both from race where after_both is distinct from after_first$$,
  'when two decisions on one artifact version race, the second never changes what the first recorded');
select is_empty($$select * from race where not coalesce(waited and first_rows = 1 and second_rows = 0
    and after_first ~ case when first = 'approve' then ' 0 rejections, 1 approvals, 0 feedback' else 'rejected at stage-1, 1 rejections, 0 approvals, 1 feedback' end, false)$$,
  'in every race the first decision took effect and the second waited for it, then was refused');

do $$ begin perform extensions.dblink_exec('rri_first', 'rollback'); exception when others then null; end; $$;
select pg_temp.remove_fixture();
select extensions.dblink_disconnect('rri_first'), extensions.dblink_disconnect('rri_second');
select * from finish();
rollback;
