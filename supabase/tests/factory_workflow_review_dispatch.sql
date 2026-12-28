-- The exact-review and review-repair dispatchers serve every workspace from one
-- bounded batch. A workflow that cannot be served must not hold up the others.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
\set op651_fixture_namespace 65430000
\set op651_open_groups false
\set op651_parallel_only true
\set op652_join_evidence true
\ir fixtures/factory_workflow_branch.psql

-- A second manager starts one workflow and later leaves the workspace.
insert into auth.users(id, email) values (pg_temp.op651_id(2), 'op651-review-dispatch@example.test');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.op651_id(22), pg_temp.op651_id(11), pg_temp.op651_id(2), 'human', 'admin');

create temp table review_graph as
select pin.workspace_id, pin.factory_id, revision.canonical_digest, registered.graph_revision_id
from branch_owner ordinary
join public.session_factory_admission_inputs pin on pin.session_id = ordinary."sessionId"
join public.factory_definition_revisions revision on revision.id = pin.definition_revision_id
join branch_graphs graph on graph.scenario = ordinary.scenario
cross join lateral (select graph.body::jsonb as plan) source
cross join lateral (select (source.plan || jsonb_build_object(
  'nodes', (source.plan->'nodes') || jsonb_build_array(
    jsonb_build_object('id', 'review.final', 'kind', 'review', 'reviewerPromptRevisionId', pg_temp.op651_id(91),
      'ruleIds', '["scope"]'::jsonb, 'repair',
      '{"edgeId":"review.repair","maxRepairs":2,"eligibleRuleIds":["scope"]}'::jsonb)),
  'edges', (source.plan->'edges') || jsonb_build_array(
    '{"id":"inspect.join","kind":"next","from":"join.finish","to":"review.final"}'::jsonb)))::text as body) reviewed
cross join lateral public.register_factory_workflow_graph_revision(pin.workspace_id, pin.factory_id,
  pin.definition_revision_id, pin.definition_digest, reviewed.body,
  encode(sha256(convert_to(reviewed.body, 'UTF8')), 'hex')) registered
where ordinary.scenario = 'parallel';

-- Drive one workflow through both branches and its join, up to a due review.
create function pg_temp.reach_review(p_slot integer, p_member_slot integer) returns uuid language plpgsql as $$
declare
  graph review_graph;
  root record;
  owner record;
  fork record;
  child record;
  receipt jsonb;
  claim jsonb;
  job public.agent_jobs;
  outcome_ids uuid[] := '{}';
  source_run uuid;
  lease uuid;
  ref text;
begin
  select * into strict graph from review_graph;
  select created.* into strict root from public.create_session_command_once(graph.workspace_id,
    pg_temp.op651_id(p_member_slot), pg_temp.op651_id(p_slot), repeat('c', 64), graph.canonical_digest,
    'Reviewed workflow ' || p_slot, 'Integrate both branches.', 'codex', 'gpt-5.5', '{}',
    selected_stage_ids => array[pg_temp.op651_id(32)], target_factory_id => graph.factory_id) created;
  source_run := pg_temp.adopt_source_checkpoint(root.session_id, root.job_id);
  select started.* into strict owner from public.start_factory_workflow_graph_execution(root.session_id,
    graph.workspace_id, graph.factory_id, graph.graph_revision_id, source_run) started;
  select opened.* into strict fork from public.open_factory_workflow_branch_group(root.session_id, graph.workspace_id,
    graph.factory_id, owner.execution_generation, owner.ownership_token, owner.entry_occurrence_id, source_run) opened;
  for child in
    select edge.id as edge_id, edge.output, admitted.*
    from (values ('run.required', repeat('b', 40)), ('run.optional', repeat('c', 40))) edge(id, output)
    cross join lateral public.admit_factory_workflow_branch_slot(root.session_id, graph.workspace_id, graph.factory_id,
      owner.execution_generation, owner.ownership_token, fork.group_id, edge.id) admitted
  loop
    update public.agent_jobs set status = 'running', attempt_count = 1,
      git_continuity_release_revision = (select revision from public.get_git_continuity_release_state())
    where id = child.job_id;
    perform pg_temp.adopt_branch_code(child.child_session_id, child.job_id, child.output);
    perform pg_temp.approve_branch(child.child_session_id);
    outcome_ids := outcome_ids || (select recorded.outcome_id from public.record_factory_workflow_branch_outcome(
      root.session_id, graph.workspace_id, graph.factory_id, owner.execution_generation, owner.ownership_token,
      fork.group_id, child.edge_id, child.job_id, 1, child.run_id) recorded);
  end loop;

  receipt := public.enqueue_factory_workflow_join_for_user(root.session_id, graph.workspace_id, graph.factory_id,
    pg_temp.op651_id(1), owner.execution_generation, gen_random_uuid(), fork.group_id, source_run, outcome_ids);
  select * into strict job from public.claim_next_agent_job(false, 3, 'node');
  if job.id is distinct from (receipt->>'jobId')::uuid then raise exception 'Claimed an unrelated job'; end if;
  claim := public.start_factory_workflow_join_attempt(job.id, job.workspace_id, job.session_id, job.attempt_count,
    clock_timestamp() + interval '10 minutes');
  perform public.record_active_factory_workflow_join_candidate(root.session_id, graph.workspace_id, graph.factory_id,
    (claim->>'generation')::bigint, (claim->>'ownershipToken')::uuid, (claim->>'joinId')::uuid, job.id,
    (claim->>'runId')::uuid, job.attempt_count, repeat('e', 40), repeat('f', 40),
    encode(sha256(convert_to('Joined bundle fixture', 'UTF8')), 'hex'));
  perform public.pin_session_validation_plan((claim->>'runId')::uuid, repeat('e', 40), repeat('f', 40),
    '{"version":1,"commands":[{"key":"tests","command":"pnpm test","timeoutSeconds":30,"reports":[]}]}');
  perform internal.record_session_validation_evidence((claim->>'runId')::uuid, repeat('e', 40), repeat('f', 40),
    jsonb_build_array(jsonb_build_object('key', 'tests', 'command', 'pnpm test', 'provenance', 'harness',
      'status', 'passed', 'exitCode', 0, 'startedAt', clock_timestamp(), 'completedAt', clock_timestamp(),
      'commitSha', repeat('e', 40), 'treeSha', repeat('f', 40), 'finalCommitSha', repeat('e', 40),
      'finalTreeSha', repeat('f', 40), 'reportKeys', '[]'::jsonb, 'missingRequiredReports', '[]'::jsonb)));
  if not public.prepare_run_source_and_checkpoint_publication((claim->>'runId')::uuid, pg_temp.op651_id(34), 'main',
    repeat('a', 40), repeat('e', 40), '', encode(sha256(convert_to('Joined bundle fixture', 'UTF8')), 'hex'),
    encode(convert_to('Joined bundle fixture', 'UTF8'), 'base64'), (claim->>'artifactVersion')::integer,
    'Joined output with exact validation.', (claim->>'deadlineAt')::timestamptz) then
    raise exception 'The join publication was not prepared.';
  end if;
  lease := public.claim_session_checkpoint_publication((claim->>'runId')::uuid);
  select publication.retained_ref into strict ref from public.session_checkpoint_publications publication
  where publication.run_id = (claim->>'runId')::uuid;
  if not public.adopt_session_checkpoint_publication((claim->>'runId')::uuid, lease, ref, repeat('e', 40)) then
    raise exception 'The join was not adopted.';
  end if;
  if not exists (select 1 from internal.factory_workflow_node_occurrences occurrence
    where (occurrence.root_session_id, occurrence.node_kind) = (root.session_id, 'review')) then
    raise exception 'The join did not admit its review.';
  end if;
  return root.session_id;
end;
$$;

-- Report one eligible finding on the review a dispatch claimed.
create function pg_temp.report_finding(p_claim jsonb, p_permit uuid) returns uuid language sql as $$
  select public.record_factory_workflow_exact_review((p_claim->>'rootSessionId')::uuid, (p_claim->>'workspaceId')::uuid,
    (p_claim->>'factoryId')::uuid, (p_claim->>'generation')::bigint, (p_claim->>'ownershipToken')::uuid,
    (p_claim->>'reviewId')::uuid, (p_claim->>'reviewRunId')::uuid, p_permit, (p_claim->>'checkpointRunId')::uuid,
    p_claim->>'commitSha', p_claim->>'treeSha',
    '{"version":1,"verdict":"findings","findings":[{"ruleId":"scope","message":"Check scope."}]}')
$$;

create temp table reviewed(label text primary key, session_id uuid not null, claim jsonb);
insert into reviewed(label, session_id) select 'unauthorized', pg_temp.reach_review(301, 22);
update reviewed set claim = public.dispatch_next_factory_workflow_exact_review(pg_temp.op651_id(401))
where label = 'unauthorized';
insert into reviewed(label, session_id) select 'eligible', pg_temp.reach_review(302, 21);
update reviewed set claim = public.dispatch_next_factory_workflow_exact_review(pg_temp.op651_id(402))
where label = 'eligible';
select ok((select count(*) = 2 and bool_and((claim->>'rootSessionId')::uuid = session_id) from reviewed),
  'each workflow receives its own exact review');
select ok(pg_temp.report_finding(claim, pg_temp.op651_id(401)) is not null, 'the first review reports an eligible finding')
from reviewed where label = 'unauthorized';
select ok(pg_temp.report_finding(claim, pg_temp.op651_id(402)) is not null, 'a later review reports an eligible finding')
from reviewed where label = 'eligible';
update public.workspace_members set is_active = false where id = pg_temp.op651_id(22);

select lives_ok($$select public.dispatch_next_factory_workflow_review_repair()$$,
  'a workflow that lost its execution authority does not abort the shared repair dispatcher');
select lives_ok($$select public.dispatch_next_factory_workflow_review_repair()$$,
  'the next maintenance pass moves on to another workflow');
select is((select public.read_factory_workflow_exact_review_progress(session_id, (claim->>'workspaceId')::uuid,
    (claim->>'factoryId')::uuid, (claim->>'occurrenceId')::uuid) from reviewed where label = 'unauthorized'),
  '{"status":"blocked","code":"stale_review"}'::jsonb, 'the unauthorized workflow reports why it stopped');
select is((select count(*) from internal.factory_workflow_review_repairs repair
  join reviewed on reviewed.session_id = repair.root_session_id where reviewed.label = 'eligible'), 1::bigint,
  'the later eligible workflow receives its repair');
select is((select count(*) from internal.factory_workflow_review_repairs repair
  join reviewed on reviewed.session_id = repair.root_session_id where reviewed.label = 'unauthorized'), 0::bigint,
  'no repair is admitted without execution authority');

-- Clear the queued repair, then fill the review batch with archived roots.
select public.control_factory_workflow_lifecycle(session_id, pg_temp.op651_id(11), (claim->>'factoryId')::uuid,
  (claim->>'generation')::bigint, gen_random_uuid(), 'cancel') from reviewed;
create temp table archived_reviews as
select pg_temp.reach_review(slot, 21) as session_id from generate_series(311, 326) slot;
select archived.job_ids from archived_reviews root
cross join lateral public.archive_session_job_attempts(root.session_id, pg_temp.op651_id(11), 'Archived by a member.') archived;
create temp table later_review as select pg_temp.reach_review(327, 21) as session_id;
create temp table fair_dispatch as
select pass, public.dispatch_next_factory_workflow_exact_review(pg_temp.op651_id(410 + pass)) as claim
from generate_series(1, 2) pass;
select is((select (claim->>'rootSessionId')::uuid from fair_dispatch where claim is not null),
  (select session_id from later_review),
  'sixteen archived workflows with a due review do not hide a later workflow');
update public.sessions set archived_at = null where id = (select session_id from archived_reviews limit 1);
create temp table resumed_dispatch as
select public.dispatch_next_factory_workflow_exact_review(pg_temp.op651_id(420 + pass)) as claim
from generate_series(1, 2) pass;
select is((select count(*) from resumed_dispatch where claim is not null
  and (claim->>'rootSessionId')::uuid in (select session_id from archived_reviews)), 1::bigint,
  'an unarchived workflow still receives its review');

select * from finish();
rollback;
