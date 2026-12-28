-- How many agent jobs a workspace runs at once. All fixtures roll back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
set local request.jwt.claim.sub = '5c20a904-0000-4000-8000-000000000001';

create function pg_temp.cc_id(slot integer) returns uuid language sql immutable as $$
  select ('5c20a904-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

select public.set_git_continuity_release(true, revision, 'Claim concurrency fixture')
from public.get_git_continuity_release_state() where not enabled;
-- Leave existing queued work outside every claim. All fixture changes roll back.
update public.agent_jobs set scheduled_at = now() + interval '1 day' where status = 'queued';

insert into auth.users(id, email) values (pg_temp.cc_id(1), 'claim-concurrency-owner@example.test');
insert into public.workspaces(id, slug, name)
values (pg_temp.cc_id(2), 'claim-claim-concurrency', 'Claim concurrency');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.cc_id(3), pg_temp.cc_id(2), pg_temp.cc_id(1), 'human', 'owner');
create temp table fixture_factory(slot integer primary key, factory_id uuid not null, concurrency_limit integer not null);
insert into fixture_factory
select 0, id, 1 from public.factories where workspace_id = pg_temp.cc_id(2) and is_default
union all select 1, (public.create_factory(pg_temp.cc_id(2), pg_temp.cc_id(1), 'Three', 'three')).id, 3
union all select 2, (public.create_factory(pg_temp.cc_id(2), pg_temp.cc_id(1), 'Nine', 'nine')).id, 9;

insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.cc_id(6), pg_temp.cc_id(2), 92040001, 'https://github.test/installations/92040001', 920400,
  'Organization', 'claim-concurrency', '{"contents":"write","pull_requests":"write"}');
insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential)
values (pg_temp.cc_id(1), 'platform_api_key', 'never-project-private-concurrency-credential');
insert into public.workspace_sandbox_settings(workspace_id, active_provider)
values (pg_temp.cc_id(2), 'e2b')
on conflict (workspace_id) do update set active_provider = excluded.active_provider;
insert into public.workspace_e2b_sandbox_connections(workspace_id, encrypted_api_key)
values (pg_temp.cc_id(2), 'never-project-private-concurrency-sandbox');
create temp table fixture_policy as select * from public.save_execution_policy(
  pg_temp.cc_id(2), pg_temp.cc_id(1), 0,
  '{"version":1,"maxRepairAttempts":3,"maxExecutionMs":3600000,"maxTotalTokens":null,"maxCostUsd":null}');

-- The published revisions of the three factories still carry the old agent.concurrencyLimit: 1, 3 and 9.
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.cc_id(10 + slot), pg_temp.cc_id(2), factory_id, 'Pipeline ' || slot, slot = 0
from fixture_factory;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md, anyone_can_approve)
select pg_temp.cc_id(20 + slot), pg_temp.cc_id(10 + slot), pg_temp.cc_id(2), 1,
  'build', 'Build', 'Write the private artifact.', true
from fixture_factory;
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
select pg_temp.cc_id(30 + slot), pg_temp.cc_id(2), factory_id, pg_temp.cc_id(6), 92040030 + slot,
  'repo-' || slot, 'fixture/repo-' || slot, true, 'https://github.test/fixture/repo-' || slot, 'main'
from fixture_factory;

with admitted as (
  select fixture.factory_id, jsonb_build_object('schemaVersion', 1, 'kind', 'serial', 'sandboxProvider', 'e2b',
    'pipelineId', pg_temp.cc_id(10 + fixture.slot), 'repositoryId', pg_temp.cc_id(30 + fixture.slot),
    'executionPolicyRevisionId', policy.id, 'deliveryPolicyRevisionId', null,
    'skillIds', '[]'::jsonb, 'toolIds', '[]'::jsonb, 'operatingRulesMd', '', 'operatingRuleStageIds', '[]'::jsonb,
    'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5', 'effort', null,
      'concurrencyLimit', fixture.concurrency_limit, 'stallTimeoutMs', 900000, 'maxRetries', 3),
    'implementationAgent', jsonb_build_object('agentId', agent.id, 'promptRevisionId', prompt.id,
      'promptMd', prompt.prompt_md, 'promptSha256', prompt.prompt_sha256),
    'stages', jsonb_build_array(jsonb_build_object('id', pg_temp.cc_id(20 + fixture.slot), 'slug', 'build',
      'name', 'Build', 'description', '', 'promptTemplateMd', 'Write the private artifact.',
      'anyoneCanApprove', true, 'previousStageIds', '[]'::jsonb, 'approverMemberIds', '[]'::jsonb)))::text body
  from fixture_factory fixture cross join fixture_policy policy
  join public.factory_agents agent on agent.factory_id = fixture.factory_id and agent.is_default
  join public.factory_agent_prompt_revisions prompt on prompt.agent_id = agent.id and prompt.revision_number = 1
), revision as (
  insert into public.factory_definition_revisions(workspace_id, factory_id, schema_version, definition_json, canonical_digest, created_by)
  select pg_temp.cc_id(2), factory_id, 1, body, encode(sha256(convert_to(body, 'UTF8')), 'hex'), pg_temp.cc_id(1)
  from admitted returning *
)
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
select workspace_id, factory_id, id, 1, pg_temp.cc_id(1) from revision;

create function pg_temp.create_pinned_session(factory_slot integer, request_slot integer)
returns table(session_id uuid, session_number integer, workspace_slug text, job_id uuid, run_id uuid)
language sql as $$
  select created.* from fixture_factory fixture
  join public.factory_definition_revisions revision on revision.factory_id = fixture.factory_id
  cross join lateral public.create_session_command_once(
    pg_temp.cc_id(2), pg_temp.cc_id(3), pg_temp.cc_id(request_slot), repeat('a', 64),
    revision.canonical_digest, 'Never-project-private-concurrency-title', 'Never-project-private-concurrency-prompt',
    'codex', 'gpt-5.5', '{}', target_factory_id => fixture.factory_id) created
  where fixture.slot = factory_slot
$$;

create temp table waiting(number integer primary key, job_id uuid);
insert into waiting select number, (select job_id from pg_temp.create_pinned_session(number % 3, 100 + number))
from generate_series(1, 7) number;
select ok((select bool_and(session.execute_pinned_definition and revision.factory_id = fixture.factory_id)
  from waiting join public.agent_jobs job on job.id = waiting.job_id
  join public.sessions session on session.id = job.session_id
  join public.factory_definition_revisions revision on revision.id = session.factory_definition_revision_id
  join fixture_factory fixture on fixture.slot = waiting.number % 3),
  'each job executes a definition pinned in its own factory');

-- Claims until nothing is left to claim, for one saved limit, worker default and queue order, then undoes it.
create function pg_temp.claimed(saved integer, worker_default integer, shuffle integer) returns integer[] language plpgsql as $$
declare claimed integer[] := '{}'; job uuid;
begin
  begin
    update public.agent_jobs job set created_at = now() - interval '1 hour' + ordered.place * interval '1 second'
    from (select job_id, row_number() over (order by md5(number || '/' || shuffle)) as place from waiting) ordered
    where job.id = ordered.job_id;
    if saved is not null then
      insert into public.workspace_agent_config(workspace_id, key, value_json)
      values (pg_temp.cc_id(2), 'concurrency_limit', to_jsonb(saved))
      on conflict (workspace_id, key) do update set value_json = excluded.value_json;
    end if;
    loop
      select id into job from public.claim_next_agent_job(false, worker_default, 'node');
      exit when job is null;
      claimed := claimed || (select number from waiting where job_id = job);
    end loop;
    if exists (select 1 from waiting join public.agent_jobs blocked on blocked.id = waiting.job_id
      where waiting.number <> all (claimed) and (blocked.status <> 'queued' or blocked.attempt_count <> 0)) then
      raise exception 'A job above the limit did not stay queued with its attempts unspent';
    end if;
    raise exception 'undo' using errcode = 'P0777';
  exception when sqlstate 'P0777' then return claimed;
  end;
end;
$$;

-- Fix: 5c20a904 (#1203)
select is_empty($$
  select saved, worker_default, shuffle, claimed, expected
  from unnest(array[null, 1, 2, 5, 10]) saved cross join unnest(array[1, 4]) worker_default
  cross join generate_series(1, 2) shuffle
  cross join lateral pg_temp.claimed(saved, worker_default, shuffle) claimed
  cross join lateral (
    select array_agg(number order by md5(number || '/' || shuffle)) from (
      select number from waiting order by md5(number || '/' || shuffle) limit coalesce(saved, worker_default)) oldest
  ) wanted(expected)
  where claimed is distinct from expected
$$, 'a workspace runs its oldest jobs up to its one saved limit, or the worker default, in every factory');

select * from finish();
rollback;
