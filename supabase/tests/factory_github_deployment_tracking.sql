begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.gh_id(slot integer) returns uuid language sql immutable as $$
  select ('59400000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.gh_factory() returns uuid language sql stable as $$
  select id from public.factories where workspace_id = pg_temp.gh_id(4) and is_default
$$;
create function pg_temp.gh_sha(letter text) returns text language sql immutable as $$
  select repeat(letter, 40)
$$;

insert into auth.users(id, email) values
  (pg_temp.gh_id(1), 'github-deploy-owner@example.test'),
  (pg_temp.gh_id(2), 'github-deploy-member@example.test');
insert into public.workspaces(id, slug, name) values
  (pg_temp.gh_id(4), 'github-deployment-fixture', 'GitHub deployments');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.gh_id(11), pg_temp.gh_id(4), pg_temp.gh_id(1), 'human', 'owner'),
  (pg_temp.gh_id(12), pg_temp.gh_id(4), pg_temp.gh_id(2), 'human', 'member');
select public.grant_factory_membership(pg_temp.gh_id(4), pg_temp.gh_factory(),
  pg_temp.gh_id(1), pg_temp.gh_id(12), 'member');
select public.create_factory(pg_temp.gh_id(4), pg_temp.gh_id(1), 'Untracked factory', 'untracked');
create function pg_temp.gh_untracked() returns uuid language sql stable as $$
  select id from public.factories where workspace_id = pg_temp.gh_id(4) and slug = 'untracked'
$$;
select public.grant_factory_membership(pg_temp.gh_id(4), pg_temp.gh_untracked(),
  pg_temp.gh_id(1), pg_temp.gh_id(12), 'member');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.gh_id(21), pg_temp.gh_id(4), 59400001,
  'https://github.test/installations/59400001', 59400, 'Organization', 'github-deploy-fixture', '{"deployments":"read"}');
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id,
  name, full_name, private, html_url, default_branch)
values
  (pg_temp.gh_id(22), pg_temp.gh_id(4), pg_temp.gh_factory(), pg_temp.gh_id(21),
    594001, 'web', 'fixture/web', true, 'https://github.test/fixture/web', 'main'),
  (pg_temp.gh_id(23), pg_temp.gh_id(4), pg_temp.gh_untracked(), pg_temp.gh_id(21),
    594002, 'other', 'fixture/other', true, 'https://github.test/fixture/other', 'main');

create function pg_temp.gh_status(
  p_deployment bigint, p_status bigint, p_outcome text, p_sha text, p_at timestamptz,
  p_environment text default 'production', p_repo bigint default 594001
) returns jsonb language sql as $$
  select public.ingest_factory_github_deployment_status(59400001, p_repo, p_deployment, p_status,
    p_environment, p_outcome, p_sha, p_at) -> 0
$$;

-- Activation ---------------------------------------------------------------

select is(pg_temp.gh_status(1, 10, 'succeeded', pg_temp.gh_sha('a'), '2026-01-01T00:00:00Z', 'preview') ->> 'disposition',
  'untracked_environment', 'a deployment outside production never creates a source');
select is((select count(*) from internal.factory_deployment_sources where workspace_id = pg_temp.gh_id(4)), 0::bigint,
  'an untracked environment leaves no source or deployment identity');
select is(public.ingest_factory_github_deployment_status(59400099, 594001, 1, 10, 'production', 'pending',
  pg_temp.gh_sha('a'), '2026-01-01T00:00:00Z'), '[]'::jsonb,
  'an installation Wallie does not know records nothing');
select throws_ok($$select pg_temp.gh_status(1, 10, 'unknown', pg_temp.gh_sha('a'), '2026-01-01T00:00:00Z')$$,
  '22023', 'Invalid GitHub deployment status.', 'GitHub states map to pending, failed, or succeeded only');
select throws_ok($$select pg_temp.gh_status(1, 10, 'pending', pg_temp.gh_sha('a'), '2026-01-01T00:00:00Z', 'Production')$$,
  '22023', 'Invalid GitHub deployment status.', 'environment names arrive normalized');

create temp table gh_receipts(label text primary key, result jsonb);
insert into gh_receipts values
  ('first pending', pg_temp.gh_status(1, 10, 'pending', pg_temp.gh_sha('a'), '2026-01-01T00:00:00Z'));
select is((select result->>'disposition' from gh_receipts where label = 'first pending'), 'recorded',
  'the first production status is recorded');
select ok((select kind = 'github' and provider = 'github' and provider_project_id = '594001'
    and environment = 'production' and provider_time_authoritative
    and service_principal_id is null and execution_grant_id is null and approved_by_member_id is null
  from internal.factory_deployment_sources where workspace_id = pg_temp.gh_id(4)),
  'the built-in GitHub source trusts provider time and has no reporter grant');
select ok((select provider_revision_id = 10 and admission_id is null and service_principal_id is null and revision = 1
  from internal.factory_deployment_observation_revisions where id = (
    select (result->>'observationId')::uuid from gh_receipts where label = 'first pending')),
  'a webhook observation keeps the GitHub status ID instead of an admission');
select throws_ok($$insert into internal.factory_deployment_sources(workspace_id, factory_id, repository_id, kind,
    provider, provider_project_id, environment, provider_time_authoritative)
  values (pg_temp.gh_id(4), pg_temp.gh_factory(), pg_temp.gh_id(22), 'reported', 'vercel', 'web', 'staging', false)$$,
  '23514', null, 'a reported source still requires its reporter grant');

-- Replay, conflicts, ordering ---------------------------------------------

insert into gh_receipts values
  ('replay', pg_temp.gh_status(1, 10, 'pending', pg_temp.gh_sha('a'), '2026-01-01T00:00:00Z')),
  ('success', pg_temp.gh_status(1, 12, 'succeeded', pg_temp.gh_sha('a'), '2026-01-01T00:05:00Z')),
  ('late in progress', pg_temp.gh_status(1, 11, 'pending', pg_temp.gh_sha('a'), '2026-01-01T00:02:00Z'));
select is((select result->>'disposition' from gh_receipts where label = 'replay'), 'replayed',
  'a redelivered status returns the original observation');
select is((select result->>'observationId' from gh_receipts where label = 'replay'),
  (select result->>'observationId' from gh_receipts where label = 'first pending'),
  'the replay names the same immutable observation');
select throws_ok($$select pg_temp.gh_status(1, 10, 'failed', pg_temp.gh_sha('a'), '2026-01-01T00:00:00Z')$$,
  'PT409', 'This GitHub deployment status identifies a different observation.',
  'a status ID cannot change its facts');
select is((select result->>'disposition' from gh_receipts where label = 'late in progress'), 'stale',
  'an out-of-order older status cannot replace the newer success');
select ok((select outcome = 'succeeded' and revision = 2 and authoritative_occurred_at = '2026-01-01T00:05:00Z'
  from internal.factory_current_deployment_observations where workspace_id = pg_temp.gh_id(4)
    and external_deployment_id = '1'),
  'the success is current with GitHub''s time as the authoritative deploy time');
select is((select result->>'previousSourceSha' from gh_receipts where label = 'success'), null,
  'the first successful deployment has nothing to compare against');

-- Ancestor attribution -----------------------------------------------------

insert into public.pipelines(id, workspace_id, factory_id, name, is_default) values
  (pg_temp.gh_id(40), pg_temp.gh_id(4), pg_temp.gh_factory(), 'GitHub deploy fixture', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md) values
  (pg_temp.gh_id(41), pg_temp.gh_id(40), pg_temp.gh_id(4), 1, 'review', 'Review', 'Review the change.');

create function pg_temp.gh_merge(p_number integer, p_merge_time timestamptz, p_merge_sha text)
returns boolean language plpgsql as $$
declare
  repository public.github_repositories;
  session_id uuid := pg_temp.gh_id(1000 + p_number);
  epoch_id uuid := pg_temp.gh_id(2000 + p_number);
  branch_name text := 'wallie/sessions/' || session_id::text || '/' || epoch_id::text;
  pr_url text;
  observation_id uuid;
begin
  select * into strict repository from public.github_repositories where id = pg_temp.gh_id(22);
  pr_url := 'https://github.test/' || repository.full_name || '/pull/' || p_number::text;
  insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id,
    current_stage_id, github_repository_id, created_at)
  values(session_id, repository.workspace_id, repository.factory_id, p_number, 'GitHub deploy session',
    pg_temp.gh_id(11), pg_temp.gh_id(40), pg_temp.gh_id(41), repository.id, '2026-01-01T00:00:00Z');
  insert into public.session_git_roots(session_id, workspace_id, repository_id, repository_full_name, base_branch, initial_base_sha)
  values(session_id, repository.workspace_id, repository.id, repository.full_name, 'main', repeat('0', 40));
  insert into public.session_pr_epochs(id, session_id, workspace_id, epoch_number, repository_id, repository_full_name,
    github_repository_id, base_branch, branch_name, fence_branch, pr_number, pr_url, pr_state, is_draft, pr_head_sha)
  values(epoch_id, session_id, repository.workspace_id, 1, repository.id, repository.full_name, repository.repo_id,
    'main', branch_name, 'refs/wallie/fences/' || epoch_id::text, p_number, pr_url, 'open', false, repeat('e', 40));
  observation_id := public.begin_session_pr_observation(repository.workspace_id, repository.id, branch_name, p_number);
  return public.finish_session_pr_observation_with_merge(
    observation_id, pr_url, 'merged', false, repeat('e', 40), p_merge_time + interval '1 minute',
    p_merge_time, p_merge_sha, repeat('e', 40));
end;
$$;

select ok(pg_temp.gh_merge(301, '2026-01-02T00:00:00Z', pg_temp.gh_sha('b')), 'first merge is observed');
select ok(pg_temp.gh_merge(302, '2026-01-02T01:00:00Z', pg_temp.gh_sha('c')), 'second merge is observed');
insert into gh_receipts values
  ('second deploy', pg_temp.gh_status(2, 20, 'succeeded', pg_temp.gh_sha('c'), '2026-01-02T02:00:00Z'));
select is((select result->>'previousSourceSha' from gh_receipts where label = 'second deploy'), pg_temp.gh_sha('a'),
  'the receipt names the previous successful deployed commit to compare against');
select results_eq(
  $$select session_id from internal.current_factory_linked_deployment_deliveries
    where workspace_id = pg_temp.gh_id(4) order by session_id$$,
  $$values (pg_temp.gh_id(1302))$$,
  'without the compared range only the exact deployed merge commit links');

select throws_ok($$select public.record_factory_deployment_included_commits(
    (select (result->>'observationId')::uuid from gh_receipts where label = 'second deploy'), array['main'])$$,
  '22023', 'Invalid deployment commit list.', 'included commits must be full SHAs');
select throws_ok($$select public.record_factory_deployment_included_commits(
    (select (result->>'observationId')::uuid from gh_receipts where label = 'first pending'), array[pg_temp.gh_sha('b')])$$,
  'P0002', 'Successful GitHub deployment observation is unavailable.',
  'only a successful GitHub observation can credit included commits');
select is(public.record_factory_deployment_included_commits(
    (select (result->>'observationId')::uuid from gh_receipts where label = 'second deploy'),
    array[pg_temp.gh_sha('b'), pg_temp.gh_sha('c'), pg_temp.gh_sha('b')]), 2,
  'the compared range is stored once per commit');
select results_eq(
  $$select session_id, deployment_id, deployed_at from internal.current_factory_linked_deployment_deliveries
    where workspace_id = pg_temp.gh_id(4) order by session_id$$,
  $$select pg_temp.gh_id(1301), (result->>'deploymentId')::uuid, '2026-01-02T02:00:00Z'::timestamptz
      from gh_receipts where label = 'second deploy'
    union all
    select pg_temp.gh_id(1302), (result->>'deploymentId')::uuid, '2026-01-02T02:00:00Z'::timestamptz
      from gh_receipts where label = 'second deploy'$$,
  'a deployment credits every merge it shipped, not just its head commit');
select throws_ok($$delete from internal.factory_deployment_included_commits where workspace_id = pg_temp.gh_id(4)$$,
  '23514', 'Factory deployment evidence is immutable.', 'included commits are immutable evidence');

select ok(pg_temp.gh_merge(303, '2026-01-03T00:00:00Z', pg_temp.gh_sha('d')), 'a later merge is observed');
select public.record_factory_deployment_included_commits(
  (select (result->>'observationId')::uuid from gh_receipts where label = 'second deploy'), array[pg_temp.gh_sha('d')]);
select is((select count(*) from internal.current_factory_linked_deployment_deliveries
  where session_id = pg_temp.gh_id(1303)), 0::bigint,
  'an included commit merged after the deployment cannot be credited to it');

-- Revocation ----------------------------------------------------------------

select public.revoke_factory_deployment_source(pg_temp.gh_id(4), pg_temp.gh_factory(), pg_temp.gh_id(1),
  (select id from internal.factory_deployment_sources where workspace_id = pg_temp.gh_id(4) and kind = 'github'));
select is(pg_temp.gh_status(3, 30, 'succeeded', pg_temp.gh_sha('d'), '2026-01-04T00:00:00Z') ->> 'disposition',
  'source_revoked', 'a revoked GitHub source is not recreated by the next webhook');
select is((select count(*) from internal.factory_deployment_sources where workspace_id = pg_temp.gh_id(4)), 1::bigint,
  'revocation leaves exactly the one revoked source');
select is((select count(*) from internal.current_factory_linked_deployment_deliveries
  where workspace_id = pg_temp.gh_id(4)), 2::bigint, 'revocation keeps recorded deployment history');

-- Per-factory coverage -------------------------------------------------------

-- A tracked factory again (a fresh source starts its coverage now), and the
-- untracked factory, each with one recent session that has not deployed.
update internal.factory_outcome_capture_coverage set live_from = clock_timestamp() - interval '2 days'
where source in ('lifecycle', 'pull_requests');
select pg_temp.gh_status(4, 40, 'pending', pg_temp.gh_sha('d'), clock_timestamp() - interval '1 minute', 'production', 594001);
-- The revoked scope stays off; record the new source in a second environment
-- of a fresh repository so the factory has an active source again.
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id,
  name, full_name, private, html_url, default_branch)
values (pg_temp.gh_id(24), pg_temp.gh_id(4), pg_temp.gh_factory(), pg_temp.gh_id(21),
  594003, 'api', 'fixture/api', true, 'https://github.test/fixture/api', 'main');
select is(pg_temp.gh_status(5, 50, 'pending', pg_temp.gh_sha('d'), clock_timestamp() - interval '1 minute',
  'production', 594003) ->> 'disposition', 'recorded', 'another repository of the factory starts its own source');

insert into public.pipelines(id, workspace_id, factory_id, name, is_default) values
  (pg_temp.gh_id(42), pg_temp.gh_id(4), pg_temp.gh_untracked(), 'Untracked fixture', false);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md) values
  (pg_temp.gh_id(43), pg_temp.gh_id(42), pg_temp.gh_id(4), 1, 'review', 'Review', 'Review the change.');
insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id,
  current_stage_id, created_at)
values
  (pg_temp.gh_id(1401), pg_temp.gh_id(4), pg_temp.gh_factory(), 401, 'Tracked recent session',
    pg_temp.gh_id(11), pg_temp.gh_id(40), pg_temp.gh_id(41), clock_timestamp()),
  (pg_temp.gh_id(1402), pg_temp.gh_id(4), pg_temp.gh_untracked(), 402, 'Untracked recent session',
    pg_temp.gh_id(11), pg_temp.gh_id(42), pg_temp.gh_id(43), clock_timestamp());
do $$
declare batch jsonb;
begin
  for attempt in 1..40 loop
    batch := public.process_factory_flow_projection(50);
    if not (batch->>'hasMore')::boolean then return; end if;
  end loop;
  raise exception 'Could not drain the projection queue.';
end;
$$;

select is((select deployment_status from internal.factory_flow_delivery_samples(pg_temp.gh_id(4), pg_temp.gh_factory(),
    clock_timestamp() - interval '1 hour', clock_timestamp() + interval '1 hour', null)
  where session_id = pg_temp.gh_id(1401)), 'censored',
  'a factory with an active source counts a later undeployed session as not deployed yet');
select is((select deployment_status from internal.factory_flow_delivery_samples(pg_temp.gh_id(4), pg_temp.gh_untracked(),
    clock_timestamp() - interval '1 hour', clock_timestamp() + interval '1 hour', null)
  where session_id = pg_temp.gh_id(1402)), 'unknown',
  'without a deployment source an undeployed session is unknown, not censored');
select is((select merge_status from internal.factory_flow_delivery_samples(pg_temp.gh_id(4), pg_temp.gh_untracked(),
    clock_timestamp() - interval '1 hour', clock_timestamp() + interval '1 hour', null)
  where session_id = pg_temp.gh_id(1402)), 'censored', 'merge coverage stays global and unchanged');
select is(internal.factory_deployment_coverage_from(pg_temp.gh_id(4), pg_temp.gh_factory(), null),
  (select min(approved_at) from internal.factory_deployment_sources
    where (workspace_id, factory_id) = (pg_temp.gh_id(4), pg_temp.gh_factory()) and revoked_at is null),
  'coverage starts at the factory''s earliest active source');
select is(internal.factory_deployment_coverage_from(pg_temp.gh_id(4), pg_temp.gh_factory(), 'staging'), null,
  'an environment without a source has no coverage');
-- Merges on either side of the active source's coverage start, for the tracking read.
select ok(pg_temp.gh_merge(304, clock_timestamp() - interval '2 hours', pg_temp.gh_sha('f')),
  'a merge lands before coverage started');
select ok(pg_temp.gh_merge(305, clock_timestamp(), pg_temp.gh_sha('1')), 'a merge lands after coverage started');

-- Tracking status read ------------------------------------------------------

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '59400000-0000-4000-8000-000000000002';
select ok((select (status->>'connected')::boolean and status->>'coverageFrom' is not null
    and jsonb_array_length(status->'sources') = 1 and status->'sources'->0->>'kind' = 'github'
    and (status->>'deploymentsInWindow')::integer = 1 and (status->>'linkedDeploymentsInWindow')::integer = 1
    and status->>'lastReceivedAt' is not null
  from (select public.get_factory_deployment_tracking_status(pg_temp.gh_id(4), pg_temp.gh_factory(),
    '2026-01-02T00:00:00Z', '2026-01-03T00:00:00Z') status) read),
  'a member reads whether deployments are tracked and what arrived in the window');
select is((select (status->>'trackedMergesInWindow')::integer
  from (select public.get_factory_deployment_tracking_status(pg_temp.gh_id(4), pg_temp.gh_factory(),
    '2026-01-02T00:00:00Z', '2026-01-03T00:00:00Z') status) read), 0,
  'merges before the factory''s deployment coverage started are not expected to link');
select is((select (status->>'trackedMergesInWindow')::integer
  from (select public.get_factory_deployment_tracking_status(pg_temp.gh_id(4), pg_temp.gh_factory(),
    clock_timestamp() - interval '1 day', clock_timestamp() + interval '1 hour') status) read), 1,
  'a period that began before coverage counts only the merges since it started');
select ok((select not (status->>'connected')::boolean and status->>'coverageFrom' is null
    and status->'sources' = '[]'::jsonb and (status->>'deploymentsInWindow')::integer = 0
    and (status->>'trackedMergesInWindow')::integer = 0
  from (select public.get_factory_deployment_tracking_status(pg_temp.gh_id(4), pg_temp.gh_untracked(),
    '2026-01-02T00:00:00Z', '2026-01-03T00:00:00Z') status) read),
  'a factory without a source reads as not connected');
select throws_ok($$select public.get_factory_deployment_tracking_status(pg_temp.gh_id(4), pg_temp.gh_id(9),
    '2026-01-02T00:00:00Z', '2026-01-03T00:00:00Z')$$, 'PT404', null, 'another factory stays hidden');
reset role;

select ok(not has_function_privilege('authenticated',
    'public.ingest_factory_github_deployment_status(bigint,bigint,bigint,bigint,text,text,text,timestamptz)', 'execute')
  and not has_function_privilege('anon',
    'public.ingest_factory_github_deployment_status(bigint,bigint,bigint,bigint,text,text,text,timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'public.record_factory_deployment_included_commits(uuid,text[])', 'execute')
  and has_function_privilege('service_role', 'public.record_factory_deployment_included_commits(uuid,text[])', 'execute')
  and not has_function_privilege('anon', 'public.get_factory_deployment_tracking_status(uuid,uuid,timestamptz,timestamptz)', 'execute')
  and has_function_privilege('authenticated', 'public.get_factory_deployment_tracking_status(uuid,uuid,timestamptz,timestamptz)', 'execute')
  and not has_table_privilege('service_role', 'internal.factory_deployment_included_commits', 'select')
  and not has_table_privilege('authenticated', 'internal.factory_deployment_included_commits', 'select')
  and not has_function_privilege('authenticated', 'internal.factory_deployment_coverage_from(uuid,uuid,text)', 'execute'),
  'ingest is service-only, the status read is for members, and raw evidence stays private');

select * from finish();
rollback;
