-- A rejection's writes, checked over generated sessions, the work that can still be open when a
-- person rejects, and every point where a write can fail. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
-- Fails the row write whose number is in wallie.fail_write; 0 lets every write through.
create temp sequence row_write;
create function pg_temp.fail_one_write() returns trigger language plpgsql as $$
begin
  if nextval('pg_temp.row_write') = current_setting('wallie.fail_write')::bigint then raise exception 'Injected write failure'; end if;
  return coalesce(new, old);
end;
$$;
create function pg_temp.fail_write(number integer) returns void language sql as $$
  select setval('pg_temp.row_write', 1, false), set_config('wallie.fail_write', number::text, true)
$$;
select pg_temp.fail_write(0);
set local "request.jwt.claim.role" = 'service_role';
-- Take the shared locks all at once or not at all, so that a test running beside this one cannot deadlock it.
do $$
declare tables text[] := array['public.sessions', 'public.agent_jobs', 'public.agent_runs', 'public.session_artifact_feedback',
  'public.artifact_feedback_batches', 'public.artifact_feedback_batch_jobs', 'public.session_conversations', 'public.session_conversation_messages',
  'internal.session_conversation_message_receipts', 'internal.session_mutation_receipts', 'internal.factory_outcome_observations',
  'internal.factory_flow_projection_dirty_sessions']; tab text;
begin
  perform set_config('lock_timeout', '100ms', true);
  loop
    begin
      perform public.set_git_continuity_release(true, revision, 'Review decision fixture') from public.get_git_continuity_release_state() where not enabled;
      execute format('lock table %s in share row exclusive mode', array_to_string(tables, ', '));
      exit;
    exception when lock_not_available then perform pg_catalog.pg_sleep(0.02 + random() / 10);
    end;
  end loop;
  perform set_config('lock_timeout', '0', true);
  foreach tab in array tables loop
    execute format('create trigger fail_one_write before insert or update or delete on %s for each row execute function pg_temp.fail_one_write()', tab);
  end loop;
end;
$$;

create function pg_temp.rdi_id(slot integer) returns uuid language sql immutable as $$
  select ('8707ce9b-0001-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values (pg_temp.rdi_id(1), 'review-decisions@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.rdi_id(2), 'review-decisions', 'Review decisions');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.rdi_id(3), pg_temp.rdi_id(2), pg_temp.rdi_id(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.rdi_id(4), workspace_id, id, 'Review', true from public.factories where workspace_id = pg_temp.rdi_id(2) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select pg_temp.rdi_id(10 + slot), pg_temp.rdi_id(4), pg_temp.rdi_id(2), slot, 'stage-' || slot, 'Stage ' || slot, 'Prompt'
from generate_series(1, 2) slot;

-- A session awaiting review of its nth version, with this work still open on it.
create function pg_temp.session_in_review(open_work text, versions integer) returns uuid language plpgsql as $$
declare target uuid; job public.agent_jobs; run uuid; session public.sessions;
begin
  select session_id into strict target from public.create_session_with_first_job(pg_temp.rdi_id(2), pg_temp.rdi_id(3),
    'Review ' || open_work, 'Generated', 'codex', 'gpt-5.5', selected_pipeline_id => pg_temp.rdi_id(4));
  for version in 1..versions loop
    update public.agent_jobs set status = 'running', attempt_count = attempt_count + 1, started_at = now(),
      git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
    where session_id = target and status = 'queued' returning * into strict job;
    select * into strict session from public.sessions where id = target;
    run := public.start_session_job_attempt(job.id, job.attempt_count, session.current_stage_id,
      session.current_artifact_version, 'codex', 'gpt-5.5', 'project');
    if not public.publish_session_job_attempt(job.id, job.attempt_count, run, session.current_artifact_version, 'Version ' || version) then
      raise exception 'The fixture did not publish';
    end if;
    if version < versions or open_work in ('none', 'queued rerun') then
      perform public.complete_session_job_attempt(job.id, job.attempt_count, run);
    end if;
    if version < versions then perform pg_temp.reject(target, 'Earlier feedback', false); end if;
  end loop;
  if open_work = 'queued rerun' then
    perform public.enqueue_session_job_with_run(target, pg_temp.rdi_id(2), session.current_stage_id, pg_temp.rdi_id(3),
      'manual_retry', 'codex', 'gpt-5.5', 'project');
  end if;
  return target;
end;
$$;
create function pg_temp.reject(target uuid, feedback text, keyed boolean) returns bigint language sql as $$
  select count(*) from public.sessions session cross join lateral public.submit_session_follow_up_once(session.id,
    session.workspace_id, session.factory_id, session.current_artifact_version, session.current_stage_id,
    session.current_artifact_id, feedback, case when keyed then session.artifact_review_revision end,
    case when keyed then gen_random_uuid() end, null, 'codex', 'gpt-5.5', 'project', pg_temp.rdi_id(3)) rejected
  where session.id = target
$$;
create function pg_temp.stored(target uuid) returns jsonb language sql as $$
  select jsonb_build_object(
    'session', (select to_jsonb(r) - 'updated_at' from public.sessions r where id = target),
    'jobs', (select jsonb_agg(to_jsonb(r) - 'updated_at' order by id) from public.agent_jobs r where session_id = target),
    'runs', (select jsonb_agg(to_jsonb(r) - 'updated_at' order by id) from public.agent_runs r where session_id = target),
    'feedback', (select jsonb_agg(to_jsonb(r) - 'updated_at' order by id) from public.session_artifact_feedback r where session_id = target),
    'batches', (select jsonb_agg(to_jsonb(r) order by id) from public.artifact_feedback_batches r where session_id = target),
    'batch jobs', (select jsonb_agg(to_jsonb(r) order by job_id) from public.artifact_feedback_batch_jobs r where session_id = target),
    'conversation', (select to_jsonb(r) from public.session_conversations r where session_id = target),
    'messages', (select jsonb_agg(to_jsonb(r) order by sequence) from public.session_conversation_messages r where session_id = target),
    'message receipts', (select jsonb_agg(to_jsonb(r) order by receipt_key) from internal.session_conversation_message_receipts r where session_id = target),
    'receipts', (select jsonb_agg(to_jsonb(r) order by id) from internal.session_mutation_receipts r where session_id = target))
$$;

create temp table rejection(open_work text, versions integer, keyed boolean, failed_write integer, problem text);
do $$
declare shape record; write integer; target uuid; before jsonb; reviewed public.sessions; after public.sessions; accepted bigint; problem text;
begin
  for shape in select open_work, versions, keyed from unnest(array['none', 'uncompleted job', 'queued rerun']) open_work,
    generate_series(1, 3) versions, unnest(array[true, false]) keyed loop
    target := pg_temp.session_in_review(shape.open_work, shape.versions);
    select * into strict reviewed from public.sessions where id = target;
    if reviewed.phase_status <> 'awaiting_review' then raise exception 'The fixture is not in review'; end if;
    before := pg_temp.stored(target);
    for write in 1..100 loop
      accepted := 0;
      problem := null;
      perform pg_temp.fail_write(write);
      begin
        accepted := pg_temp.reject(target, 'Please change it', shape.keyed);
      exception when others then
        if sqlerrm <> 'Injected write failure' then problem := sqlerrm; end if;
      end;
      perform pg_temp.fail_write(0);
      if accepted = 0 then
        if pg_temp.stored(target) is distinct from before then
          select * into after from public.sessions where id = target;
          problem := format('failed, yet the count went from %s to %s in phase %s', reviewed.rejection_count, after.rejection_count, after.phase_status);
        end if;
      else
        select * into after from public.sessions where id = target;
        if (after.phase_status::text, after.rejection_count, after.current_stage_id, after.current_artifact_version)
            is distinct from ('rejected', reviewed.rejection_count + 1, reviewed.current_stage_id, reviewed.current_artifact_version) then
          problem := 'accepted, but the session is not rejected once';
        elsif not exists (select 1 from public.session_artifact_feedback feedback where feedback.session_id = target
            and (feedback.stage_id, feedback.target_version) = (reviewed.current_stage_id, reviewed.current_artifact_version)
            and strpos(feedback.feedback_text, 'Please change it') > 0) then
          problem := 'accepted without its feedback';
        elsif (select array_agg(job.status || '/' || run.status) from public.agent_jobs job
            left join public.agent_runs run on run.agent_job_id = job.id and run.status in ('queued', 'started', 'running')
            where job.session_id = target and job.status in ('queued', 'started', 'running')) is distinct from array['queued/queued'] then
          problem := 'accepted without exactly one queued job and run';
        end if;
      end if;
      insert into rejection values (shape.open_work, shape.versions, shape.keyed, write, problem);
      exit when accepted > 0 or problem is not null;
    end loop;
  end loop;
exception when others then
  insert into rejection(problem) values ('fixture: ' || sqlerrm);
end;
$$;

-- Fix: 8707ce9b (#408)
select is_empty($$select * from rejection where problem is not null order by keyed, failed_write$$,
  'a rejection stores its feedback, count, phase, job and run together or changes nothing, whichever write fails');
select ok((select count(*) >= 100 from rejection), 'the rejections were tried with many failure points');

select * from finish();
rollback;
