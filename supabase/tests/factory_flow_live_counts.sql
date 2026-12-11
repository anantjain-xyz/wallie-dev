begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- Analytics "sessions there now" counts read live session state. Archive,
-- Linear Done/Canceled/Rework and cancellation close no review interval in the
-- projection, so these counts must not come from its open phases.

create function pg_temp.live_id(slot integer) returns uuid language sql immutable as $$
  select ('59400000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.live_factory() returns uuid language sql stable as $$
  select id from public.factories where workspace_id = pg_temp.live_id(4) and is_default
$$;

do $$
declare batch jsonb;
begin
  for attempt in 1..20 loop
    batch := public.process_factory_flow_projection(50);
    if not (batch->>'hasMore')::boolean then return; end if;
  end loop;
  raise exception 'Could not drain the local seed projection queue.';
end;
$$;

insert into auth.users(id, email) values
  (pg_temp.live_id(1), 'flow-live-owner@example.test'),
  (pg_temp.live_id(2), 'flow-live-member@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.live_id(4), 'flow-live-counts', 'Live flow counts');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.live_id(11), pg_temp.live_id(4), pg_temp.live_id(1), 'human', 'owner'),
  (pg_temp.live_id(12), pg_temp.live_id(4), pg_temp.live_id(2), 'human', 'member');
select public.grant_factory_membership(pg_temp.live_id(4), pg_temp.live_factory(),
  pg_temp.live_id(1), pg_temp.live_id(12), 'member');

-- Only the owner may approve the first stage, so the member's Inbox is empty.
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
values (pg_temp.live_id(20), pg_temp.live_id(4), pg_temp.live_factory(), 'Live counts', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md,
  anyone_can_approve, approver_member_ids) values
  (pg_temp.live_id(21), pg_temp.live_id(20), pg_temp.live_id(4), 1, 'plan', 'Plan', 'Plan the change.',
    false, array[pg_temp.live_id(11)]),
  (pg_temp.live_id(22), pg_temp.live_id(20), pg_temp.live_id(4), 2, 'build', 'Build', 'Build the change.',
    false, array[pg_temp.live_id(11)]);
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.live_id(30), pg_temp.live_id(4), 59400001, 'https://github.test/installations/59400001',
  59400, 'Organization', 'flow-live', '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id,
  name, full_name, private, html_url, default_branch)
values (pg_temp.live_id(31), pg_temp.live_id(4), pg_temp.live_factory(), pg_temp.live_id(30), 594001,
  'flow-live', 'fixture/flow-live', true, 'https://github.test/fixture/flow-live', 'main');

-- Each session starts in review on the plan stage with a retained review.ready
-- observation, which opens a review interval in the projection.
create function pg_temp.review_session(p_slot integer) returns void language plpgsql as $$
begin
  insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id,
    current_stage_id, linear_issue_id, github_repository_id)
  values (pg_temp.live_id(p_slot), pg_temp.live_id(4), pg_temp.live_factory(), p_slot, 'Live session ' || p_slot,
    pg_temp.live_id(11), pg_temp.live_id(20), pg_temp.live_id(21), 'LIVE-' || p_slot, pg_temp.live_id(31));
  insert into public.session_selected_stages(session_id, workspace_id, stage_id)
  values (pg_temp.live_id(p_slot), pg_temp.live_id(4), pg_temp.live_id(21)),
    (pg_temp.live_id(p_slot), pg_temp.live_id(4), pg_temp.live_id(22));
  insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
  values (pg_temp.live_id(200 + p_slot), pg_temp.live_id(4), pg_temp.live_id(p_slot), pg_temp.live_id(21),
    'plan', 1, to_jsonb('Plan'::text));
  update public.sessions set phase_status = 'awaiting_review', current_artifact_id = pg_temp.live_id(200 + p_slot),
    current_artifact_version = 1
  where id = pg_temp.live_id(p_slot);
  perform internal.record_factory_outcome_observation(pg_temp.live_id(4), pg_temp.live_factory(),
    'review.ready', 'artifact', pg_temp.live_id(200 + p_slot)::text, now(),
    p_session_id => pg_temp.live_id(p_slot), p_stage_id => pg_temp.live_id(21),
    p_artifact_id => pg_temp.live_id(200 + p_slot), p_status => 'awaiting_review');
end;
$$;

create function pg_temp.linear(p_slot integer, p_span integer, p_status text)
returns text language sql as $$
  select outcome from public.apply_linear_session_transition(
    pg_temp.live_id(p_slot), pg_temp.live_id(4), 'LIVE-' || p_slot,
    (select updated_at from public.sessions where id = pg_temp.live_id(p_slot)),
    (select updated_at from public.workspace_linear_routing where workspace_id = pg_temp.live_id(4)),
    'span-' || p_span, now() + p_span * interval '1 second', 'state-' || p_status,
    now() + p_span * interval '1 second', p_status, 'codex', 'gpt-5.5', 'project')
$$;

create function pg_temp.drain() returns void language plpgsql as $$
begin
  for attempt in 1..20 loop
    if not (public.process_factory_flow_projection(50)->>'hasMore')::boolean then return; end if;
  end loop;
  raise exception 'Could not drain the live counts projection queue.';
end;
$$;

create function pg_temp.now_counts() returns jsonb language sql as $$
  select public.get_factory_flow_summary(pg_temp.live_id(4), pg_temp.live_factory(),
    now() - interval '1 hour', now() + interval '1 hour') #> '{coverage,openRequests}'
$$;

select pg_temp.review_session(slot) from generate_series(101, 106) slot;
select pg_temp.drain();

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '59400000-0000-4000-8000-000000000001';
select is((pg_temp.now_counts()->>'review')::integer, 6, 'every session in review is waiting on review now');
select is((pg_temp.now_counts()->>'review')::integer,
  (public.get_factory_inbox_counts(pg_temp.live_id(4), pg_temp.live_factory())->>'review')::integer,
  'an approver''s Inbox count matches the Analytics review count');
reset role;
set local request.jwt.claim.role = 'service_role';

-- Manual archive.
select public.archive_session_job_attempts(pg_temp.live_id(101), pg_temp.live_id(4), 'Archived by a member.');
-- Linear Done with no land stage completes and archives; Canceled archives.
select is(pg_temp.linear(102, 1, 'Done'), 'completed', 'Linear Done completes the session');
select is(pg_temp.linear(103, 1, 'Canceled'), 'archived', 'Linear Canceled archives the session');
-- Linear Rework re-runs the build stage.
select is(pg_temp.linear(104, 1, 'Rework'), 'routed', 'Linear Rework routes the session to a new run');
-- A rerun canceled while the earlier review interval is still open.
update public.sessions set phase_status = 'in_progress' where id = pg_temp.live_id(105);
insert into public.agent_jobs(id, workspace_id, session_id, stage_id, trigger_type, status, attempt_count, started_at)
values (pg_temp.live_id(305), pg_temp.live_id(4), pg_temp.live_id(105), pg_temp.live_id(21), 'manual_retry',
  'running', 1, now());
select public.cancel_session_job_attempts(pg_temp.live_id(105), pg_temp.live_id(4), 'Canceled by a member.');

-- A failed job nobody has retried yet parks the session.
insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id,
  current_stage_id, phase_status)
values (pg_temp.live_id(107), pg_temp.live_id(4), pg_temp.live_factory(), 107, 'Failed run',
  pg_temp.live_id(11), pg_temp.live_id(20), pg_temp.live_id(21), 'rejected');
insert into public.agent_jobs(id, workspace_id, session_id, stage_id, trigger_type, status, attempt_count,
  started_at, finished_at, last_error)
values (pg_temp.live_id(307), pg_temp.live_id(4), pg_temp.live_id(107), pg_temp.live_id(21), 'assignment',
  'error', 1, now(), now(), 'Agent failed.');

-- Final approval waits on an open PR; a closed PR does not.
insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id,
  current_stage_id, github_repository_id, phase_status)
values (pg_temp.live_id(110), pg_temp.live_id(4), pg_temp.live_factory(), 110, 'Waiting to merge',
    pg_temp.live_id(11), pg_temp.live_id(20), pg_temp.live_id(22), pg_temp.live_id(31), 'approved'),
  (pg_temp.live_id(111), pg_temp.live_id(4), pg_temp.live_factory(), 111, 'Closed without merge',
    pg_temp.live_id(11), pg_temp.live_id(20), pg_temp.live_id(22), pg_temp.live_id(31), 'approved');
insert into public.session_git_roots(session_id, workspace_id, repository_id, repository_full_name, base_branch, initial_base_sha)
select pg_temp.live_id(slot), pg_temp.live_id(4), pg_temp.live_id(31), 'fixture/flow-live', 'main', repeat('a', 40)
from (values (110), (111)) sessions(slot);
insert into public.session_pr_epochs(id, session_id, workspace_id, epoch_number, repository_id, repository_full_name,
  github_repository_id, base_branch, branch_name, fence_branch, pr_number, pr_url, pr_state, is_draft, pr_head_sha)
select pg_temp.live_id(600 + slot), pg_temp.live_id(slot), pg_temp.live_id(4), 1, pg_temp.live_id(31),
  'fixture/flow-live', 594001, 'main',
  'wallie/sessions/' || pg_temp.live_id(slot)::text || '/' || pg_temp.live_id(600 + slot)::text,
  'refs/wallie/fences/' || pg_temp.live_id(600 + slot)::text, slot,
  'https://github.test/fixture/flow-live/pull/' || slot, state, false, repeat('b', 40)
from (values (110, 'open'), (111, 'closed')) epochs(slot, state);
select pg_temp.drain();

select ok((select 'review' = any(open_phases) from internal.factory_flow_projection_sessions
  where session_id = pg_temp.live_id(101)),
  'the projection still treats the archived review as unresolved elapsed time');
select ok((select 'failed' = any(open_phases) from internal.factory_flow_projection_sessions
  where session_id = pg_temp.live_id(107)),
  'an unretried failure leaves the failed phase open');

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '59400000-0000-4000-8000-000000000001';
create temp table live_counts as select pg_temp.now_counts() as counts;
select is((select counts from live_counts),
  '{"queued":1,"active":0,"failed":1,"blocked":0,"review":1,"delivery":1,"unknown":0}'::jsonb,
  'archive, Linear Done, Canceled and Rework, and cancellation leave only live work in each phase');
select is((select (counts->>'review')::integer from live_counts),
  (public.get_factory_inbox_counts(pg_temp.live_id(4), pg_temp.live_factory())->>'review')::integer,
  'the review count still matches the approver''s Inbox after every transition');
select is((public.get_factory_inbox(pg_temp.live_id(4), pg_temp.live_factory())->'items'->0->>'sessionId'),
  pg_temp.live_id(106)::text, 'the Inbox lists the one session still in review');

set local request.jwt.claim.sub = '59400000-0000-4000-8000-000000000002';
select is((pg_temp.now_counts()->>'review')::integer, 1,
  'the factory count does not depend on who is reading it');
select is((public.get_factory_inbox_counts(pg_temp.live_id(4), pg_temp.live_factory())->>'review')::integer, 0,
  'a member who cannot approve the stage has nothing to review');

reset role;
set local request.jwt.claim.role = 'service_role';
select ok(not has_function_privilege('authenticated', 'internal.factory_live_review_targets(uuid,uuid)', 'execute')
  and not has_function_privilege('anon', 'internal.factory_live_review_targets(uuid,uuid)', 'execute'),
  'the unfiltered review predicate is private');

select * from finish();
rollback;
