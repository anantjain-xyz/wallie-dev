-- Analytics links deployments, sessions and runs to merges. Each link must be a
-- lookup: a read that visits every merge once per deployment, session or run
-- times the page out at about 1,000 merges. Counts rows read, never time.
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

create function pg_temp.link_id(kind integer, slot integer) returns uuid language sql immutable as $$
  select format('5a%s00000-0000-4000-8000-%s', kind, lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.link_sha(slot integer) returns text language sql immutable as $$
  select lpad(to_hex(slot), 40, '0')
$$;
create function pg_temp.link_factory() returns uuid language sql stable as $$
  select id from public.factories where workspace_id = pg_temp.link_id(0, 1) and is_default
$$;

insert into auth.users(id, email) values (pg_temp.link_id(0, 2), 'merge-linkage@example.test');
insert into public.workspaces(id, slug, name) values
  (pg_temp.link_id(0, 1), 'merge-linkage-fixture', 'Merge linkage');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.link_id(0, 3), pg_temp.link_id(0, 1), pg_temp.link_id(0, 2), 'human', 'owner');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.link_id(0, 4), pg_temp.link_id(0, 1), 5900001,
  'https://github.test/installations/5900001', 59, 'Organization', 'merge-linkage', '{}');
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id,
  name, full_name, private, html_url, default_branch)
values (pg_temp.link_id(0, 5), pg_temp.link_id(0, 1), pg_temp.link_factory(), pg_temp.link_id(0, 4),
  590001, 'web', 'merge-linkage/web', true, 'https://github.test/merge-linkage/web', 'main');
insert into public.pipelines(id, workspace_id, factory_id, name, is_default) values
  (pg_temp.link_id(0, 6), pg_temp.link_id(0, 1), pg_temp.link_factory(), 'Merge linkage', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md) values
  (pg_temp.link_id(0, 7), pg_temp.link_id(0, 6), pg_temp.link_id(0, 1), 1, 'build', 'Build', 'Build it.');

-- 300 sessions, each with one run, one merge and one successful deployment of
-- it. Deployment 300 also ships the commit of merge 1. The history is loaded
-- directly: capture triggers are not under test.
set local session_replication_role = replica;
insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id,
  current_stage_id, github_repository_id, created_at)
select pg_temp.link_id(1, n), pg_temp.link_id(0, 1), pg_temp.link_factory(), n, 'Session ' || n,
  pg_temp.link_id(0, 3), pg_temp.link_id(0, 6), pg_temp.link_id(0, 7), pg_temp.link_id(0, 5), '2026-01-01T00:00:00Z'
from generate_series(1, 300) n;
insert into public.session_pr_epochs(id, session_id, workspace_id, epoch_number, repository_id, repository_full_name,
  github_repository_id, base_branch, branch_name, fence_branch, pr_number, pr_url, pr_state, is_draft, pr_head_sha, created_at)
select pg_temp.link_id(2, n), pg_temp.link_id(1, n), pg_temp.link_id(0, 1), 1, pg_temp.link_id(0, 5), 'merge-linkage/web',
  590001, 'main', 'wallie/' || n, 'refs/wallie/fences/' || pg_temp.link_id(2, n), n, 'https://github.test/merge-linkage/web/pull/' || n,
  'merged', false, pg_temp.link_sha(n), '2026-01-01T00:00:00Z'
from generate_series(1, 300) n;
insert into internal.factory_canonical_pull_request_merges(id, workspace_id, factory_id, repository_id,
  github_repository_id, pull_request_number, session_id, epoch_id)
select pg_temp.link_id(3, n), pg_temp.link_id(0, 1), pg_temp.link_factory(), pg_temp.link_id(0, 5), 590001, n,
  pg_temp.link_id(1, n), pg_temp.link_id(2, n)
from generate_series(1, 300) n;
insert into internal.factory_canonical_pull_request_merge_observations(id, merge_id, provider_updated_at, merged_at,
  merge_commit_sha, merge_source_head_sha, observed_at, source)
select pg_temp.link_id(4, n), pg_temp.link_id(3, n), '2026-01-01T02:00:00Z', '2026-01-01T02:00:00Z',
  pg_temp.link_sha(n), pg_temp.link_sha(n), '2026-01-01T02:01:00Z', 'webhook'
from generate_series(1, 300) n;
insert into internal.factory_deployment_sources(id, workspace_id, factory_id, repository_id, provider,
  provider_project_id, environment, provider_time_authoritative, approved_at, kind)
values (pg_temp.link_id(0, 8), pg_temp.link_id(0, 1), pg_temp.link_factory(), pg_temp.link_id(0, 5), 'github',
  '590001', 'production', true, '2026-01-01T00:00:00Z', 'github');
insert into internal.factory_deployments(id, workspace_id, factory_id, repository_id, provider, provider_project_id,
  environment, external_deployment_id)
select pg_temp.link_id(5, n), pg_temp.link_id(0, 1), pg_temp.link_factory(), pg_temp.link_id(0, 5), 'github',
  '590001', 'production', n::text
from generate_series(1, 300) n;
insert into internal.factory_deployment_observation_revisions(id, workspace_id, factory_id, repository_id, deployment_id,
  source_id, revision, outcome, source_sha, provider_occurred_at, authoritative_occurred_at, observed_at, provider_revision_id)
select pg_temp.link_id(6, n), pg_temp.link_id(0, 1), pg_temp.link_factory(), pg_temp.link_id(0, 5), pg_temp.link_id(5, n),
  pg_temp.link_id(0, 8), 1, 'succeeded', pg_temp.link_sha(n), '2026-01-01T03:00:00Z', '2026-01-01T03:00:00Z',
  '2026-01-01T03:01:00Z', n
from generate_series(1, 300) n;
insert into internal.factory_deployment_included_commits(observation_id, workspace_id, factory_id, sha)
values (pg_temp.link_id(6, 300), pg_temp.link_id(0, 1), pg_temp.link_factory(), pg_temp.link_sha(1));
insert into internal.factory_flow_projection_sessions(session_id, workspace_id, factory_id, requested_at,
  request_observation_id, source_snapshot_at, open_phases)
select pg_temp.link_id(1, n), pg_temp.link_id(0, 1), pg_temp.link_factory(), '2026-01-01T00:00:00Z',
  pg_temp.link_id(7, n), '2026-01-02T00:00:00Z', '{}'
from generate_series(1, 300) n;
insert into public.agent_runs(id, workspace_id, session_id, stage_id, stage_slug, run_type, model_provider, model_name,
  status, attempt_count, started_at, finished_at, agent_id, agent_prompt_revision_id)
select pg_temp.link_id(8, n), pg_temp.link_id(0, 1), pg_temp.link_id(1, n), pg_temp.link_id(0, 7), 'build',
  'pipeline_stage', 'anthropic', 'claude', 'success', 1, '2026-01-01T00:10:00Z', '2026-01-01T01:00:00Z',
  pg_temp.link_id(9, 1), pg_temp.link_id(9, 2)
from generate_series(1, 300) n;
set local session_replication_role = origin;

analyze public.sessions, public.session_pr_epochs, public.agent_runs,
  internal.factory_canonical_pull_request_merges, internal.factory_canonical_pull_request_merge_observations,
  internal.factory_deployments, internal.factory_deployment_observation_revisions,
  internal.factory_deployment_included_commits, internal.factory_flow_projection_sessions;

-- Rows this transaction has read from the merge snapshots so far.
create function pg_temp.link_snapshot_reads() returns bigint language sql volatile as $$
  select seq_tup_read + coalesce(idx_tup_fetch, 0) from pg_catalog.pg_stat_xact_all_tables
  where relid = 'internal.factory_canonical_pull_request_merge_observations'::regclass
$$;
create temp table link_reads(step text primary key, rows_read bigint not null);

insert into link_reads values ('start', pg_temp.link_snapshot_reads());
create temp table link_deliveries as
  select * from internal.current_factory_linked_deployment_deliveries
  where (workspace_id, factory_id) = (pg_temp.link_id(0, 1), pg_temp.link_factory());
insert into link_reads values ('deliveries', pg_temp.link_snapshot_reads());
create temp table link_samples as
  select * from internal.factory_flow_delivery_samples(pg_temp.link_id(0, 1), pg_temp.link_factory(),
    '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', 'production');
insert into link_reads values ('samples', pg_temp.link_snapshot_reads());

select is((select count(*) from link_deliveries), 301::bigint,
  'every deployment links to its own merge and the last also to the merge it included');
select set_eq($$select session_id from link_deliveries where deployment_id = pg_temp.link_id(5, 300)$$,
  $$values (pg_temp.link_id(1, 1)), (pg_temp.link_id(1, 300))$$,
  'an included commit links the deployment to that commit''s session');
select cmp_ok((select max(rows_read) filter (where step = 'deliveries') - max(rows_read) filter (where step = 'start')
  from link_reads), '<', 300::bigint * 20,
  'linking 300 deployments reads a fixed number of snapshots for each, not all 300 merges');

select is((select count(*) from link_samples where merge_status = 'measured' and deployment_status = 'measured'
    and deployment_merge_id = canonical_merge_id), 300::bigint,
  'each session is measured to the deployment of its own merge');
select cmp_ok((select max(rows_read) filter (where step = 'samples') - max(rows_read) filter (where step = 'deliveries')
  from link_reads), '<', 300::bigint * 20,
  'sampling 300 sessions reads a fixed number of snapshots for each, not all 300 merges');

-- The cost read holds its merges in CTEs, which table statistics do not count,
-- so plan its body with the arguments filled in and count the rows CTEs return.
create function pg_temp.link_cost_cte_rows(p_basis text) returns numeric language plpgsql as $$
declare
  body text;
  plan jsonb;
begin
  select prosrc into strict body from pg_catalog.pg_proc
  where oid = 'internal.factory_cost_contributions'::regproc;
  body := replace(body, 'p_workspace_id', format('%L::uuid', pg_temp.link_id(0, 1)));
  body := replace(body, 'p_factory_id', format('%L::uuid', pg_temp.link_factory()));
  body := replace(body, 'p_from', $q$'2026-01-01T00:00:00Z'::timestamptz$q$);
  body := replace(body, 'p_to', $q$'2026-01-02T00:00:00Z'::timestamptz$q$);
  body := replace(body, 'p_basis', format('%L::text', p_basis));
  execute 'explain (analyze, timing off, format json) ' || body into plan;
  return (select coalesce(sum((node->>'Actual Loops')::numeric
      * ((node->>'Actual Rows')::numeric + coalesce((node->>'Rows Removed by Filter')::numeric, 0))), 0)
    from jsonb_path_query(plan, 'strict $.** ? (@."Node Type" == "CTE Scan")') node);
end;
$$;
select is((select count(*) from internal.factory_cost_contributions(pg_temp.link_id(0, 1), pg_temp.link_factory(),
    '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', 'delivery') cost where cost.merge_id is not null), 300::bigint,
  'each run is assigned to the merge of its session');
select cmp_ok(pg_temp.link_cost_cte_rows('delivery'), '<', 300::numeric * 20,
  'delivery cost reads its merges a fixed number of times for each run');
select cmp_ok(pg_temp.link_cost_cte_rows('operating'), '<', 300::numeric * 20,
  'operating cost reads its merges a fixed number of times for each run');

-- One release ships everything: deployment 300 now names all 300 commits, and
-- sessions 1 to 100 each gain a second pull request, merged later and shipped by
-- that release only. Their first merge no longer has a deployment of its own.
set local session_replication_role = replica;
insert into public.session_pr_epochs(id, session_id, workspace_id, epoch_number, repository_id, repository_full_name,
  github_repository_id, base_branch, branch_name, fence_branch, pr_number, pr_url, pr_state, is_draft, pr_head_sha, created_at)
select pg_temp.link_id(2, n + 300), pg_temp.link_id(1, n), pg_temp.link_id(0, 1), 2, pg_temp.link_id(0, 5), 'merge-linkage/web',
  590001, 'main', 'wallie/' || n + 300, 'refs/wallie/fences/' || pg_temp.link_id(2, n + 300), n + 300,
  'https://github.test/merge-linkage/web/pull/' || n + 300, 'merged', false, pg_temp.link_sha(n + 300), '2026-01-01T02:05:00Z'
from generate_series(1, 100) n;
-- The later merge has the lower id, so id order alone would name it.
insert into internal.factory_canonical_pull_request_merges(id, workspace_id, factory_id, repository_id,
  github_repository_id, pull_request_number, session_id, epoch_id)
select pg_temp.link_id(0, n + 300), pg_temp.link_id(0, 1), pg_temp.link_factory(), pg_temp.link_id(0, 5), 590001, n + 300,
  pg_temp.link_id(1, n), pg_temp.link_id(2, n + 300)
from generate_series(1, 100) n;
insert into internal.factory_canonical_pull_request_merge_observations(id, merge_id, provider_updated_at, merged_at,
  merge_commit_sha, merge_source_head_sha, observed_at, source)
select pg_temp.link_id(4, n + 300), pg_temp.link_id(0, n + 300), '2026-01-01T02:10:00Z', '2026-01-01T02:10:00Z',
  pg_temp.link_sha(n + 300), pg_temp.link_sha(n + 300), '2026-01-01T02:11:00Z', 'webhook'
from generate_series(1, 100) n;
insert into internal.factory_deployment_included_commits(observation_id, workspace_id, factory_id, sha)
select pg_temp.link_id(6, 300), pg_temp.link_id(0, 1), pg_temp.link_factory(), pg_temp.link_sha(n)
from generate_series(2, 400) n where n <> 300;
delete from internal.factory_deployment_observation_revisions where id <> pg_temp.link_id(6, 300);
set local session_replication_role = origin;
analyze internal.factory_canonical_pull_request_merges, internal.factory_canonical_pull_request_merge_observations,
  internal.factory_deployment_observation_revisions, internal.factory_deployment_included_commits;

insert into link_reads values ('release start', pg_temp.link_snapshot_reads());
create temp table link_release as
  select * from internal.factory_flow_delivery_samples(pg_temp.link_id(0, 1), pg_temp.link_factory(),
    '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', 'production');
insert into link_reads values ('release', pg_temp.link_snapshot_reads());

select is((select count(*) from link_release where deployment_status = 'measured'
    and deployment_id = pg_temp.link_id(5, 300) and deployment_merge_id = canonical_merge_id
    and deployment_merge_observation_id = merge_observation_id), 300::bigint,
  'a release that ships two merges of a session is credited to the first of them');
select cmp_ok((select max(rows_read) filter (where step = 'release') - max(rows_read) filter (where step = 'release start')
  from link_reads), '<', 400::bigint * 20,
  'a release that ships 400 merges is linked once, not once for each session it shipped');

select * from finish();
rollback;
