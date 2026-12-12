begin;
create extension if not exists pgtap with schema extensions;
select plan(47);
\set op651_fixture_namespace 66310000
\ir fixtures/factory_automation_dry_run.psql

create temp table issue_automation_rule as
select scope.*, (draft.value->>'automationId')::uuid as automation_id, (draft.value->>'draftRevisionId')::uuid as revision_id
from op651_scope scope
cross join lateral (select pg_temp.create_dry_run_automation(101, pg_temp.dry_run_definition('issue-state')) as value) draft;
select public.publish_factory_automation(workspace_id, factory_id, pg_temp.op651_id(1), automation_id, revision_id)
from issue_automation_rule;

insert into public.sessions(id, workspace_id, pipeline_id, current_stage_id, number, title, linear_issue_id, phase_status)
select pg_temp.op651_id(1000 + linked.position), pg_temp.op651_id(11), pg_temp.op651_id(31), pg_temp.op651_id(32),
  2000 + linked.position, 'Linked issue ' || linked.position, case linked.position
    when 1 then 'TEST-1'
    when 2 then pg_temp.op651_id(501)::text
    when 3 then 'TEST-2'
    when 51 then 'RENAMED-1'
    else 'OTHER-' || linked.position end, 'in_progress'
from generate_series(1, 52) linked(position);

create function pg_temp.issue_page(p_first integer, p_last integer) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('sessionId', session.id, 'linkedIssueId', session.linear_issue_id) order by item)
  from generate_series(p_first, p_last) item
  join public.sessions session on session.id = pg_temp.op651_id(1000 + item)
  where session.archived_at is null and session.linear_issue_id <> ''
$$;
create function pg_temp.issue_span(
  p_link integer, p_issue integer, p_span text, p_state text, p_started_at text, p_updated_at text, p_project text default null
) returns jsonb language sql as $$
  select jsonb_build_object('sessionId', session.id, 'linkedIssueId', session.linear_issue_id,
    'issueId', pg_temp.op651_id(p_issue), 'spanId', p_span, 'stateId', p_state, 'teamId', 'platform',
    'projectId', p_project, 'startedAt', p_started_at, 'issueUpdatedAt', p_updated_at)
  from public.sessions session where session.id = pg_temp.op651_id(1000 + p_link)
$$;

select ok(has_function_privilege('service_role', 'public.commit_linear_automation_span_page(bigint,jsonb,jsonb,uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.commit_linear_automation_span_page(bigint,jsonb,jsonb,uuid)', 'execute')
  and not has_function_privilege('anon', 'public.read_linear_automation_span_cursor(uuid)', 'execute'),
  'only the worker can read or commit Linear automation scans');
select ok((select count(*) = 1 and bool_and(generation = 0 and after_session_id is null)
  from public.read_linear_automation_span_cursor(pg_temp.op651_id(11))),
  'a new scoped scan begins at the first linked session');

select ok((select count(*) = 1 and bool_and(generation = 1 and after_session_id = pg_temp.op651_id(1050) and occurrence_count = 0)
  from public.commit_linear_automation_span_page(0, pg_temp.issue_page(1, 50), jsonb_build_array(
  pg_temp.issue_span(1, 501, 'initial-a', 'in-progress', '2026-11-22T10:00:00Z', '2026-11-22T10:30:00Z'),
  pg_temp.issue_span(2, 501, 'initial-a', 'in-progress', '2026-11-22T10:00:00Z', '2026-11-22T10:30:00Z'),
  pg_temp.issue_span(3, 502, 'initial-b', 'in-progress', '2026-11-22T10:00:00Z', '2026-11-22T10:30:00Z')
), pg_temp.op651_id(11))),
  'the first linked page commits and keeps current spans as a baseline');
select is((select count(*) from internal.issue_automation_state_spans where workspace_id = pg_temp.op651_id(11) and baseline),
  2::bigint, 'an identifier and canonical UUID for one issue freeze a single baseline');
select throws_ok($$
  select public.commit_linear_automation_span_page(1, pg_temp.issue_page(51, 52), jsonb_build_array(
    jsonb_set(pg_temp.issue_span(51, 501, 'left-a', 'todo', '2026-11-22T11:00:00Z', '2026-11-22T11:00:00Z'),
      '{linkedIssueId}', '"not-the-linked-issue"')
  ), pg_temp.op651_id(11))
$$, 'PT409', null, 'a mismatched provider reconciliation cannot consume the page');
select ok((select count(*) = 1 and bool_and(generation = 1 and after_session_id = pg_temp.op651_id(1050))
  from public.read_linear_automation_span_cursor(pg_temp.op651_id(11))),
  'failure preserves the exact durable continuation for the next worker');
select ok((select count(*) = 1 and bool_and(generation = 0 and after_session_id is null)
  from public.read_linear_automation_span_cursor()),
  'the global scan has its own durable cursor');
select ok((select count(*) = 1 and bool_and(generation = 2 and after_session_id is null and occurrence_count = 0)
  from public.commit_linear_automation_span_page(1, pg_temp.issue_page(51, 52), jsonb_build_array(
  pg_temp.issue_span(51, 501, 'left-a', 'todo', '2026-11-22T11:00:00Z', '2026-11-22T11:00:00Z')
), pg_temp.op651_id(11))),
  'restart resumes at the saved next page and wraps after the nonmatching leave span');

select throws_ok($$
  select public.commit_linear_automation_span_page(2, pg_temp.issue_page(1, 50), jsonb_build_array(
    pg_temp.issue_span(1, 501, 'returned-a', 'in-progress', '2026-11-22T12:00:00Z', '2026-11-22T12:00:00Z'),
    pg_temp.issue_span(3, 502, 'initial-b', 'todo', '2026-11-22T10:00:00Z', '2026-11-22T12:00:00Z')
  ), pg_temp.op651_id(11))
$$, '22023', 'An issue automation state span changed identity.',
  'a later inconsistent span aborts the entire page, including earlier eligible work');
select ok((select count(*) = 1 and bool_and(generation = 2 and after_session_id is null)
  from public.read_linear_automation_span_cursor(pg_temp.op651_id(11))),
  'an aborted eligible page does not consume its cursor');
select is((select count(*) from internal.factory_automation_occurrences where workspace_id = pg_temp.op651_id(11)),
  0::bigint, 'failure rolls back an occurrence staged earlier on the same page');

select ok((select count(*) = 1 and bool_and(generation = 3 and after_session_id = pg_temp.op651_id(1050) and occurrence_count = 1)
  from public.commit_linear_automation_span_page(2, pg_temp.issue_page(1, 50), jsonb_build_array(
  pg_temp.issue_span(1, 501, 'returned-a', 'in-progress', '2026-11-22T12:00:00Z', '2026-11-22T12:00:00Z'),
  pg_temp.issue_span(2, 501, 'returned-a', 'in-progress', '2026-11-22T12:00:00Z', '2026-11-22T12:00:00Z')
), pg_temp.op651_id(11))),
  'a true return to the matching state creates one occurrence under its new span ID');
select throws_ok($$
  select public.commit_linear_automation_span_page(2, pg_temp.issue_page(1, 50), '[]', pg_temp.op651_id(11))
$$, 'PT409', null, 'an older worker cannot commit under an out-of-date cursor generation');
select ok((select count(*) = 1 and bool_and(generation = 4 and after_session_id is null and occurrence_count = 0)
  from public.commit_linear_automation_span_page(3, pg_temp.issue_page(51, 52), jsonb_build_array(
  pg_temp.issue_span(51, 501, 'returned-a', 'in-progress', '2026-11-22T12:00:00Z', '2026-11-22T13:00:00Z', 'moved-project')
), pg_temp.op651_id(11))),
  'unrelated project edits on the same span do not create or alter an occurrence');
select is(event->'projectId', 'null'::jsonb, 'the admitted event retains the project context from its first observation')
from internal.factory_automation_occurrences where workspace_id = pg_temp.op651_id(11);
select ok((select count(*) = 1 and bool_and(generation = 5 and occurrence_count = 0)
  from public.commit_linear_automation_span_page(4, pg_temp.issue_page(1, 50), jsonb_build_array(
  pg_temp.issue_span(1, 501, 'stale-a', 'in-progress', '2026-11-22T11:30:00Z', '2026-11-22T11:45:00Z')
), pg_temp.op651_id(11))),
  'a previously unobserved but older provider snapshot cannot re-arm a rule');
select is((select count(*) from internal.issue_automation_state_spans
  where workspace_id = pg_temp.op651_id(11) and source_span_id = 'stale-a'), 0::bigint,
  'the stale snapshot does not replace or extend durable issue history');
select is(public.admit_next_factory_automation_occurrence()->>'status', 'admitted',
  'the return span flows through the common worker command');
select is(public.admit_next_factory_automation_occurrence(), null::jsonb, 'the worker has no duplicate issue occurrence to admit');
select is((select count(*) from internal.factory_automation_occurrences where workspace_id = pg_temp.op651_id(11)), 1::bigint,
  'the complete reconciliation leaves exactly one logical occurrence');

-- A terminal route can run on a lifecycle page outside the automation cursor.
with draft as materialized (
  select scope.workspace_id, scope.factory_id, pg_temp.create_dry_run_automation(102,
    jsonb_set(pg_temp.dry_run_definition('issue-state'), '{filters,stateIds}', '["canceled"]')) as rule
  from op651_scope scope
)
select public.publish_factory_automation(workspace_id, factory_id, pg_temp.op651_id(1),
  (rule->>'automationId')::uuid, (rule->>'draftRevisionId')::uuid)
from draft;
select ok(has_function_privilege('service_role',
    'public.apply_observed_linear_session_transition(uuid,jsonb,timestamptz,timestamptz,text,boolean,text,text,text)', 'execute')
  and not has_function_privilege('authenticated',
    'public.apply_observed_linear_session_transition(uuid,jsonb,timestamptz,timestamptz,text,boolean,text,text,text)', 'execute')
  and not has_function_privilege('anon',
    'public.apply_observed_linear_session_transition(uuid,jsonb,timestamptz,timestamptz,text,boolean,text,text,text)', 'execute'),
  'only the worker can route an observed Linear span');

create function pg_temp.route_observed_issue(p_workspace_id uuid, p_observation jsonb,
  p_status text default 'Canceled', p_retain_terminal_span boolean default true) returns text
language sql as $$
  select transition.outcome from public.sessions session
  join public.workspace_linear_routing config on config.workspace_id = session.workspace_id
  cross join lateral public.apply_observed_linear_session_transition(p_workspace_id, p_observation,
    session.updated_at, config.updated_at, p_status, p_retain_terminal_span, 'codex', 'gpt-5.5') transition
  where session.id = (p_observation->>'sessionId')::uuid
$$;

select is(pg_temp.route_observed_issue(pg_temp.op651_id(600), pg_temp.issue_span(
  3, 502, 'closed-b', 'canceled', '2026-11-22T14:00:00Z', '2026-11-22T14:00:00Z')),
  'stale', 'the terminal path cannot retain or route a span against another workspace');

select ok((select count(*) = 1 and bool_and(generation = 6 and occurrence_count = 0)
  from public.commit_linear_automation_span_page(5, pg_temp.issue_page(51, 52), jsonb_build_array(
  pg_temp.issue_span(51, 501, 'closed-a', 'wont-fix', '2026-11-22T14:00:00Z', '2026-11-22T14:00:00Z')
), pg_temp.op651_id(11))),
  'a different link records the terminal span for its canonical issue');
select ok((select count(*) = 1 and bool_and(generation = 7 and occurrence_count = 1)
  from public.commit_linear_automation_span_page(6, pg_temp.issue_page(1, 50), jsonb_build_array(
  pg_temp.issue_span(2, 501, 'reopened-a', 'in-progress', '2026-11-22T15:00:00Z', '2026-11-22T15:00:00Z')
), pg_temp.op651_id(11))),
  'the UUID alias retains a newer open span for the same issue');
select is(pg_temp.route_observed_issue(pg_temp.op651_id(11), pg_temp.issue_span(
  1, 501, 'closed-a', 'wont-fix', '2026-11-22T14:00:00Z', '2026-11-22T14:00:00Z')),
  'stale', 'the newer canonical issue watermark blocks the old terminal route on another alias');
select ok((select archived_at is null from public.sessions where id = pg_temp.op651_id(1001)),
  'the stale terminal route preserves the active session link');

select is(pg_temp.route_observed_issue(pg_temp.op651_id(11), pg_temp.issue_span(
  3, 502, 'closed-b', 'canceled', '2026-11-22T14:00:00Z', '2026-11-22T14:00:00Z')),
  'archived', 'the atomic terminal path retains the current span and archives the sole link');
select ok((select archived_at is not null from public.sessions where id = pg_temp.op651_id(1003))
  and exists (
    select 1 from internal.issue_automation_state_spans span
    where (span.workspace_id, span.source_issue_id, span.source_span_id) = (pg_temp.op651_id(11), pg_temp.op651_id(502)::text, 'closed-b')
      and span.event->>'stateId' = 'canceled' and not span.baseline
  ), 'the exact terminal event remains durable after its only active link disappears');
select is((select count(*) from internal.factory_automation_occurrences
  where workspace_id = pg_temp.op651_id(11) and event->>'stateId' = 'canceled' and status = 'pending'),
  1::bigint, 'the terminal event leaves exactly one pending occurrence after archival');
select ok((select count(*) = 1 and bool_and(generation = 7 and after_session_id = pg_temp.op651_id(1050))
  from public.read_linear_automation_span_cursor(pg_temp.op651_id(11))),
  'retaining and routing the terminal link does not move the automation cursor');

-- Multiple aliases may be read on either side of a genuine provider transition.
select ok((select count(*) = 1 and bool_and(generation = 8 and after_session_id is null)
  from public.commit_linear_automation_span_page(7, pg_temp.issue_page(51, 52), '[]', pg_temp.op651_id(11))),
  'the final page resets the automation scan');

with draft as materialized (
  select scope.workspace_id, scope.factory_id, pg_temp.create_dry_run_automation(103,
    jsonb_set(pg_temp.dry_run_definition('issue-state'), '{filters,projectIds}', '["original-project"]')) as rule
  from op651_scope scope
)
select public.publish_factory_automation(workspace_id, factory_id, pg_temp.op651_id(1),
  (rule->>'automationId')::uuid, (rule->>'draftRevisionId')::uuid)
from draft;

create temp table issue_alias_observations as
select jsonb_build_array(
  pg_temp.issue_span(2, 501, 'same-page-leave', 'todo', '2026-11-22T17:00:00Z', '2026-11-22T17:00:00Z'),
  pg_temp.issue_span(51, 501, 'same-page-enter', 'in-progress', '2026-11-22T16:00:00Z', '2026-11-22T16:15:00Z', 'edited-project'),
  pg_temp.issue_span(1, 501, 'same-page-enter', 'in-progress', '2026-11-22T16:00:00Z', '2026-11-22T16:00:00Z', 'original-project')
) as spans;

select ok((select count(*) = 1 and bool_and(generation = 9 and occurrence_count = 2)
  from issue_alias_observations batch cross join lateral
  public.commit_linear_automation_span_page(8, pg_temp.issue_page(1, 51), batch.spans, pg_temp.op651_id(11))),
  'the earlier span matches both rules once using its original project');
select is((select event->>'projectId' from internal.issue_automation_state_spans
  where workspace_id = pg_temp.op651_id(11) and source_span_id = 'same-page-enter'),
  'original-project', 'later snapshots in the same page do not replace the retained project');
select is((select count(*) from internal.issue_automation_state_spans
  where workspace_id = pg_temp.op651_id(11) and source_span_id in ('same-page-enter', 'same-page-leave')),
  2::bigint, 'one canonical issue retains each distinct span across all aliases');
select ok(exists (select 1 from internal.issue_automation_span_watermarks
  where (workspace_id, source_issue_id, source_span_id) =
    (pg_temp.op651_id(11), pg_temp.op651_id(501)::text, 'same-page-leave')),
  'the later span advances the canonical watermark');
select ok((select count(*) = 1 and bool_and(generation = 10 and after_session_id is null)
  from public.commit_linear_automation_span_page(9, pg_temp.issue_page(52, 52), '[]', pg_temp.op651_id(11))),
  'the shorter final page resets again');
select ok((select count(*) = 1 and bool_and(generation = 11 and occurrence_count = 0)
  from issue_alias_observations batch cross join lateral
  public.commit_linear_automation_span_page(10, pg_temp.issue_page(1, 51), batch.spans, pg_temp.op651_id(11))),
  'replaying both aliases creates no duplicate occurrence');

select ok((select count(*) = 1 and bool_and(generation = 12 and after_session_id is null)
  from public.commit_linear_automation_span_page(11, pg_temp.issue_page(52, 52), '[]', pg_temp.op651_id(11))),
  'the cursor restarts before the legacy empty-link regression');

insert into public.sessions(id, workspace_id, pipeline_id, current_stage_id, number, title, linear_issue_id, phase_status)
values (pg_temp.op651_id(1000), pg_temp.op651_id(11), pg_temp.op651_id(31), pg_temp.op651_id(32),
  2000, 'Legacy empty link', '', 'in_progress');
create temp table empty_link_receipt(after_session_id uuid, generation bigint, occurrence_count integer);
select lives_ok($$
  insert into empty_link_receipt
  select * from public.commit_linear_automation_span_page(12, pg_temp.issue_page(1, 51), '[]', pg_temp.op651_id(11))
$$, 'an empty legacy link does not block the next exact automation page');
select ok((select count(*) = 1 and bool_and(generation = 13 and after_session_id = pg_temp.op651_id(1051))
  from empty_link_receipt), 'the cursor advances across the healthy links and returns one receipt');

select ok((select count(*) = 1 and bool_and(generation = 14 and after_session_id is null)
  from public.commit_linear_automation_span_page(13, pg_temp.issue_page(52, 52), '[]', pg_temp.op651_id(11))),
  'the canonical Rework regression starts from the next complete scan');
select ok((select count(*) = 1 and bool_and(generation = 15 and occurrence_count = 0)
  from public.commit_linear_automation_span_page(14, pg_temp.issue_page(1, 51), jsonb_build_array(
    pg_temp.issue_span(2, 501, 'current-in-review', 'in-review', '2026-11-22T18:00:00Z', '2026-11-22T18:00:00Z')
  ), pg_temp.op651_id(11))),
  'an automation alias retains a newer canonical In Review span');

insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name)
values (pg_temp.op651_id(930), pg_temp.op651_id(31), pg_temp.op651_id(11), 2, 'review-output', 'Review output');
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
values (pg_temp.op651_id(1001), pg_temp.op651_id(11), pg_temp.op651_id(32)),
  (pg_temp.op651_id(1001), pg_temp.op651_id(11), pg_temp.op651_id(930))
on conflict do nothing;
update public.factory_linear_stage_routing set rework_stage_slug = 'inspect-output', rework_stage_id = null
where workspace_id = pg_temp.op651_id(11);
update public.sessions set current_stage_id = pg_temp.op651_id(930), created_at = '2026-11-22T09:00:00Z'
where id = pg_temp.op651_id(1001);
update internal.session_linear_transition_receipts set baseline_at = '2026-11-22T09:00:00Z'
where session_id = pg_temp.op651_id(1001);
create temp table rework_active_job as
select job_id from public.enqueue_session_job_with_run(pg_temp.op651_id(1001), pg_temp.op651_id(11),
  pg_temp.op651_id(930), null, 'assignment', 'codex', 'gpt-5.5', 'project');
-- A session in review names its artifact (zz_enforce_session_review_artifact_*).
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
values (pg_temp.op651_id(931), pg_temp.op651_id(11), pg_temp.op651_id(1001), pg_temp.op651_id(930),
  'review-output', 1, to_jsonb('Review output'::text));
update public.sessions set phase_status = 'awaiting_review', current_artifact_id = pg_temp.op651_id(931)
where id = pg_temp.op651_id(1001);

select is(pg_temp.route_observed_issue(pg_temp.op651_id(11), pg_temp.issue_span(
  1, 501, 'stale-rework', 'rework', '2026-11-22T17:30:00Z', '2026-11-22T17:30:00Z'), 'Rework', false),
  'stale', 'the lifecycle alias cannot act on Rework superseded by the canonical In Review span');
select ok((select current_stage_id = pg_temp.op651_id(930) and phase_status = 'awaiting_review'
  from public.sessions where id = pg_temp.op651_id(1001))
  and (select status = 'queued' from public.agent_jobs where id = (select job_id from rework_active_job)),
  'stale Rework preserves the review stage and queued job');

select is(pg_temp.route_observed_issue(pg_temp.op651_id(11), pg_temp.issue_span(
  1, 501, 'fresh-rework', 'rework', '2026-11-22T18:30:00Z', '2026-11-22T18:30:00Z'), 'Rework', false),
  'routed', 'a fresh Rework span still routes through the ordinary lifecycle transition');
select ok((select current_stage_id = pg_temp.op651_id(32) and phase_status = 'rejected'
  from public.sessions where id = pg_temp.op651_id(1001))
  and (select status = 'canceled' from public.agent_jobs where id = (select job_id from rework_active_job)),
  'fresh Rework moves the session and cancels the superseded job');
select is((select count(*) from internal.issue_automation_state_spans
  where workspace_id = pg_temp.op651_id(11) and source_span_id in ('stale-rework', 'fresh-rework')),
  0::bigint, 'nonterminal lifecycle observations leave span retention to the automation page');

select * from finish();
rollback;
