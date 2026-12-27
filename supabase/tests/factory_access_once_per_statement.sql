begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claims = '{"role":"service_role"}';

-- The SELECT policies on sessions, agent_runs, github_repositories,
-- workspace_repository_profiles and factory_definition_revisions read the caller's factories from
-- internal.current_user_factory_ids() once per statement. These tests hold them to the
-- per-row helpers they replaced: internal.can_access_factory and internal.can_access_session.

-- Fixture identities ----------------------------------------------------------------
create function pg_temp.tid(category integer, slot integer) returns uuid
language sql immutable as $$
  select ('7a710000-' || lpad(category::text, 4, '0') || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid;
$$;

create temp table callers(slot integer primary key, label text not null, expected text not null, claims text);
insert into callers(slot, label, expected) values
  (1, 'workspace owner', '1 2 3'),
  (2, 'workspace admin', '1 2 3'),
  (3, 'default factory member', '1'),
  (4, 'manager of the sibling factory only', '2'),
  (5, 'member of the archived factory only', '3'),
  (6, 'revoked factory member', ''),
  (7, 'member granted again after a revocation', '1'),
  (8, 'inactive member with a live grant', ''),
  (9, 'inactive owner', ''),
  (10, 'owner of another workspace', '4'),
  (11, 'member of one workspace and admin of another', '1 4'),
  (12, 'owner of a workspace being deleted', ''),
  (13, 'factory member of a workspace being deleted', ''),
  (14, 'user with no membership', ''),
  (21, 'authenticated role without a subject', ''),
  (22, 'authenticated role with empty claims', ''),
  (23, 'authenticated role with a service-role claim', '1 2 3 4 5');
update callers set claims = case slot
  when 21 then '{"role":"authenticated"}'
  when 22 then ''
  when 23 then '{"role":"service_role"}'
  else jsonb_build_object('sub', pg_temp.tid(0, slot), 'role', 'authenticated')::text
end;

insert into auth.users(id, email)
select pg_temp.tid(0, slot), 'factory-access-once-' || slot || '@example.test' from callers where slot <= 14;
insert into public.workspaces(id, slug, name)
select pg_temp.tid(1, slot), 'factory-access-once-' || slot, 'Factory access ' || slot from generate_series(1, 3) slot;
insert into public.factories(id, workspace_id, name, slug, is_default) values
  (pg_temp.tid(2, 2), pg_temp.tid(1, 1), 'Sibling factory', 'access-sibling', false),
  (pg_temp.tid(2, 3), pg_temp.tid(1, 1), 'Archived factory', 'access-archived', false);

-- Factory slots: 1 default, 2 sibling and 3 archived in workspace 1; 4 in another
-- workspace; 5 in a workspace whose deletion was requested.
create temp table fixture_factories as
select 1 as slot, id, workspace_id from public.factories where workspace_id = pg_temp.tid(1, 1) and is_default
union all select 2, pg_temp.tid(2, 2), pg_temp.tid(1, 1)
union all select 3, pg_temp.tid(2, 3), pg_temp.tid(1, 1)
union all select 4, id, workspace_id from public.factories where workspace_id = pg_temp.tid(1, 2) and is_default
union all select 5, id, workspace_id from public.factories where workspace_id = pg_temp.tid(1, 3) and is_default;

insert into public.workspace_members(id, workspace_id, user_id, kind, role)
select pg_temp.tid(3, member.slot), pg_temp.tid(1, member.workspace), pg_temp.tid(0, member.caller), 'human', member.role::public.member_role
from (values (1, 1, 1, 'owner'), (2, 1, 2, 'admin'), (3, 1, 3, 'member'), (4, 1, 4, 'member'), (5, 1, 5, 'member'),
  (6, 1, 6, 'member'), (7, 1, 7, 'member'), (8, 1, 8, 'member'), (9, 1, 9, 'owner'), (10, 2, 10, 'owner'),
  (11, 1, 11, 'member'), (12, 3, 12, 'owner'), (13, 3, 13, 'member'), (20, 2, 11, 'admin')
) member(slot, workspace, caller, role);
-- Active members inherit the default factory; take it away where the caller must not have it.
update public.factory_members set revoked_at = clock_timestamp(), revoked_by_member_id = pg_temp.tid(3, 1),
  revoke_reason = 'Factory access fixture'
where member_id in (pg_temp.tid(3, 4), pg_temp.tid(3, 5), pg_temp.tid(3, 6), pg_temp.tid(3, 7)) and revoked_at is null;
insert into public.factory_members(workspace_id, factory_id, member_id, role, granted_by_member_id)
select factory.workspace_id, factory.id, pg_temp.tid(3, grant_row.member), grant_row.role, pg_temp.tid(3, 1)
from (values (4, 2, 'manager'), (5, 3, 'member'), (7, 1, 'member')) grant_row(member, factory, role)
join fixture_factories factory on factory.slot = grant_row.factory;

-- One production session (slot) and one benchmark session (slot + 10) per factory, each
-- with two runs.
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.tid(4, slot), workspace_id, id, 'Factory access ' || slot, slot not in (2, 3) from fixture_factories;
insert into public.pipeline_stages(id, workspace_id, pipeline_id, slug, name, position, prompt_template_md)
select pg_temp.tid(5, slot), workspace_id, pg_temp.tid(4, slot), 'plan', 'Plan', 1, 'Plan' from fixture_factories;
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id,
  current_stage_id, execution_purpose)
select pg_temp.tid(6, factory.slot + purpose.shift), factory.workspace_id, factory.id,
  purpose.sign * (99107700 + factory.slot), 'Factory access ' || factory.slot, 'Exercise factory access',
  pg_temp.tid(4, factory.slot), pg_temp.tid(5, factory.slot), purpose.name
from fixture_factories factory
cross join (values ('production', 0, 1), ('benchmark', 10, -1)) purpose(name, shift, sign);
insert into public.agent_runs(id, workspace_id, session_id, stage_id, stage_slug, stage_name,
  model_provider, model_name, run_type, status)
select pg_temp.tid(7, slots.slot * 10 + run), session.workspace_id, session.id, session.current_stage_id,
  'plan', 'Plan', 'codex', 'gpt-5.5', 'project', 'success'
from (select factory.slot + shift as slot from fixture_factories factory cross join (values (0), (10)) shifts(shift)) slots
join public.sessions session on session.id = pg_temp.tid(6, slots.slot)
cross join generate_series(1, 2) run;

-- One repository with a profile per factory.
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id,
  target_type, target_name, permissions)
select pg_temp.tid(10, slot), pg_temp.tid(1, slot), 99107700 + slot,
  'https://github.com/settings/installations/' || (99107700 + slot), 991077, 'Organization', 'factory-access', '{}'
from generate_series(1, 3) slot;
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name,
  full_name, private, html_url)
select pg_temp.tid(11, slot), workspace_id, id, pg_temp.tid(10, greatest(slot - 2, 1)), 99107700 + slot,
  'access-' || slot, 'factory-access/access-' || slot, true, 'https://github.com/factory-access/access-' || slot
from fixture_factories;
insert into public.workspace_repository_profiles(id, workspace_id, github_repository_id, is_primary)
select pg_temp.tid(12, slot), workspace_id, pg_temp.tid(11, slot), slot not in (2, 3) from fixture_factories;
-- No product path stores a profile outside its repository's workspace, but the policy must
-- refuse one to everyone.
alter table public.workspace_repository_profiles disable trigger user;
insert into public.workspace_repository_profiles(id, workspace_id, github_repository_id, is_primary)
values (pg_temp.tid(12, 6), pg_temp.tid(1, 2), pg_temp.tid(11, 1), false);
alter table public.workspace_repository_profiles enable trigger user;

-- One published definition per factory. Only its owner matters here, so it names nothing.
create function pg_temp.add_revisions(category integer, factory integer, rows integer) returns void language sql as $$
  insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
    canonical_digest, created_by)
  select pg_temp.tid(category, case when rows = 1 then factory else n end), workspace_id, id, 1, '{}',
    encode(sha256(convert_to('{}', 'UTF8')), 'hex'), pg_temp.tid(0, 1)
  from fixture_factories cross join generate_series(1, rows) n where slot = factory;
$$;
set local session_replication_role = replica;
select pg_temp.add_revisions(15, slot, 1) from fixture_factories;
set local session_replication_role = origin;

update public.workspace_members set is_active = false where id in (pg_temp.tid(3, 8), pg_temp.tid(3, 9));
update public.factories set status = 'archived', archived_at = now(), archived_by = pg_temp.tid(3, 1)
where id = pg_temp.tid(2, 3);
update public.workspaces set deletion_requested_at = now() where id = pg_temp.tid(1, 3);

-- An inactive member keeps no grant through the product, so give one back: activity itself
-- must be what refuses the caller.
alter table public.factory_members disable trigger user;
insert into public.factory_members(workspace_id, factory_id, member_id, role)
select workspace_id, id, pg_temp.tid(3, 8), 'member' from fixture_factories
where slot = 1 and not exists (select 1 from public.factory_members
  where member_id = pg_temp.tid(3, 8) and revoked_at is null);
alter table public.factory_members enable trigger user;

-- Every row the caller reads through the policies, compared with every row the per-row
-- helpers admit for the same claims. Both cover the whole tables, not only the fixture.
create type pg_temp.access as (fixture_sessions text, session_ids uuid[], run_ids uuid[], factory_ids uuid[],
  repository_ids uuid[], profile_ids uuid[], revision_ids uuid[]);
create function pg_temp.fixture_slots(ids uuid[], category integer default 6) returns text language sql immutable as $$
  select coalesce(string_agg(slot::text, ' ' order by slot), '')
  from generate_series(1, 15) slot where pg_temp.tid(category, slot) = any (ids);
$$;
create function pg_temp.access_by_policy(claims text) returns pg_temp.access language plpgsql as $$
declare result pg_temp.access;
begin
  perform set_config('request.jwt.claims', claims, true);
  set local role authenticated;
  result.session_ids := array(select id from public.sessions order by id);
  result.run_ids := array(select id from public.agent_runs order by id);
  result.factory_ids := array(select unnest(internal.current_user_factory_ids()) order by 1);
  result.repository_ids := array(select id from public.github_repositories order by id);
  result.profile_ids := array(select id from public.workspace_repository_profiles order by id);
  result.revision_ids := array(select id from public.factory_definition_revisions order by id);
  reset role;
  result.fixture_sessions := pg_temp.fixture_slots(result.session_ids);
  return result;
end;
$$;
create function pg_temp.access_by_row(claims text) returns pg_temp.access language plpgsql as $$
declare result pg_temp.access;
begin
  perform set_config('request.jwt.claims', claims, true);
  result.session_ids := array(select id from public.sessions
    where execution_purpose = 'production' and internal.can_access_factory(workspace_id, factory_id) order by id);
  result.run_ids := array(select id from public.agent_runs where internal.can_access_session(session_id) order by id);
  result.factory_ids := array(select id from public.factories
    where internal.can_access_factory(workspace_id, id) order by id);
  result.repository_ids := array(select id from public.github_repositories
    where internal.can_access_factory(workspace_id, factory_id) order by id);
  result.profile_ids := array(select profile.id from public.workspace_repository_profiles profile
    join public.github_repositories repository
      on repository.id = profile.github_repository_id and repository.workspace_id = profile.workspace_id
    where internal.can_access_factory(repository.workspace_id, repository.factory_id) order by profile.id);
  result.revision_ids := array(select id from public.factory_definition_revisions
    where internal.can_access_factory(workspace_id, factory_id) order by id);
  result.fixture_sessions := pg_temp.fixture_slots(result.session_ids);
  return result;
end;
$$;

-- Helper hardening --------------------------------------------------------------------
select ok(prosecdef and provolatile = 's' and proconfig = array['search_path=""'],
  'current_user_factory_ids is a stable definer with an empty search path')
from pg_proc where oid = 'internal.current_user_factory_ids()'::regprocedure;
select is((select array_agg(role_name order by role_name)
    from (values ('anon'), ('authenticated'), ('public'), ('service_role')) roles(role_name)
    where has_function_privilege(role_name, 'internal.current_user_factory_ids()', 'EXECUTE')),
  array['authenticated', 'service_role'], 'only signed-in callers and the service role can call it');

-- Same rows for every kind of caller ----------------------------------------------------
create temp table observed as
select caller.slot, caller.label, caller.expected,
  pg_temp.access_by_policy(caller.claims) as by_policy, pg_temp.access_by_row(caller.claims) as by_row
from callers caller;
set local request.jwt.claims = '{"role":"service_role"}';

select is((by_policy).fixture_sessions, expected, label || ' reads exactly the expected production sessions')
from observed order by slot;
select is((by_policy).session_ids, (by_row).session_ids, label || ' reads the sessions can_access_factory admits')
from observed order by slot;
select is((by_policy).run_ids, (by_row).run_ids, label || ' reads the runs can_access_session admits')
from observed order by slot;
select is((by_policy).factory_ids, (by_row).factory_ids, label || ' holds the factories can_access_factory admits')
from observed order by slot;
select is((select count(*)::integer from public.agent_runs
    where id = any ((observed.by_policy).run_ids) and id::text like '7a710000-0007-%'),
  2 * coalesce(array_length(string_to_array(nullif(expected, ''), ' '), 1), 0),
  label || ' reads both runs of each session they can read')
from observed order by slot;
select is(pg_temp.fixture_slots((by_policy).repository_ids, 11), expected,
  label || ' reads exactly the expected repositories')
from observed order by slot;
select is(pg_temp.fixture_slots((by_policy).profile_ids, 12), expected,
  label || ' reads exactly the expected repository profiles')
from observed order by slot;
select is((by_policy).repository_ids, (by_row).repository_ids,
  label || ' reads the repositories can_access_factory admits')
from observed order by slot;
select is((by_policy).profile_ids, (by_row).profile_ids,
  label || ' reads the profiles of the repositories can_access_factory admits')
from observed order by slot;
select is(pg_temp.fixture_slots((by_policy).revision_ids, 15), expected,
  label || ' reads exactly the expected definition revisions')
from observed order by slot;
select is((by_policy).revision_ids, (by_row).revision_ids,
  label || ' reads the definition revisions can_access_factory admits')
from observed order by slot;

set local role anon;
select throws_ok('select id from public.sessions', '42501', null, 'anonymous callers cannot read sessions');
select throws_ok('select id from public.agent_runs', '42501', null, 'anonymous callers cannot read runs');
select throws_ok('select id from public.github_repositories', '42501', null,
  'anonymous callers cannot read repositories');
select throws_ok('select id from public.workspace_repository_profiles', '42501', null,
  'anonymous callers cannot read repository profiles');
select throws_ok('select id from public.factory_definition_revisions', '42501', null,
  'anonymous callers cannot read definition revisions');
reset role;

-- Access is resolved once per statement ---------------------------------------------------
-- Add 500 sessions with a run each and 500 repositories with a profile each and 500 definition revisions, then count helper calls: they must not grow with rows.
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id)
select pg_temp.tid(8, n), workspace_id, id, 99108000 + n, 'Factory access bulk ' || n, 'Bulk',
  pg_temp.tid(4, 1), pg_temp.tid(5, 1)
from fixture_factories cross join generate_series(1, 500) n where slot = 1;
insert into public.agent_runs(id, workspace_id, session_id, stage_id, stage_slug, stage_name,
  model_provider, model_name, run_type, status)
select pg_temp.tid(9, n), workspace_id, pg_temp.tid(8, n), pg_temp.tid(5, 1), 'plan', 'Plan', 'codex', 'gpt-5.5',
  'project', 'success'
from fixture_factories cross join generate_series(1, 500) n where slot = 1;
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name,
  full_name, private, html_url)
select pg_temp.tid(13, n), workspace_id, id, pg_temp.tid(10, 1), 99108000 + n, 'bulk-' || n,
  'factory-access/bulk-' || n, true, 'https://github.com/factory-access/bulk-' || n
from fixture_factories cross join generate_series(1, 500) n where slot = 1;
insert into public.workspace_repository_profiles(id, workspace_id, github_repository_id, is_primary)
select pg_temp.tid(14, n), workspace_id, pg_temp.tid(13, n), false
from fixture_factories cross join generate_series(1, 500) n where slot = 1;
set local session_replication_role = replica;
select pg_temp.add_revisions(16, 1, 500);
set local session_replication_role = origin;

set local track_functions = 'all';
create function pg_temp.helper_calls() returns table(per_row bigint, per_statement bigint) language sql volatile as $$
  select coalesce(sum(calls) filter (where funcname in ('can_access_factory', 'can_access_session')), 0)::bigint,
    coalesce(sum(calls) filter (where funcname = 'current_user_factory_ids'), 0)::bigint
  from pg_stat_xact_user_functions where schemaname = 'internal';
$$;
create temp table call_counts(relation text, rows_read bigint, per_row bigint, per_statement bigint);
create function pg_temp.count_calls(relation text) returns void language plpgsql as $$
declare before record; after record; rows_read bigint;
begin
  select * into before from pg_temp.helper_calls();
  set local role authenticated;
  execute format('select count(*) from public.%I where workspace_id = %L', relation, pg_temp.tid(1, 1)) into rows_read;
  reset role;
  select * into after from pg_temp.helper_calls();
  insert into call_counts values (relation, rows_read, after.per_row - before.per_row,
    after.per_statement - before.per_statement);
end;
$$;
select set_config('request.jwt.claims', claims, true) from callers where slot = 3;
select pg_temp.count_calls('sessions');
select pg_temp.count_calls('agent_runs');
select pg_temp.count_calls('github_repositories');
select pg_temp.count_calls('workspace_repository_profiles');
select pg_temp.count_calls('factory_definition_revisions');

select is(rows_read, case relation when 'agent_runs' then 502 else 501 end::bigint,
  'a member counts every visible row of ' || relation) from call_counts order by relation;
select is(per_row, 0::bigint, 'reading ' || relation || ' calls no per-row access helper')
from call_counts order by relation;
-- agent_runs reads sessions inside its policy, and profiles read repositories inside theirs, so
-- each of the two policies resolves the set once.
select is(per_statement, case when relation in ('sessions', 'github_repositories', 'factory_definition_revisions') then 1 else 2 end::bigint,
  'reading ' || relation || ' resolves the caller''s factories once per policy, not per row')
from call_counts order by relation;

create function pg_temp.plan(relation text) returns text language plpgsql as $$
declare plan json;
begin
  set local role authenticated;
  execute format('explain (format json, costs off) select id from public.%I where workspace_id = %L', relation,
    pg_temp.tid(1, 1)) into plan;
  reset role;
  return plan::text;
end;
$$;
select ok(pg_temp.plan(relation) ~ 'InitPlan' and pg_temp.plan(relation) !~ 'can_access_',
  'the ' || relation || ' policy is planned as an InitPlan without a per-row helper')
from call_counts order by relation;
-- As EXISTS or IN, the planner may hash every tenant's parent rows once the table is large, which
-- no small fixture shows, so check the form: a scalar subquery stays a primary-key probe per row.
select ok(pg_get_expr(polqual, polrelid) !~* '\m(exists|in)\M', polname || ' reads its parent through a scalar subquery')
from pg_policy where (polrelid, polname) in (('public.agent_runs'::regclass, 'agent_runs_select_membership'),
  ('public.workspace_repository_profiles'::regclass, 'workspace_repository_profiles_select_membership'))
order by polname;

select * from finish();
rollback;
