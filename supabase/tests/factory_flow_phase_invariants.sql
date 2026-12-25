-- Where the time of a session goes in Analytics, and which reviews it counts as waiting.
-- All fixtures roll back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.fp_id(slot integer) returns uuid language sql immutable as $$
  select ('9140d2c4-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values (pg_temp.fp_id(1), 'flow-phase-owner@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.fp_id(4), 'flow-phase-invariants', 'Flow phases');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.fp_id(11), pg_temp.fp_id(4), pg_temp.fp_id(1), 'human', 'owner');
create temp table scope as select id as factory_id from public.factories where workspace_id = pg_temp.fp_id(4) and is_default;
grant select on scope to authenticated;
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.fp_id(20), pg_temp.fp_id(4), factory_id, 'Flow phases', true from scope;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
values (pg_temp.fp_id(21), pg_temp.fp_id(20), pg_temp.fp_id(4), 1, 'plan', 'Plan', 'Plan.'),
  (pg_temp.fp_id(22), pg_temp.fp_id(20), pg_temp.fp_id(4), 2, 'build', 'Build', 'Build.');

-- Each session walks through jobs, failures, reviews and clarifications with generated waits, some
-- of them zero. Steps the server writes in one transaction share a timestamp. No job is canceled alone.
insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id, current_stage_id, created_at)
select pg_temp.fp_id(1000 + slot), pg_temp.fp_id(4), factory_id, 1000 + slot, 'Flow ' || slot, pg_temp.fp_id(11),
  pg_temp.fp_id(20), pg_temp.fp_id(21), date_trunc('minute', now()) - interval '1 day'
from generate_series(1, 60) slot cross join scope;
create temp table lived(slot integer, phase text, minutes integer);
create function pg_temp.roll(slot integer, step integer, sides integer) returns integer language sql immutable as $$
  select (('x' || substr(md5(slot || '/' || step), 1, 7))::bit(28)::integer) % sides
$$;
create function pg_temp.happen(slot integer, at integer, event text, p_job uuid default null, p_run uuid default null,
  p_artifact uuid default null, p_status text default null, p_key text default null) returns void language sql as $$
  select internal.record_factory_outcome_observation(session.workspace_id, session.factory_id, event, 'flow_fixture',
    coalesce(p_key, gen_random_uuid()::text), session.created_at + at * interval '1 minute', p_session_id => session.id,
    p_job_id => p_job, p_run_id => p_run, p_attempt_count => case when p_job is not null then 1 end,
    p_stage_id => session.current_stage_id, p_artifact_id => p_artifact, p_status => p_status)
  from public.sessions session where session.id = pg_temp.fp_id(1000 + slot)
$$;
do $$
declare job uuid; run uuid; artifact uuid; question text; at integer; wait integer; step integer; ending integer;
begin
  for slot in 1..60 loop
    at := 0; step := 0;
    wait := pg_temp.roll(slot, 1, 3);
    insert into lived values (slot, 'queued', wait); at := at + wait;
    for round in 1..(2 + pg_temp.roll(slot, 2, 4)) loop
      step := round * 100;
      job := gen_random_uuid(); run := gen_random_uuid(); artifact := gen_random_uuid(); question := gen_random_uuid()::text;
      ending := pg_temp.roll(slot, step, 4);
      perform pg_temp.happen(slot, at, 'job.queued', job, p_status => 'queued');
      wait := 1 + pg_temp.roll(slot, step + 1, 3); insert into lived values (slot, 'queued', wait); at := at + wait;
      perform pg_temp.happen(slot, at, 'run.started', job, run, p_status => 'running');
      wait := 1 + pg_temp.roll(slot, step + 2, 4); insert into lived values (slot, 'active', wait); at := at + wait;
      if ending = 0 then
        perform pg_temp.happen(slot, at, 'run.finished', job, run, p_status => 'error'),
          pg_temp.happen(slot, at, 'job.finished', job, p_status => 'error');
        wait := pg_temp.roll(slot, step + 3, 5); insert into lived values (slot, 'failed', wait); at := at + wait;
        continue;
      end if;
      if pg_temp.roll(slot, step + 4, 4) = 0 then
        perform pg_temp.happen(slot, at, 'review.ready', job, run, artifact, 'awaiting_review');
        insert into lived values (slot, 'active', 1); at := at + 1;
        perform pg_temp.happen(slot, at, 'run.finished', job, run, p_status => 'success');
      else
        perform pg_temp.happen(slot, at, 'run.finished', job, run, p_status => 'success');
        wait := pg_temp.roll(slot, step + 5, 3); insert into lived values (slot, 'active', wait); at := at + wait;
        perform pg_temp.happen(slot, at, 'review.ready', job, run, artifact, 'awaiting_review');
      end if;
      wait := 1 + pg_temp.roll(slot, step + 6, 3); insert into lived values (slot, 'review', wait); at := at + wait;
      if ending = 1 then
        perform pg_temp.happen(slot, at, 'review.clarification_requested', job, run, artifact, p_key => question);
        wait := 1 + pg_temp.roll(slot, step + 7, 3); insert into lived values (slot, 'blocked', wait); at := at + wait;
        perform pg_temp.happen(slot, at, 'review.clarification_answered', job, run, artifact, p_key => question);
        wait := 1; insert into lived values (slot, 'review', wait); at := at + wait;
      end if;
      perform pg_temp.happen(slot, at, case when ending = 2 then 'review.changes_requested' else 'review.approved' end,
        p_artifact => artifact, p_status => 'in_progress');
    end loop;
    perform pg_temp.happen(slot, at, 'session.canceled', job, run, p_status => 'canceled');
  end loop;
  perform internal.rebuild_factory_flow_session(session.workspace_id, session.factory_id, session.id, now())
  from public.sessions session where session.workspace_id = pg_temp.fp_id(4);
end;
$$;

-- Fix: 9140d2c4 (#1198)
select is_empty($$
  select slot, phase, projected.minutes as projected, expected.minutes as lived
  from (select slot, phase, sum(minutes) as minutes from lived group by slot, phase having sum(minutes) > 0) expected
  full join (
    select session.number - 1000 as slot, segment.phase,
      sum(extract(epoch from segment.ended_at - segment.started_at)) / 60 as minutes
    from internal.factory_flow_projection_segments segment join public.sessions session on session.id = segment.session_id
    where segment.workspace_id = pg_temp.fp_id(4) group by 1, 2
  ) projected using (slot, phase)
  where projected.minutes is distinct from expected.minutes
$$, 'every minute from request to finish is in the phase the session was in, never unknown');

-- Reviews that end every way the product ends them, or come back, on 24 sessions of a stage the reader may approve.
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.fp_id(30), pg_temp.fp_id(4), 91400001, 'https://github.test/installations/91400001', 91400, 'Organization',
  'flow-phase', '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name, private,
  html_url, default_branch)
select pg_temp.fp_id(31), pg_temp.fp_id(4), factory_id, pg_temp.fp_id(30), 914001, 'flow-phase', 'fixture/flow-phase', true,
  'https://github.test/fixture/flow-phase', 'main' from scope;
insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id, current_stage_id,
  linear_issue_id, github_repository_id)
select pg_temp.fp_id(2000 + slot), pg_temp.fp_id(4), factory_id, 2000 + slot, 'Review ' || slot, pg_temp.fp_id(11),
  pg_temp.fp_id(20), pg_temp.fp_id(21), 'FLOW-' || slot, pg_temp.fp_id(31) from generate_series(1, 24) slot cross join scope;
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
select pg_temp.fp_id(2000 + slot), pg_temp.fp_id(4), stage from generate_series(1, 24) slot
cross join unnest(array[pg_temp.fp_id(21), pg_temp.fp_id(22)]) stage on conflict do nothing;

create function pg_temp.publish_review(target uuid) returns void language plpgsql as $$
declare session public.sessions; artifact uuid := gen_random_uuid(); next_version integer;
begin
  perform public.cancel_session_job_attempts(target, pg_temp.fp_id(4), 'Replaced by a published review.');
  update public.sessions set archived_at = null where id = target and archived_at is not null;
  select * into session from public.sessions where id = target;
  select coalesce(max(version), 0) + 1 into next_version from public.session_artifacts
  where session_id = target and stage_id = session.current_stage_id;
  insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
  select artifact, session.workspace_id, target, stage.id, stage.slug, next_version, to_jsonb('Artifact'::text)
  from public.pipeline_stages stage where stage.id = session.current_stage_id;
  update public.sessions set phase_status = 'awaiting_review', current_artifact_id = artifact,
    current_artifact_version = next_version where id = target;
  perform internal.record_factory_outcome_observation(session.workspace_id, session.factory_id, 'review.ready', 'artifact',
    artifact::text, now(), p_session_id => target, p_stage_id => session.current_stage_id, p_artifact_id => artifact,
    p_status => 'awaiting_review');
end;
$$;
create function pg_temp.end_review(target uuid, action text, step integer) returns void language plpgsql as $$
declare session public.sessions; outcome text;
begin
  select * into session from public.sessions where id = target;
  if action = 'archive' then
    perform public.archive_session_job_attempts(target, session.workspace_id, 'Archived by a member.');
  elsif action in ('Done', 'Canceled', 'Rework') then
    select applied.outcome into outcome from public.workspace_linear_routing config
    cross join lateral public.apply_linear_session_transition(target, session.workspace_id, session.linear_issue_id,
      session.updated_at, config.updated_at, 'span-' || step, now() + step * interval '1 second', 'state-' || action,
      now() + step * interval '1 second', action, 'codex', 'gpt-5.5', 'project') applied
    where config.workspace_id = session.workspace_id;
    if outcome not in ('completed', 'archived', 'routed') then raise exception 'Linear % was %', action, outcome; end if;
  elsif action = 'approve' then
    perform public.approve_session_stage(target, session.workspace_id, session.current_stage_id, session.current_artifact_id,
      session.current_artifact_version, pg_temp.fp_id(11), 'codex', 'gpt-5.5', 'project', session.artifact_review_revision);
  elsif action = 'request changes' then
    perform public.reject_session_stage(target, session.workspace_id, session.current_artifact_version, 'Try again.', 'codex',
      'gpt-5.5', session.current_stage_id, session.current_artifact_id, 'project', pg_temp.fp_id(11));
  elsif action = 'rerun, then cancel' then
    update public.sessions set phase_status = 'in_progress' where id = target;
    insert into public.agent_jobs(workspace_id, session_id, stage_id, trigger_type, status, attempt_count, started_at)
    values (session.workspace_id, target, session.current_stage_id, 'manual_retry', 'running', 1, now());
    perform public.cancel_session_job_attempts(target, session.workspace_id, 'Canceled by a member.');
  elsif action = 'replace the artifact' then
    perform pg_temp.publish_review(target);
  end if;
end;
$$;
create temp table review_count(step integer, action text, analytics integer, inbox integer, live integer);
do $$
declare target uuid; chosen text; analytics integer; inbox integer; factory uuid := (select factory_id from scope); live integer;
begin
  for step in 1..120 loop
    target := pg_temp.fp_id(2001 + step % 24);
    if exists (select 1 from public.sessions where id = target and phase_status = 'awaiting_review' and archived_at is null) then
      chosen := (array['archive', 'Done', 'Canceled', 'Rework', 'approve', 'request changes', 'rerun, then cancel',
        'replace the artifact'])[1 + (step + step / 24) % 8];
      perform pg_temp.end_review(target, chosen, step);
    else
      chosen := 'publish a review';
      perform pg_temp.publish_review(target);
    end if;
    perform internal.rebuild_factory_flow_session(pg_temp.fp_id(4), factory, target, now());
    select count(*) into live from public.sessions session
    where session.workspace_id = pg_temp.fp_id(4) and session.phase_status = 'awaiting_review' and session.archived_at is null;
    perform set_config('request.jwt.claim.sub', pg_temp.fp_id(1)::text, true),
      set_config('request.jwt.claim.role', 'authenticated', true), set_config('role', 'authenticated', true);
    analytics := public.get_factory_flow_summary(pg_temp.fp_id(4), factory, now() - interval '1 hour', now() + interval '1 hour')
      #>> '{coverage,openRequests,review}';
    inbox := public.get_factory_inbox(pg_temp.fp_id(4), factory) #>> '{counts,review}';
    perform set_config('role', 'postgres', true), set_config('request.jwt.claim.role', 'service_role', true);
    insert into review_count values (step, chosen, analytics, inbox, live);
  end loop;
end;
$$;

-- Fix: 9140d2c4 (#1198)
select is_empty($$
  select step, action, analytics, inbox, live from review_count
  where row(analytics, inbox) is distinct from row(live, live)
$$, 'after every way a review starts or ends, Analytics and the Inbox both count exactly the sessions in review');
select * from finish();
rollback;
