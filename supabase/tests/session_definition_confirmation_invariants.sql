begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(2);
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.sdc_id(kind integer, slot integer) returns uuid language sql immutable as $$
  select ('5129ee7c-000' || kind || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
-- Workspace n has published n - 1 definitions, so the first has no active one.
insert into auth.users(id, email) values (pg_temp.sdc_id(1, 1), 'definition-confirmation@example.test');
insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential)
values (pg_temp.sdc_id(1, 1), 'platform_api_key', 'synthetic-ciphertext');
insert into public.workspaces(id, slug, name)
select pg_temp.sdc_id(2, slot), 'definition-confirmation-' || slot, 'Definition confirmation' from generate_series(1, 4) slot;
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
select pg_temp.sdc_id(3, slot), pg_temp.sdc_id(2, slot), pg_temp.sdc_id(1, 1), 'human', 'owner' from generate_series(1, 4) slot;
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.sdc_id(4, slot), factory.workspace_id, factory.id, 'Confirmation', true
from generate_series(1, 4) slot join public.factories factory on factory.workspace_id = pg_temp.sdc_id(2, slot) and factory.is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select pg_temp.sdc_id(5, slot), pg_temp.sdc_id(4, slot), pg_temp.sdc_id(2, slot), 1, 'build', 'Build', 'Prompt' from generate_series(1, 4) slot;
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
select pg_temp.sdc_id(6, slot), pg_temp.sdc_id(2, slot), 51290000 + slot, 'https://github.test/installations/' || slot, 5129,
  'Organization', 'fixture', '{"contents":"write"}' from generate_series(1, 4) slot;
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
select pg_temp.sdc_id(7, slot), factory.workspace_id, factory.id, pg_temp.sdc_id(6, slot), 51290000 + slot, 'app', 'fixture/app', true,
  'https://github.test/fixture/app', 'main'
from generate_series(1, 4) slot join public.factories factory on factory.workspace_id = pg_temp.sdc_id(2, slot) and factory.is_default;
create temp table published as
select slot, activation, body, encode(sha256(convert_to(body, 'UTF8')), 'hex') as digest
from generate_series(1, 4) slot cross join lateral generate_series(1, slot - 1) activation
cross join lateral (select jsonb_build_object('schemaVersion', 1, 'kind', 'serial', 'pipelineId', pg_temp.sdc_id(4, slot),
  'repositoryId', pg_temp.sdc_id(7, slot), 'operatingRulesMd', 'Revision ' || activation,
  'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5', 'maxRetries', 2), 'sandboxProvider', 'e2b', 'toolIds', '[]'::jsonb,
  'stages', jsonb_build_array(jsonb_build_object('id', pg_temp.sdc_id(5, slot), 'slug', 'build', 'name', 'Build')))::text as body) definition;
with revision as (
  insert into public.factory_definition_revisions(workspace_id, factory_id, schema_version, definition_json, canonical_digest, created_by)
  select factory.workspace_id, factory.id, 1, body, digest, pg_temp.sdc_id(1, 1)
  from published join public.factories factory on factory.workspace_id = pg_temp.sdc_id(2, slot) and factory.is_default
  returning id, workspace_id, factory_id, canonical_digest
)
insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
select revision.workspace_id, revision.factory_id, revision.id, published.activation, pg_temp.sdc_id(1, 1)
from revision join published on published.digest = revision.canonical_digest;

create function pg_temp.confirm(slot integer, request integer, expected text) returns text language plpgsql as $$
begin
  perform public.create_confirmed_factory_session_once_with_first_job(pg_temp.sdc_id(2, slot), pg_temp.sdc_id(3, slot),
    pg_temp.sdc_id(8, request), md5(request::text) || md5('request' || request), expected, 'Confirmed', 'Build it', 'codex', 'gpt-5.5',
    '{}'::uuid[], session_github_repository_id => pg_temp.sdc_id(7, slot));
  return 'created';
exception when others then return sqlstate || ' ' || sqlerrm;
end;
$$;

-- Every workspace is asked to confirm no definition, each published digest, and digests nobody published.
create temp table confirmation as
with expectation as (
  select '' as digest union select digest from published union select md5('x' || seed) || md5('y' || seed) from generate_series(1, 4) seed
), attempt as materialized (
  select slot, digest as expected, (row_number() over (order by slot, digest))::integer as request
  from generate_series(1, 4) slot cross join expectation
)
select slot, expected, coalesce((select digest from published latest where latest.slot = attempt.slot
  order by activation desc limit 1), '') as active, pg_temp.confirm(slot, request, expected) as answer
from attempt;

-- Fix: 5129ee7c (#669)
select is_empty($$select slot, active, expected, answer from confirmation
  where expected = active and answer <> 'created'$$,
  'a session is created when the definition active at commit, or its absence, is the one the caller validated');
select is_empty($$select slot, active, expected, answer from confirmation
  where expected <> active and answer <> 'P0003 The active factory definition changed.'$$,
  'a session is refused when any other definition, or none, is active at commit');

select * from finish();
rollback;
