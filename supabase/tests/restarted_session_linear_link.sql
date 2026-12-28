-- A restarted session takes over the Linear issue of the session it replaces, so the
-- issue's status reaches the session doing the work. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql
update public.factory_linear_stage_routing set rework_stage_slug = 'stage-1' where workspace_id = pg_temp.fx(2);

create function pg_temp.restart(source uuid, issue text) returns uuid language sql as $$
  select session_id from public.restart_session_once_with_first_job(pg_temp.fx(2), pg_temp.fx(3), gen_random_uuid(),
    repeat('a', 64), source, 'Restarted', 'Generated', 'codex', 'gpt-5.5', '{}', issue,
    'https://linear.app/fixture/issue/' || issue, null, pg_temp.fx(4), array[pg_temp.fx(11)])
$$;
create function pg_temp.holder(issue text) returns uuid language sql as $$
  select id from public.sessions where (workspace_id, linear_issue_id) = (pg_temp.fx(2), issue)
$$;
-- What the reconciler does with an issue whose status changed `slot` minutes after now.
create function pg_temp.observe(issue text, slot integer, status text)
returns table(outcome text, job_ids uuid[], run_ids uuid[], job_id uuid, run_id uuid) language sql as $$
  select transition.* from public.sessions session join public.workspace_linear_routing routing using (workspace_id)
  cross join lateral public.apply_observed_linear_session_transition(session.workspace_id, jsonb_build_object(
    'sessionId', session.id, 'linkedIssueId', session.linear_issue_id, 'issueId', md5(issue)::uuid,
    'spanId', issue || slot, 'startedAt', now() + slot * interval '1 minute', 'issueUpdatedAt', now() + slot * interval '1 minute',
    'stateId', md5(status)::uuid, 'teamId', pg_temp.fx(90), 'projectId', null),
    session.updated_at, routing.updated_at, status, status in ('Done', 'Canceled'), 'codex', 'gpt-5.5') transition
  where session.linear_issue_id = issue and session.archived_at is null
$$;
create function pg_temp.live_jobs(target uuid) returns uuid[] language sql as $$
  select array_agg(id order by id) from public.agent_jobs where session_id = target and status in ('queued', 'started', 'running')
$$;

-- Rework and Canceled.
create temp table rework as select pg_temp.new_session('Source', issue => 'ENG-1') as source_id, null::uuid as fresh_id;
update rework set fresh_id = pg_temp.restart(source_id, 'ENG-1');
create temp table rework_jobs as select pg_temp.live_jobs(source_id) source_jobs, pg_temp.live_jobs(fresh_id) fresh_jobs from rework;
select is(pg_temp.holder('ENG-1'), fresh_id, 'the restarted session holds the Linear issue') from rework;
create temp table reworked as select * from pg_temp.observe('ENG-1', 1, 'Rework');
select is((select outcome from reworked), 'routed', 'Rework reaches the restarted session');
select ok((select job_ids from reworked) = fresh_jobs and pg_temp.live_jobs(fresh_id) = (select array[job_id] from reworked),
  'Rework replaces the work of the restarted session') from rework, rework_jobs;
select is(pg_temp.live_jobs(source_id), source_jobs, 'Rework does not start the earlier session again') from rework, rework_jobs;
create temp table canceled as select * from pg_temp.observe('ENG-1', 2, 'Canceled');
select is((select outcome from canceled), 'archived', 'Canceled reaches the restarted session');
select is((select count(*) from rework join public.sessions session on session.id in (source_id, fresh_id) where archived_at is null),
  0::bigint, 'Canceled also ends the earlier session');
select ok(pg_temp.live_jobs(source_id) is null and pg_temp.live_jobs(fresh_id) is null
    and (select job_ids @> source_jobs and cardinality(job_ids) = 2 and cardinality(run_ids) = 2 from canceled),
  'the work of both is canceled and named for sandbox cleanup') from rework, rework_jobs;

-- Final approval, then Done.
create temp table done as select pg_temp.new_session('Source', array[pg_temp.fx(11)], issue => 'ENG-2') as source_id, null::uuid as fresh_id;
select pg_temp.work_to_review(source_id) from done;
select pg_temp.approve(source_id) from done;
update done set fresh_id = pg_temp.restart(source_id, 'ENG-2');
select pg_temp.work_to_review(fresh_id) from done;
select pg_temp.approve(fresh_id) from done;
select results_eq($$select phase_status::text, archived_at is null from done join public.sessions on id = fresh_id$$,
  $$values ('approved', true)$$, 'an approved restart waits for Linear Done, like any session with an issue');
select is((select outcome from pg_temp.observe('ENG-2', 1, 'Done')), 'completed', 'Done reaches the restarted session');
select is((select count(*) from done join public.sessions on id in (source_id, fresh_id) where phase_status = 'approved' and archived_at is not null),
  2::bigint, 'Done archives the restarted session and the approved session before it');
-- Someone brings the earlier session back.
update public.sessions set archived_at = null where id in (select unnest(array[source_id, fresh_id]) from done);
select pg_temp.observe('ENG-2', 1, 'Done');
select is((select count(*) from done join public.sessions on id in (source_id, fresh_id) where archived_at is null),
  2::bigint, 'a status ends each session once, so an unarchived one stays');

-- A finished issue is restarted before anyone moves it.
create temp table finished as select pg_temp.new_session('Source', issue => 'ENG-3') as source_id, null::uuid as fresh_id;
select public.archive_session_job_attempts(source_id, pg_temp.fx(2), 'Done', true) from finished;
update finished set fresh_id = pg_temp.restart(source_id, 'ENG-3');
select is((select outcome from pg_temp.observe('ENG-3', -1, 'Done')), 'observed', 'the status the issue had at the restart is only observed');
select is((select outcome from pg_temp.observe('ENG-3', -1, 'Done')), 'observed', 'on every poll');
select ok(archived_at is null and pg_temp.live_jobs(fresh_id) is not null, 'the new session keeps working')
from finished join public.sessions on id = fresh_id;
savepoint before_approval;
select pg_temp.work_to_review(fresh_id) from finished;
select pg_temp.approve(fresh_id) from finished;
select is((select outcome from pg_temp.observe('ENG-3', -1, 'Done')), 'completed', 'once approved, it is archived because the issue is still Done');
rollback to savepoint before_approval;
select is((select outcome from pg_temp.observe('ENG-3', 1, 'Canceled')), 'archived', 'the next move ends it');
-- A new session is not a restart: Done and Canceled still end it on the first poll.
select pg_temp.new_session('Ordinary', issue => 'ENG-4');
select is((select outcome from pg_temp.observe('ENG-4', -1, 'Done')), 'completed', 'an ordinary session on a finished issue is still ended');

-- Restarts of restarts, and a second restart of the first session.
create temp table chain as select pg_temp.new_session('Source', issue => 'ENG-5') as first_id, null::uuid second_id, null::uuid third_id, null::uuid fourth_id;
update chain set second_id = pg_temp.restart(first_id, 'ENG-5');
update chain set third_id = pg_temp.restart(second_id, 'ENG-5');
select is(pg_temp.holder('ENG-5'), third_id, 'a restart of a restart takes the issue') from chain;
update chain set fourth_id = pg_temp.restart(first_id, 'ENG-5');
select is(pg_temp.holder('ENG-5'), fourth_id, 'the first session can be restarted again after it gave the issue up') from chain;
select is((select cardinality(run_ids) from pg_temp.observe('ENG-5', 1, 'Canceled')), 4, 'Canceled ends the work of all four');

-- A session outside the restarts keeps its issue.
create temp table taken as select pg_temp.new_session('Source', issue => 'ENG-6') as source_id, null::uuid context_id, null::uuid other_id, null::uuid fresh_id;
update taken set context_id = pg_temp.restart(source_id, 'ENG-6');
update public.sessions set linear_issue_id = null where id = pg_temp.holder('ENG-6');
update taken set other_id = pg_temp.new_session('Other', issue => 'ENG-6');
update taken set fresh_id = pg_temp.restart(context_id, 'ENG-6');
select is(pg_temp.holder('ENG-6'), other_id, 'a restart does not take the issue from an unrelated session') from taken;
select is((select linear_issue_context_id from public.session_restart_lineages where session_id = fresh_id), 'ENG-6',
  'and keeps the issue as context') from taken;
-- An unrelated session holds ENG-6, so its status is not about the restarts.
select pg_temp.observe('ENG-6', 1, 'Canceled');
select ok(other.archived_at is not null and fresh.archived_at is null and pg_temp.live_jobs(fresh_id) is not null,
  'the status of the unrelated session does not end the restarts')
from taken join public.sessions other on other.id = other_id join public.sessions fresh on fresh.id = fresh_id;

-- Done while the replaced session still runs.
create temp table replaced as select pg_temp.new_session('Source', issue => 'ENG-9') as source_id, null::uuid as fresh_id;
update replaced set fresh_id = pg_temp.restart(source_id, 'ENG-9');
savepoint before_done;
select is((select outcome from pg_temp.observe('ENG-9', 1, 'Done')), 'completed', 'Done completes the restarted session');
select is((select array_agg(phase_status::text) from replaced join public.sessions on id in (source_id, fresh_id) where archived_at is not null),
  array['approved', 'approved'], 'and completes the running session it replaced');
rollback to savepoint before_done;
-- With a landing stage, Done starts landing. No later status reaches the replaced session.
update public.factory_linear_stage_routing set land_stage_slug = 'stage-1' where workspace_id = pg_temp.fx(2);
select is((select outcome from pg_temp.observe('ENG-9', 1, 'Done')), 'routed', 'Done moves the restarted session to landing');
select results_eq($$select id = fresh_id, archived_at is null, pg_temp.live_jobs(id) is not null
    from replaced join public.sessions on id in (source_id, fresh_id) order by 1$$,
  $$values (false, false, false), (true, true, true)$$, 'and ends the replaced session while the restarted one lands');
update public.factory_linear_stage_routing set land_stage_slug = null where workspace_id = pg_temp.fx(2);

-- Another issue.
create temp table moved as select pg_temp.new_session('Source', issue => 'ENG-7') as source_id, null::uuid as fresh_id;
update moved set fresh_id = pg_temp.restart(source_id, 'ENG-8');
select ok(pg_temp.holder('ENG-7') = source_id and pg_temp.holder('ENG-8') = fresh_id, 'a restart on another issue leaves the first link alone') from moved;
select pg_temp.observe('ENG-8', 1, 'Canceled');
select ok(archived_at is null, 'and its status does not reach the first session') from moved join public.sessions on id = source_id;

select * from finish();
rollback;
