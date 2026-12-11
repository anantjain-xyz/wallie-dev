-- The agent concurrency limit is one workspace setting. Jobs pinned to
-- different factories' published definitions share the workspace's running
-- count and are gated by workspace_agent_config, not by the
-- agent.concurrencyLimit stored in each pinned revision.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
set local request.jwt.claim.sub = '59210000-0000-4000-8000-000000000001';

create function pg_temp.wcl_id(slot integer) returns uuid language sql immutable as $$
  select ('59210000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

select public.set_git_continuity_release(true, revision, 'Workspace concurrency fixture')
from public.get_git_continuity_release_state() where not enabled;
-- Leave existing queued work outside every claim. All fixture changes roll back.
update public.agent_jobs set scheduled_at = now() + interval '1 day' where status = 'queued';

insert into auth.users(id, email) values (pg_temp.wcl_id(1), 'workspace-concurrency-owner@example.test');
insert into public.workspaces(id, slug, name)
values (pg_temp.wcl_id(2), 'workspace-concurrency-fixture', 'Workspace concurrency');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.wcl_id(3), pg_temp.wcl_id(2), pg_temp.wcl_id(1), 'human', 'owner');
create temp table second_factory as select * from public.create_factory(
  pg_temp.wcl_id(2), pg_temp.wcl_id(1), 'Second factory', 'second-factory');
create temp table fixture_factory(slot integer primary key, factory_id uuid not null, concurrency_limit integer not null);
insert into fixture_factory
select 0, id, 1 from public.factories where workspace_id = pg_temp.wcl_id(2) and is_default
union all select 1, id, 5 from second_factory;

insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.wcl_id(6), pg_temp.wcl_id(2), 59210001, 'https://github.test/installations/59210001', 592100,
  'Organization', 'concurrency-fixture', '{"contents":"write","pull_requests":"write"}');
insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential)
values (pg_temp.wcl_id(1), 'platform_api_key', 'never-project-private-concurrency-credential');
insert into public.workspace_sandbox_settings(workspace_id, active_provider)
values (pg_temp.wcl_id(2), 'e2b')
on conflict (workspace_id) do update set active_provider = excluded.active_provider;
insert into public.workspace_e2b_sandbox_connections(workspace_id, encrypted_api_key)
values (pg_temp.wcl_id(2), 'never-project-private-concurrency-sandbox');
create temp table fixture_policy as select * from public.save_execution_policy(
  pg_temp.wcl_id(2), pg_temp.wcl_id(1), 0,
  '{"version":1,"maxRepairAttempts":3,"maxExecutionMs":3600000,"maxTotalTokens":null,"maxCostUsd":null}');

-- Each factory gets its own pipeline, repository and published revision. The
-- revisions deliberately disagree on agent.concurrencyLimit (1 and 5).
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.wcl_id(10 + slot), pg_temp.wcl_id(2), factory_id, 'Pipeline ' || slot, slot = 0
from fixture_factory;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md, anyone_can_approve)
select pg_temp.wcl_id(20 + slot), pg_temp.wcl_id(10 + slot), pg_temp.wcl_id(2), 1,
  'build', 'Build', 'Write the private artifact.', true
from fixture_factory;
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
select pg_temp.wcl_id(30 + slot), pg_temp.wcl_id(2), factory_id, pg_temp.wcl_id(6), 59210030 + slot,
  'repo-' || slot, 'fixture/repo-' || slot, true, 'https://github.test/fixture/repo-' || slot, 'main'
from fixture_factory;

with admitted as (
  select fixture.factory_id, jsonb_build_object('schemaVersion', 1, 'kind', 'serial', 'sandboxProvider', 'e2b',
    'pipelineId', pg_temp.wcl_id(10 + fixture.slot), 'repositoryId', pg_temp.wcl_id(30 + fixture.slot),
    'executionPolicyRevisionId', policy.id, 'deliveryPolicyRevisionId', null,
    'skillIds', '[]'::jsonb, 'toolIds', '[]'::jsonb, 'operatingRulesMd', '', 'operatingRuleStageIds', '[]'::jsonb,
    'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5', 'effort', null,
      'concurrencyLimit', fixture.concurrency_limit, 'stallTimeoutMs', 900000, 'maxRetries', 3),
    'implementationAgent', jsonb_build_object('agentId', agent.id, 'promptRevisionId', prompt.id,
      'promptMd', prompt.prompt_md, 'promptSha256', prompt.prompt_sha256),
    'stages', jsonb_build_array(jsonb_build_object('id', pg_temp.wcl_id(20 + fixture.slot), 'slug', 'build',
      'name', 'Build', 'description', '', 'promptTemplateMd', 'Write the private artifact.',
      'anyoneCanApprove', true, 'previousStageIds', '[]'::jsonb, 'approverMemberIds', '[]'::jsonb)))::text body
  from fixture_factory fixture cross join fixture_policy policy
  join public.factory_agents agent on agent.factory_id = fixture.factory_id and agent.is_default
  join public.factory_agent_prompt_revisions prompt on prompt.agent_id = agent.id and prompt.revision_number = 1
), revision as (
  insert into public.factory_definition_revisions(workspace_id, factory_id, schema_version, definition_json, canonical_digest, created_by)
  select pg_temp.wcl_id(2), factory_id, 1, body, encode(sha256(convert_to(body, 'UTF8')), 'hex'), pg_temp.wcl_id(1)
  from admitted returning *
)
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
select workspace_id, factory_id, id, 1, pg_temp.wcl_id(1) from revision;

create function pg_temp.create_pinned_session(factory_slot integer, request_slot integer)
returns table(session_id uuid, session_number integer, workspace_slug text, job_id uuid, run_id uuid)
language sql as $$
  select created.* from fixture_factory fixture
  join public.factory_definition_revisions revision on revision.factory_id = fixture.factory_id
  cross join lateral public.create_session_command_once(
    pg_temp.wcl_id(2), pg_temp.wcl_id(3), pg_temp.wcl_id(request_slot), repeat('a', 64),
    revision.canonical_digest, 'Never-project-private-concurrency-title', 'Never-project-private-concurrency-prompt',
    'codex', 'gpt-5.5', '{}', target_factory_id => fixture.factory_id) created
  where fixture.slot = factory_slot
$$;

create temp table pinned_job(label text primary key, factory_slot integer, job_id uuid);
insert into pinned_job select 'first', 0, job_id from pg_temp.create_pinned_session(0, 101);
insert into pinned_job select 'second', 1, job_id from pg_temp.create_pinned_session(1, 102);
insert into pinned_job select 'third', 0, job_id from pg_temp.create_pinned_session(0, 103);
-- Claim in a known order: first, second, third.
update public.agent_jobs job set created_at = now() - make_interval(secs => 10 - ordinal)
from (select job_id, row_number() over (order by label = 'third', label = 'second') ordinal from pinned_job) ordered
where job.id = ordered.job_id;

select ok((select bool_and(session.execute_pinned_definition and revision.factory_id = fixture.factory_id)
  from pinned_job pinned join public.agent_jobs job on job.id = pinned.job_id
  join public.sessions session on session.id = job.session_id
  join public.factory_definition_revisions revision on revision.id = session.factory_definition_revision_id
  join fixture_factory fixture on fixture.slot = pinned.factory_slot),
  'each job executes a definition pinned in its own factory');

-- Without a workspace row the worker's default caps every factory.
savepoint before_claims;
create temp table default_claims(job_id uuid);
insert into default_claims select id from public.claim_next_agent_job(false, 2, 'node');
insert into default_claims select id from public.claim_next_agent_job(false, 2, 'node');
insert into default_claims select id from public.claim_next_agent_job(false, 2, 'node');
select is((select count(*) from default_claims), 2::bigint,
  'with no workspace setting the worker default caps the workspace, whatever the pinned revisions say');
rollback to savepoint before_claims;

-- Workspace limit 1: the second factory's pinned revision says 5, but the
-- workspace already runs one job, so nothing else is claimed.
insert into public.workspace_agent_config(workspace_id, key, value_json)
values (pg_temp.wcl_id(2), 'concurrency_limit', '1'::jsonb);
create temp table claim_one as select * from public.claim_next_agent_job(false, 10, 'node');
select is((select id from claim_one), (select job_id from pinned_job where label = 'first'),
  'the oldest job is claimed under the workspace limit');
select is((select count(*) from public.claim_next_agent_job(false, 10, 'node')), 0::bigint,
  'a job pinned to another factory waits for the workspace-wide limit');
select is((select status::text from public.agent_jobs where id = (select job_id from pinned_job where label = 'second')),
  'queued', 'the blocked job stays queued without consuming an attempt');

-- Raising the workspace setting applies to the next claim, with no publish.
update public.workspace_agent_config set value_json = '2'::jsonb
where workspace_id = pg_temp.wcl_id(2) and key = 'concurrency_limit';
create temp table claim_two as select * from public.claim_next_agent_job(false, 10, 'node');
select is((select id from claim_two), (select job_id from pinned_job where label = 'second'),
  'the other factory''s job is claimed once the workspace limit allows it');
select is((select count(*) from public.claim_next_agent_job(false, 10, 'node')), 0::bigint,
  'the third job waits: two jobs across two factories fill a workspace limit of 2');

-- The third job's pinned revision says 1, and one job from its factory is
-- already running. The workspace setting, not the revision, decides.
update public.workspace_agent_config set value_json = '3'::jsonb
where workspace_id = pg_temp.wcl_id(2) and key = 'concurrency_limit';
create temp table claim_three as select * from public.claim_next_agent_job(false, 10, 'node');
select is((select id from claim_three), (select job_id from pinned_job where label = 'third'),
  'a pinned revision''s historical concurrencyLimit no longer gates its jobs');
select is((select count(*) from public.agent_jobs
  where workspace_id = pg_temp.wcl_id(2) and status in ('started', 'running')), 3::bigint,
  'three jobs run across two factories under one workspace limit');

select * from finish();
rollback;
