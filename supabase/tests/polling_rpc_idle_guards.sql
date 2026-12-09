begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- Count rows this transaction inserted, updated or deleted in application
-- schemas, so each idle call can prove which writes it made.
-- pg_stat_xact_user_tables reports only this transaction.
create function pg_temp.app_writes() returns bigint language sql as $$
  select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::bigint
  from pg_stat_xact_user_tables where schemaname in ('public', 'internal');
$$;
create function pg_temp.mark_writes() returns void language sql as $$
  select set_config('wallie.test_write_mark', pg_temp.app_writes()::text, true);
$$;
create function pg_temp.writes_since_mark() returns bigint language sql as $$
  select pg_temp.app_writes() - current_setting('wallie.test_write_mark')::bigint;
$$;

-- The public contracts do not change.
create temp table guarded_rpc(signature regprocedure primary key, result text not null);
insert into guarded_rpc values
  ('public.enqueue_due_github_pr_refreshes(integer,uuid)', 'integer'),
  ('public.list_factory_workflow_branch_repository_bases()', 'TABLE(root_session_id uuid, workspace_id uuid, factory_id uuid, group_id uuid, generation bigint, repository_id uuid, repository_full_name text, repository_numeric_id bigint, installation_id uuid, installation_numeric_id bigint, base_branch text, requires_observation boolean)'),
  ('public.dispatch_next_factory_workflow_review_repair()', 'boolean'),
  ('public.claim_factory_workflow_authoring_dispatch(uuid)', 'jsonb'),
  ('public.dispatch_next_factory_workflow_repository_validation()', 'boolean'),
  ('public.dispatch_next_factory_workflow_exact_review(uuid)', 'jsonb');
select is(pg_get_function_result(signature), result, signature::text || ' keeps its return type') from guarded_rpc;
select ok(proc.prosecdef and proc.provolatile = 'v' and proc.proconfig = array['search_path=""'],
  signature::text || ' stays a volatile definer with an empty search_path')
from guarded_rpc join pg_proc proc on proc.oid = guarded_rpc.signature;
select ok(has_function_privilege('service_role', signature, 'EXECUTE')
    and not has_function_privilege('authenticated', signature, 'EXECUTE')
    and not has_function_privilege('anon', signature, 'EXECUTE')
    and not exists (select 1 from pg_proc proc cross join lateral aclexplode(proc.proacl) acl
      where proc.oid = guarded_rpc.signature and acl.grantee = 0),
  signature::text || ' is still executable only by the service role')
from guarded_rpc;
select is((select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in (
    'enqueue_due_github_pr_refreshes', 'list_factory_workflow_branch_repository_bases',
    'dispatch_next_factory_workflow_review_repair', 'claim_factory_workflow_authoring_dispatch',
    'dispatch_next_factory_workflow_repository_validation', 'dispatch_next_factory_workflow_exact_review')),
  6::bigint, 'no guarded RPC gained an overload');

-- Browser roles are still rejected.
set local role authenticated;
select throws_ok($$select public.enqueue_due_github_pr_refreshes(20, null)$$, '42501', null,
  'a signed-in browser cannot enqueue PR refreshes');
select throws_ok($$select * from public.list_factory_workflow_branch_repository_bases()$$, '42501', null,
  'a signed-in browser cannot list branch repository bases');
select throws_ok($$select public.dispatch_next_factory_workflow_review_repair()$$, '42501', null,
  'a signed-in browser cannot dispatch review repairs');
select throws_ok($$select public.claim_factory_workflow_authoring_dispatch(gen_random_uuid())$$, '42501', null,
  'a signed-in browser cannot claim authoring dispatches');
select throws_ok($$select public.dispatch_next_factory_workflow_repository_validation()$$, '42501', null,
  'a signed-in browser cannot dispatch repository validation');
select throws_ok($$select public.dispatch_next_factory_workflow_exact_review(gen_random_uuid())$$, '42501', null,
  'a signed-in browser cannot dispatch exact reviews');
reset role;
set local role anon;
select throws_ok($$select public.enqueue_due_github_pr_refreshes(20, null)$$, '42501', null,
  'an anonymous caller cannot enqueue PR refreshes');
reset role;

-- Fixture-based scenarios run first, as in the tests that own the fixtures.

-- Branch bases, repository validation, exact review and review repair: a real
-- multi-repository workflow reaches each full dispatcher.
savepoint repository_workflow;
\set op651_fixture_namespace 65720000
\set op653_test_validation_seconds 600
\ir fixtures/factory_workflow_repository_delivery.psql

select ok((select count(*) = 1 and bool_and(base.repository_id = pg_temp.op651_id(62) and base.requires_observation
    and base.base_branch is not null and base.root_session_id = owner."sessionId")
  from observed_repository base cross join multi_owner owner),
  'the running workflow listed exactly its unobserved secondary repository base');
select is((select count(*) from public.list_factory_workflow_branch_repository_bases()), 0::bigint,
  'a pinned repository base is not listed again');
select is(public.dispatch_next_factory_workflow_repository_validation(), false,
  'a repository whose validation job is running is not dispatched again');
select is((select count(*) from internal.factory_workflow_repository_validation_jobs marker
    join multi_owner owner on owner."sessionId" = marker.root_session_id), 1::bigint,
  'the earlier dispatch admitted exactly one validation job');

select is(public.dispatch_next_factory_workflow_exact_review(pg_temp.op651_id(491)), null::jsonb,
  'no review is dispatched before the workflow reaches its review node');
select is(public.dispatch_next_factory_workflow_review_repair(), false,
  'no repair is dispatched before any review reports findings');

select is(pg_temp.finish_multi_validation(), true, 'the secondary validation passes');
create temp table secondary_lease as
select public.claim_factory_workflow_repository_delivery(root_session_id, workspace_id, factory_id, generation,
  ownership_token, join_id, repository_id) as claim from public.list_factory_workflow_repository_deliveries();
select is((select public.settle_factory_workflow_repository_delivery(
    owner."sessionId", owner.workspace_id, owner.factory_id, owner.execution_generation, owner.ownership_token,
    (receipt->>'joinId')::uuid, pg_temp.op651_id(62), (lease.claim->>'leaseId')::uuid, 'adopt',
    (lease.claim#>>'{target,repository_numeric_id}')::bigint, lease.claim#>>'{intent,retained_ref}', repeat('4', 40))
  from multi_owner owner cross join multi_join cross join secondary_lease lease), 'adopted',
  'the secondary repository is delivered and the join completes');

create temp table dispatched_review as
select public.dispatch_next_factory_workflow_exact_review(pg_temp.op651_id(491)) as claim;
select ok((select claim->>'created' = 'true' and (claim->>'occurrenceId')::uuid = occurrence.occurrence_id
    and (claim->>'rootSessionId')::uuid = owner."sessionId"
  from dispatched_review cross join multi_owner owner
  join internal.factory_workflow_node_occurrences occurrence
    on occurrence.root_session_id = owner."sessionId" and occurrence.node_kind = 'review'),
  'the admitted review occurrence is dispatched to the permit holder');
select is(public.dispatch_next_factory_workflow_exact_review(pg_temp.op651_id(492)), null::jsonb,
  'a review with an issued attempt is not dispatched to another permit');

select ok((select public.record_factory_workflow_exact_review(owner."sessionId", owner.workspace_id, owner.factory_id,
    owner.execution_generation, owner.ownership_token, (claim->>'reviewId')::uuid, (claim->>'reviewRunId')::uuid,
    pg_temp.op651_id(491), (claim->>'checkpointRunId')::uuid, claim->>'commitSha', claim->>'treeSha',
    '{"version":1,"verdict":"findings","findings":[{"ruleId":"tests","message":"Add a regression test."}]}') is not null
  from multi_owner owner cross join dispatched_review), 'the exact review reports findings');
select is(public.dispatch_next_factory_workflow_review_repair(), true, 'the findings report is dispatched for repair');
select is((select count(*) from internal.factory_workflow_repair_dispatch_outcomes outcome
    join multi_owner owner on owner."sessionId" = outcome.root_session_id), 1::bigint,
  'the repair dispatch records exactly one outcome');
select is(public.dispatch_next_factory_workflow_review_repair(), false, 'a settled report is not dispatched again');
rollback to repository_workflow;

-- Authoring dispatch: due, replayed and expired leases still reach the full claim.
savepoint authoring;
\set op651_fixture_namespace 65730000
\set op651_open_groups false
\set op651_parallel_only true
\unset op652_join_evidence
\ir fixtures/factory_workflow_branch.psql
\ir fixtures/factory_workflow_authored_setup.psql

select is(public.claim_factory_workflow_authoring_dispatch(pg_temp.op651_id(210)), null::jsonb,
  'nothing is claimed before the preparation checkpoint records a handoff');
create temp table preparation as
select session_id, job_id, pg_temp.adopt_source_checkpoint(session_id, job_id) as run_id from authored_session;
select is((select count(*) from internal.factory_workflow_authoring_dispatches dispatch
    join preparation using (session_id) where dispatch.completed_at is null), 1::bigint,
  'the adopted preparation records one outstanding handoff');
create temp table first_lease as
select public.claim_factory_workflow_authoring_dispatch(pg_temp.op651_id(210)) as claim;
select ok((select claim->>'nodeId' = 'old.checkpoint' and (claim->>'inputRunId')::uuid = preparation.run_id
    and (claim->>'leaseId')::uuid = pg_temp.op651_id(210)
  from first_lease cross join preparation), 'a due unleased handoff is claimed');
select is(public.claim_factory_workflow_authoring_dispatch(pg_temp.op651_id(210)), (select claim from first_lease),
  'the lease holder replays its exact lease');
select is(public.claim_factory_workflow_authoring_dispatch(pg_temp.op651_id(211)), null::jsonb,
  'another worker cannot claim a live lease');
update internal.factory_workflow_authoring_dispatches dispatch set lease_expires_at = clock_timestamp() - interval '1 second'
from preparation where dispatch.session_id = preparation.session_id;
create temp table resumed_lease as
select public.claim_factory_workflow_authoring_dispatch(pg_temp.op651_id(211)) as claim;
select ok((select resumed.claim->>'leaseId' = pg_temp.op651_id(211)::text
    and resumed.claim->>'occurrenceId' = first.claim->>'occurrenceId'
  from resumed_lease resumed cross join first_lease first), 'another worker claims a handoff whose lease expired');
rollback to authoring;

-- Make the shared database idle inside this transaction. All changes roll back.
update public.agent_jobs set status = 'canceled' where status in ('queued', 'started', 'running');
update public.agent_runs set status = 'canceled' where status in ('queued', 'started', 'running');
select ok(not exists (select 1 from public.session_pr_sync sync
    join public.session_pr_epochs e on e.id = sync.current_epoch_id and e.session_id = sync.session_id
    join public.sessions s on s.id = sync.session_id where s.archived_at is null and e.pr_number is not null),
  'idle: no live session has a pull request');
select ok(not exists (select 1 from internal.factory_workflow_executions where lifecycle_status = 'running'),
  'idle: no workflow execution is running');
select ok(not exists (select 1 from internal.factory_workflow_authoring_dispatches where completed_at is null),
  'idle: no authoring dispatch is outstanding');

-- Housekeeping that ran on every idle call still runs.
insert into internal.github_pr_refresh_deliveries(installation_id, github_repository_id, delivery_id, received_at) values
  (920001, 920002, 'polling-guard-expired', clock_timestamp() - interval '8 days'),
  (920001, 920002, 'polling-guard-retained', clock_timestamp() - interval '1 day');
set local role service_role;
select pg_temp.mark_writes();
select is(public.enqueue_due_github_pr_refreshes(20, null), 0, 'idle: PR refresh enqueues nothing');
select is(pg_temp.writes_since_mark(), 1::bigint, 'idle: PR refresh writes only the delivery prune');
select is(public.enqueue_due_github_pr_refreshes(20, 'b1b2c3d4-0001-4000-8000-000000000001'), 0,
  'idle: a workspace-scoped PR refresh enqueues nothing');
select throws_ok($$select public.enqueue_due_github_pr_refreshes(101, null)$$, '22023', 'Invalid refresh limit.',
  'idle: an oversized refresh limit is still rejected');
select throws_ok($$select public.enqueue_due_github_pr_refreshes(null, null)$$, '22023', 'Invalid refresh limit.',
  'idle: a null refresh limit is still rejected');

select pg_temp.mark_writes();
select is((select count(*) from public.list_factory_workflow_branch_repository_bases()), 0::bigint,
  'idle: no branch repository base is listed');
select is(public.dispatch_next_factory_workflow_review_repair(), false, 'idle: no review repair is dispatched');
select is(public.claim_factory_workflow_authoring_dispatch(gen_random_uuid()), null::jsonb,
  'idle: no authoring dispatch is claimed');
select is(public.claim_factory_workflow_authoring_dispatch(null), null::jsonb,
  'idle: a null authoring lease still returns null');
select is(public.dispatch_next_factory_workflow_repository_validation(), false,
  'idle: no repository validation is dispatched');
select is(public.dispatch_next_factory_workflow_exact_review(gen_random_uuid()), null::jsonb,
  'idle: no exact review is dispatched');
select is(public.dispatch_next_factory_workflow_exact_review(null), null::jsonb,
  'idle: a null review permit still returns null');
select is(pg_temp.writes_since_mark(), 0::bigint, 'idle: the workflow dispatchers write nothing');

reset role;

select results_eq($$select delivery_id from internal.github_pr_refresh_deliveries
    where installation_id = 920001 order by delivery_id$$,
  array['polling-guard-retained'], 'idle: the refresh prune still removes only week-old deliveries');
-- PR refreshes: each candidate state still reaches the full sweep.
savepoint pr_refresh;
insert into internal.workspace_issue_counters as counters(workspace_id, last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid, coalesce(max(number), 0)
from public.sessions where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
on conflict (workspace_id) do update set last_issue_number = greatest(counters.last_issue_number, excluded.last_issue_number);
create function pg_temp.pr_fixture(label text) returns uuid language plpgsql as $$
declare
  fixture record;
  owner public.sessions;
  selected public.session_job_git_inputs;
  started uuid;
  claim uuid;
  retained text;
begin
  select * into strict fixture from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001',
    label, 'Synchronize accepted code', 'codex', 'gpt-5.5', null, null, '12b2c3d4-0001-4000-8000-000000000001', null);
  select s.* into strict owner from public.sessions s where s.id = fixture.session_id;
  update public.agent_jobs set git_continuity_release_revision = (select revision from public.get_git_continuity_release_state()),
    status = 'running', attempt_count = 1 where id = fixture.job_id;
  started := public.start_session_job_attempt(fixture.job_id, 1, owner.current_stage_id, owner.current_artifact_version,
    'codex', 'gpt-5.5', 'project', 'wallie/canonical-source-' || fixture.job_id::text);
  select * into selected from public.session_job_git_inputs where job_id = fixture.job_id;
  perform public.pin_session_job_git_input(fixture.job_id, 1, started, '12b2c3d4-0001-4000-8000-000000000001',
    coalesce(selected.base_branch, 'main'), coalesce(selected.input_sha, repeat('a', 40)));
  select * into strict selected from public.session_job_git_inputs where job_id = fixture.job_id;
  if not public.prepare_session_source_and_checkpoint_publication(started, selected.repository_id,
    selected.base_branch, selected.input_sha, repeat('b', 40), 'Canonical source checkpoint', 'PR body', '',
    encode(extensions.digest('canonical source'::bytea, 'sha256'), 'hex'), encode('canonical source'::bytea, 'base64'),
    owner.current_artifact_version, 'Review this canonical checkpoint') then
    raise exception 'Canonical source preparation failed';
  end if;
  claim := public.claim_session_checkpoint_publication(started);
  select retained_ref into retained from public.session_checkpoint_publications where run_id = started;
  if claim is null or not public.adopt_session_checkpoint_publication(started, claim, retained,
    case when retained is not null then repeat('b', 40) end) then raise exception 'Canonical source adoption failed'; end if;
  return fixture.session_id;
end;
$$;
create function pg_temp.pr_open(p_session uuid, p_number integer) returns boolean language plpgsql as $$
declare operation public.session_pr_operations; receipt uuid; url text;
begin
  perform public.claim_session_pr_sync(p_session);
  select o.* into strict operation from public.session_pr_operations o where o.session_id = p_session and o.status = 'claimed';
  url := 'https://github.com/' || (select repository_full_name from public.session_pr_epochs where id = operation.epoch_id)
    || '/pull/' || p_number::text;
  receipt := public.begin_session_pr_sync_observation(operation.id, operation.claim_id, p_number, url);
  return public.finish_session_pr_sync(operation.id, operation.claim_id, operation.desired_sha, operation.desired_fence_sha,
    p_number, url, 'open', false, operation.desired_sha, clock_timestamp(), receipt);
end;
$$;
create function pg_temp.pr_collect(p_session uuid) returns boolean language plpgsql as $$
declare claim jsonb;
begin
  claim := public.claim_github_pr_refresh('b1b2c3d4-0001-4000-8000-000000000001');
  if claim->>'session_id' is distinct from p_session::text then raise exception 'Unexpected refresh claim'; end if;
  return public.finish_github_pr_refresh(p_session, (claim->>'claim_token')::uuid, repeat('b', 40), repeat('a', 40),
    '{"githubAccess":"available"}');
end;
$$;
select ok((select revision = 1 from public.save_delivery_policy('b1b2c3d4-0001-4000-8000-000000000001',
  (select id from public.pipelines where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001' and is_default),
  'a1b2c3d4-0001-4000-8000-000000000001', 0, jsonb_build_object('version', 1, 'deliveryMode', 'code',
    'requiredChecks', jsonb_build_array('CI'), 'minimumApprovals', 1, 'requireCodeOwnerReview', false,
    'requireResolvedThreads', true, 'requiredEvidence', jsonb_build_array('tests'), 'freshnessSeconds', 3600,
    'requireArtifactApprovalForDelivery', true))), 'the workspace delivers code through a delivery policy');
create temp table pr_session as select pg_temp.pr_fixture('Polling guard PR') as id;
select is(public.enqueue_due_github_pr_refreshes(20, null), 0, 'a session without a PR number is not refreshed');
select ok((select pg_temp.pr_open(id, 70701) from pr_session), 'the session opens its canonical pull request');
select is(public.enqueue_due_github_pr_refreshes(20, gen_random_uuid()), 0,
  'a sweep scoped to another workspace leaves the PR alone');
select is(public.enqueue_due_github_pr_refreshes(20, 'b1b2c3d4-0001-4000-8000-000000000001'), 1,
  'a PR with no refresh state is enqueued by a workspace-scoped sweep');
select is((select status from public.session_pr_refresh_queue where session_id = (select id from pr_session)), 'pending',
  'the sweep leaves pending refresh work');
select is(public.enqueue_due_github_pr_refreshes(20, null), 0, 'pending refresh work is not enqueued again');
select ok((select pg_temp.pr_collect(id) from pr_session), 'the collector records a current refresh');
select is(public.enqueue_due_github_pr_refreshes(20, null), 0, 'a current refresh that is not due is left alone');
update public.session_pr_refresh_queue set next_attempt_at = clock_timestamp() - interval '1 second'
where session_id = (select id from pr_session);
select is(public.enqueue_due_github_pr_refreshes(20, null), 1, 'a due current refresh is enqueued');
select ok((select pg_temp.pr_collect(id) from pr_session), 'the collector records the next current refresh');
update public.sessions set artifact_review_revision = artifact_review_revision + 1 where id = (select id from pr_session);
select is(public.enqueue_due_github_pr_refreshes(20, null), 1, 'a current refresh whose context changed is enqueued');
select ok((select pg_temp.pr_collect(id) from pr_session), 'the collector records a refresh for the new context');
update public.session_pr_refresh_queue set next_attempt_at = clock_timestamp() - interval '1 second'
where session_id = (select id from pr_session);
update public.sessions set archived_at = clock_timestamp() where id = (select id from pr_session);
select is(public.enqueue_due_github_pr_refreshes(20, null), 0, 'an archived session is not refreshed');
rollback to pr_refresh;

-- pgTAP numbers tests from a sequence, but its current-test counter rolls back
-- with a savepoint. End outside a savepoint so finish() reports every test.
select is((select count(*) from pg_proc where prosrc like '%Polling idle guard%'), 6::bigint,
  'six polling RPCs carry the idle guard');

select * from finish();
rollback;
