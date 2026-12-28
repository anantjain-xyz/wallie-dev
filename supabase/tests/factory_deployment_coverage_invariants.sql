-- What Analytics may expect of deployments, given when a factory's deployment sources were
-- approved or revoked. Times are minutes from one start point. All fixtures roll back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

create function pg_temp.dc_id(slot integer) returns uuid language sql immutable as $$
  select ('c4d1ae16-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.minute(at integer) returns timestamptz language sql stable as $$
  select date_trunc('minute', now()) - interval '3 hours' + at * interval '1 minute'
$$;
create function pg_temp.roll(a integer, b integer, sides integer) returns integer language sql immutable as $$
  select (('x' || substr(md5(a || '/' || b), 1, 7))::bit(28)::integer) % sides
$$;
update internal.factory_outcome_capture_coverage set live_from = now() - interval '30 days';
insert into auth.users(id, email) values (pg_temp.dc_id(1), 'deployment-coverage@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.dc_id(4), 'deployment-coverage', 'Deployment coverage');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.dc_id(11), pg_temp.dc_id(4), pg_temp.dc_id(1), 'human', 'owner');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.dc_id(21), pg_temp.dc_id(4), 97120001, 'https://github.test/installations/97120001', 97120, 'Organization',
  'deployment-coverage', '{"deployments":"read"}');

-- Twelve factories: 1 and 2 never had a source, 3 has only revoked ones, the rest up to three in two environments.
create temp table factory(slot integer primary key, id uuid);
insert into factory select slot, (public.create_factory(pg_temp.dc_id(4), pg_temp.dc_id(1), 'Coverage ' || slot, 'coverage-' || slot)).id
from generate_series(1, 12) slot;
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.dc_id(100 + slot), pg_temp.dc_id(4), id, 'Coverage', false from factory;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select pg_temp.dc_id(200 + slot), pg_temp.dc_id(100 + slot), pg_temp.dc_id(4), 1, 'review', 'Review', 'Review.' from factory;
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
select pg_temp.dc_id(300 + slot), pg_temp.dc_id(4), id, pg_temp.dc_id(21), 971200 + slot, 'web' || slot, 'fixture/web' || slot, true,
  'https://github.test/fixture/web' || slot, 'main' from factory;
create temp table source as
select factory.slot, factory.id as factory_id, number, (array['production', 'staging'])[1 + pg_temp.roll(factory.slot, number, 2)] as environment,
  10 * pg_temp.roll(factory.slot, 10 + number, 7) as approved, factory.slot = 3 or pg_temp.roll(factory.slot, 20 + number, 3) = 0 as revoked
from factory cross join generate_series(1, 3) number
where factory.slot > 2 and (factory.slot = 3 or number <= 1 + factory.slot % 3);
insert into internal.factory_deployment_sources(workspace_id, factory_id, repository_id, kind, provider, provider_project_id,
  environment, provider_time_authoritative, approved_at, revoked_at, revoked_by_member_id)
select pg_temp.dc_id(4), factory_id, pg_temp.dc_id(300 + slot), 'github', 'github', number::text, environment, true,
  pg_temp.minute(approved), case when revoked then now() end, case when revoked then pg_temp.dc_id(11) end from source;

-- One undeployed session every five minutes from 0 to 60, before, at and after every approval.
insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id, current_stage_id,
  github_repository_id, created_at)
select pg_temp.dc_id(10000 + 100 * factory.slot + at), pg_temp.dc_id(4), factory.id, 10000 + 100 * factory.slot + at, 'Undeployed',
  pg_temp.dc_id(11), pg_temp.dc_id(100 + factory.slot), pg_temp.dc_id(200 + factory.slot), pg_temp.dc_id(300 + factory.slot),
  pg_temp.minute(at) from factory cross join generate_series(0, 60, 5) at;
do $$ begin
  perform internal.rebuild_factory_flow_session(session.workspace_id, session.factory_id, session.id, now())
  from public.sessions session where session.workspace_id = pg_temp.dc_id(4);
end; $$;

-- Fix: 9140d2c4 (#1198)
select is_empty($$
  select factory.slot, wanted, sample.requested_at, covered.approved, sample.deployment_status
  from factory cross join unnest(array[null, 'production', 'staging']) wanted
  cross join lateral (
    select min(approved) as approved from source
    where source.slot = factory.slot and not revoked and (wanted is null or source.environment = wanted)
  ) covered
  cross join lateral internal.factory_flow_delivery_samples(pg_temp.dc_id(4), factory.id, pg_temp.minute(0),
    pg_temp.minute(61), wanted) sample
  where sample.deployment_status is distinct from
    case when sample.requested_at >= pg_temp.minute(covered.approved) then 'censored' else 'unknown' end
$$, 'an undeployed session is still deploying only if its factory had an active deployment source when it was requested');

-- Merges every ten minutes from 0 to 60, each on its own older session.
create function pg_temp.observe_merge(slot integer, at integer, requested integer default -1000, series integer default 0)
returns boolean language plpgsql as $$
declare target uuid := pg_temp.dc_id(20000 + series + 100 * slot + at); epoch uuid := pg_temp.dc_id(30000 + series + 100 * slot + at);
  number integer := 20000 + series + 100 * slot + at; branch text := 'wallie/sessions/' || target || '/' || epoch;
  url text := 'https://github.test/fixture/web' || slot || '/pull/' || number;
begin
  insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id, current_stage_id,
    github_repository_id, created_at)
  select target, pg_temp.dc_id(4), factory.id, number, 'Merged', pg_temp.dc_id(11), pg_temp.dc_id(100 + factory.slot),
    pg_temp.dc_id(200 + factory.slot), pg_temp.dc_id(300 + factory.slot), pg_temp.minute(requested)
  from factory where factory.slot = observe_merge.slot;
  insert into public.session_git_roots(session_id, workspace_id, repository_id, repository_full_name, base_branch, initial_base_sha)
  values (target, pg_temp.dc_id(4), pg_temp.dc_id(300 + slot), 'fixture/web' || slot, 'main', repeat('0', 40));
  insert into public.session_pr_epochs(id, session_id, workspace_id, epoch_number, repository_id, repository_full_name,
    github_repository_id, base_branch, branch_name, fence_branch, pr_number, pr_url, pr_state, is_draft, pr_head_sha)
  values (epoch, target, pg_temp.dc_id(4), 1, pg_temp.dc_id(300 + slot), 'fixture/web' || slot, 971200 + slot, 'main', branch,
    'refs/wallie/fences/' || epoch, number, url, 'open', false, repeat('e', 40));
  return public.finish_session_pr_observation_with_merge(
    public.begin_session_pr_observation(pg_temp.dc_id(4), pg_temp.dc_id(300 + slot), branch, number), url, 'merged', false,
    repeat('e', 40), pg_temp.minute(at) + interval '1 minute', pg_temp.minute(at), md5(number::text) || 'aaaaaaaa', repeat('e', 40));
end;
$$;
select is((select count(*) from factory cross join generate_series(0, 60, 10) at where pg_temp.observe_merge(slot, at)), 84::bigint,
  'the fixture observes seven merges in each factory');

-- Fix: c4d1ae16 (#1231)
select is_empty($$
  select factory.slot, window_from, window_to, covered.approved, tracked.merges
  from factory cross join generate_series(-5, 60, 5) window_from cross join generate_series(0, 65, 5) window_to
  cross join lateral (select min(approved) as approved from source where source.slot = factory.slot and not revoked) covered
  cross join lateral (select (public.get_factory_deployment_tracking_status(pg_temp.dc_id(4), factory.id,
    pg_temp.minute(window_from), pg_temp.minute(window_to)) ->> 'trackedMergesInWindow')::integer as merges) tracked
  where window_to > window_from and tracked.merges is distinct from (
    select count(*)::integer from generate_series(0, 60, 10) merged
    where merged >= window_from and merged < window_to and merged >= covered.approved)
$$, 'the merges a deployment should have shipped are exactly those in the window since the first active source');

-- Analytics falls back to this date when the tracking status cannot be read.
select is_empty($$
  select factory.slot, covered.approved, summary.deployments_from
  from factory cross join unnest(array[null, 'production', 'staging']) wanted
  cross join lateral (select min(approved) as approved from source where source.slot = factory.slot and not revoked) covered
  cross join lateral (select (internal.get_factory_flow_summary(pg_temp.dc_id(4), factory.id, pg_temp.minute(0),
    pg_temp.minute(61), wanted) #>> '{coverage,deploymentsFrom}')::timestamptz as deployments_from) summary
  where summary.deployments_from is distinct from pg_temp.minute(covered.approved)
$$, 'the flow summary dates deployment tracking from the factory''s own first active source, and has no date without one');

-- Replacing the reporter of one environment means revoking its source and then approving the next one. Factories 13
-- to 20 have each done that up to three times. A stint is one source; 13 to 16 still have an active one, and the last
-- one of 17 to 20 is revoked. Minutes that no stint covers are gaps.
create temp table stint as
select slot, number, start_at + 20 * (number - 1) as starts,
  case when number < stints or slot > 16 then start_at + 20 * (number - 1) + 10 + 5 * pg_temp.roll(slot, 30 + number, 2) end as ends
from (select slot, 5 * pg_temp.roll(slot, 40, 3) as start_at, 2 + slot % 2 as stints from generate_series(13, 20) slot) history
cross join lateral generate_series(1, stints) number;
insert into factory select slot, (public.create_factory(pg_temp.dc_id(4), pg_temp.dc_id(1), 'Rotated ' || slot, 'rotated-' || slot)).id
from generate_series(13, 20) slot;
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.dc_id(100 + slot), pg_temp.dc_id(4), id, 'Coverage', false from factory where slot > 12;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select pg_temp.dc_id(200 + slot), pg_temp.dc_id(100 + slot), pg_temp.dc_id(4), 1, 'review', 'Review', 'Review.' from factory where slot > 12;
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
select pg_temp.dc_id(300 + slot), pg_temp.dc_id(4), id, pg_temp.dc_id(21), 971200 + slot, 'web' || slot, 'fixture/web' || slot, true,
  'https://github.test/fixture/web' || slot, 'main' from factory where slot > 12;
insert into internal.factory_deployment_sources(workspace_id, factory_id, repository_id, kind, provider, provider_project_id,
  environment, provider_time_authoritative, approved_at, revoked_at, revoked_by_member_id)
select pg_temp.dc_id(4), factory.id, pg_temp.dc_id(300 + slot), 'github', 'github', 'web', 'production', true,
  pg_temp.minute(starts), pg_temp.minute(ends), case when ends is not null then pg_temp.dc_id(11) end
from stint join factory using (slot);
create function pg_temp.tracked(target integer, at integer) returns boolean language sql stable as $$
  select target <= 16 and exists (select 1 from stint where slot = target and at >= starts and (ends is null or at < ends))
$$;
select is((select count(*) from stint before join stint after on after.slot = before.slot and after.number = before.number + 1
  where before.slot <= 16 and before.ends < after.starts), 6::bigint, 'every replacement leaves a gap between the two reporters');

insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id, current_stage_id,
  github_repository_id, created_at)
select pg_temp.dc_id(10000 + 100 * factory.slot + at), pg_temp.dc_id(4), factory.id, 10000 + 100 * factory.slot + at, 'Undeployed',
  pg_temp.dc_id(11), pg_temp.dc_id(100 + factory.slot), pg_temp.dc_id(200 + factory.slot), pg_temp.dc_id(300 + factory.slot),
  pg_temp.minute(at) from factory cross join generate_series(0, 60, 5) at where factory.slot > 12;
do $$ begin
  perform internal.rebuild_factory_flow_session(session.workspace_id, session.factory_id, session.id, now())
  from public.sessions session join factory on factory.id = session.factory_id where factory.slot > 12;
end; $$;
select is_empty($$
  select factory.slot, at, wanted, sample.deployment_status
  from factory cross join unnest(array[null, 'production', 'staging']) wanted
  cross join generate_series(0, 60, 5) at
  join lateral internal.factory_flow_delivery_samples(pg_temp.dc_id(4), factory.id, pg_temp.minute(0),
    pg_temp.minute(61), wanted) sample on sample.requested_at = pg_temp.minute(at)
  where factory.slot > 12 and sample.deployment_status is distinct from
    case when wanted is distinct from 'staging' and pg_temp.tracked(factory.slot, at) then 'censored' else 'unknown' end
$$, 'replacing a reporter keeps earlier undeployed sessions as not deployed yet, and only those requested in a gap are unknown');

select is((select count(*) from factory cross join generate_series(0, 60, 10) at
  where slot > 12 and pg_temp.observe_merge(slot, at)), 56::bigint, 'the fixture observes merges around each replacement');
select is_empty($$
  select factory.slot, window_from, window_to, tracked.merges
  from factory cross join generate_series(-5, 60, 5) window_from cross join generate_series(0, 65, 5) window_to
  cross join lateral (select (public.get_factory_deployment_tracking_status(pg_temp.dc_id(4), factory.id,
    pg_temp.minute(window_from), pg_temp.minute(window_to)) ->> 'trackedMergesInWindow')::integer as merges) tracked
  where factory.slot > 12 and window_to > window_from and tracked.merges is distinct from (
    select count(*)::integer from generate_series(0, 60, 10) merged
    where merged >= window_from and merged < window_to and pg_temp.tracked(factory.slot, merged))
$$, 'replacing a reporter keeps counting the merges before it, but not the ones in the gap');
select is_empty($$
  select factory.slot, started.at, status.value, summary.value
  from factory cross join lateral (
    select case when factory.slot <= 16 then pg_temp.minute(min(starts)) end as at from stint where stint.slot = factory.slot) started
  cross join lateral (select (public.get_factory_deployment_tracking_status(pg_temp.dc_id(4), factory.id,
    pg_temp.minute(0), pg_temp.minute(61)) ->> 'coverageFrom')::timestamptz as value) status
  cross join lateral (select (internal.get_factory_flow_summary(pg_temp.dc_id(4), factory.id, pg_temp.minute(0),
    pg_temp.minute(61), 'production') #>> '{coverage,deploymentsFrom}')::timestamptz as value) summary
  where factory.slot > 12 and (status.value is distinct from started.at or summary.value is distinct from started.at)
$$, 'replacing a reporter does not move the date tracking started, and an environment left without one has no date');

-- The sessions merged so far were requested before tracking began. Now merge sessions requested as tracking began.
select is((select count(*) from (select slot, min(starts) as requested from stint group by slot) began
  cross join lateral generate_series(requested, 60, 5) at where pg_temp.observe_merge(slot, at, requested, 5000)),
  (select sum(13 - starts / 5)::bigint from stint where number = 1), 'the fixture merges sessions requested while tracking was on');
do $$ begin
  perform internal.rebuild_factory_flow_session(session.workspace_id, session.factory_id, session.id, now())
  from public.sessions session where session.workspace_id = pg_temp.dc_id(4) and session.number between 26300 and 27099;
end; $$;
select is_empty($$
  select factory.slot, at, sample.merge_status, sample.deployment_status
  from factory cross join (select slot, min(starts) as requested from stint group by slot) began
  cross join lateral generate_series(requested, 60, 5) at
  left join lateral internal.factory_flow_delivery_samples(pg_temp.dc_id(4), factory.id, pg_temp.minute(requested),
    pg_temp.minute(requested + 1), 'production') sample on sample.session_id = pg_temp.dc_id(25000 + 100 * factory.slot + at)
  where began.slot = factory.slot and (sample.merge_status is distinct from 'measured' or sample.deployment_status is distinct from
    case when pg_temp.tracked(factory.slot, at) then 'censored' else 'unknown' end)
$$, 'a session merged while no reporter was active is unknown, not still deploying');

select * from finish();
rollback;
