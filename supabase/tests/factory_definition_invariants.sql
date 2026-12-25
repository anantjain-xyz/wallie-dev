-- Rules for who may change a factory definition. Commands run against active and archived
-- factories, default and additional. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.fdi_id(slot integer) returns uuid language sql immutable as $$
  select ('5b1848f8-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values (pg_temp.fdi_id(1), 'definition-invariants@example.test');
insert into public.workspaces(id, slug, name) select pg_temp.fdi_id(10 + slot), 'definition-invariants-' || slot, 'Definition ' || slot
from generate_series(1, 2) slot;
insert into public.workspace_members(workspace_id, user_id, kind, role)
select pg_temp.fdi_id(10 + slot), pg_temp.fdi_id(1), 'human', 'owner' from generate_series(1, 2) slot;
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
select pg_temp.fdi_id(20 + slot), pg_temp.fdi_id(10 + slot), 5184800 + slot, 'https://github.com/installations/' || slot, 51848,
  'Organization', 'Fixture', '{"contents":"write","pull_requests":"write"}' from generate_series(1, 2) slot;
insert into public.workspace_sandbox_settings(workspace_id, active_provider)
select pg_temp.fdi_id(10 + slot), 'e2b' from generate_series(1, 2) slot
on conflict (workspace_id) do update set active_provider = excluded.active_provider;
insert into public.workspace_e2b_sandbox_connections(workspace_id, encrypted_api_key)
select pg_temp.fdi_id(10 + slot), 'fixture-ciphertext' from generate_series(1, 2) slot;

-- Workspace 1 keeps its factories active, workspace 2 archives them after each has a saved draft.
create temp table factory_case(slot integer primary key, workspace_id uuid, factory_id uuid, is_default boolean, status text,
  definition text, digest text, draft_id uuid);
insert into factory_case(slot, workspace_id, factory_id, is_default, status)
select 1 + (row_number() over (order by workspace_id, is_default))::integer, workspace_id, id, is_default,
  case workspace_id when pg_temp.fdi_id(11) then 'active' else 'archived' end
from (
  select workspace_id, id, true as is_default from public.factories where workspace_id in (pg_temp.fdi_id(11), pg_temp.fdi_id(12)) and is_default
  union all
  select pg_temp.fdi_id(10 + slot), (public.create_factory(pg_temp.fdi_id(10 + slot), pg_temp.fdi_id(1), 'Additional', 'additional')).id, false
  from generate_series(1, 2) slot
) factory;
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.fdi_id(30 + slot), workspace_id, factory_id, 'Pipeline ' || slot, is_default from factory_case;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name)
select pg_temp.fdi_id(40 + slot), pg_temp.fdi_id(30 + slot), workspace_id, 1, 'build', 'Build' from factory_case;
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
select pg_temp.fdi_id(50 + slot), workspace_id, factory_id, case workspace_id when pg_temp.fdi_id(11) then pg_temp.fdi_id(21) else pg_temp.fdi_id(22) end,
  5184850 + slot, 'repo-' || slot, 'fixture/repo-' || slot, true, 'https://github.com/fixture/repo-' || slot, 'main' from factory_case;
update factory_case set definition = jsonb_build_object('schemaVersion', 1, 'kind', 'serial', 'sandboxProvider', 'e2b',
  'pipelineId', pg_temp.fdi_id(30 + slot), 'repositoryId', pg_temp.fdi_id(50 + slot),
  'executionPolicyRevisionId', null, 'deliveryPolicyRevisionId', null, 'skillIds', '[]'::jsonb, 'toolIds', '[]'::jsonb,
  'operatingRulesMd', '', 'operatingRuleStageIds', '[]'::jsonb,
  'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5', 'effort', null, 'concurrencyLimit', 1,
    'stallTimeoutMs', 900000, 'maxRetries', 3, 'maxTurns', 5),
  'stages', jsonb_build_array(jsonb_build_object('id', pg_temp.fdi_id(40 + slot), 'slug', 'build', 'name', 'Build', 'description', '',
    'promptTemplateMd', 'Build {{session.title}}.', 'anyoneCanApprove', true, 'previousStageIds', '[]'::jsonb,
    'approverMemberIds', '[]'::jsonb)))::text;
update factory_case set digest = encode(sha256(convert_to(definition, 'UTF8')), 'hex');
update factory_case set draft_id = (public.save_settings_factory_definition_draft(workspace_id, factory_id, pg_temp.fdi_id(1), 0,
  definition, digest, '{}', null)).id;
update public.factories factory set status = 'archived', archived_at = now()
from factory_case scope where factory.id = scope.factory_id and scope.status = 'archived';

-- Every command that takes the shared definition lock, called with placeholder arguments picked by name and
-- type: $1 workspace, $2 factory, $3 actor, $4 draft, $5 definition, $6 digest.
create temp table command as
select proc.oid::regprocedure::text as name, format('select %s(%s)', proc.oid::regproc, string_agg(case
    when arg.name = 'p_workspace_id' then '$1' when arg.name = 'p_factory_id' then '$2' when arg.name = 'p_actor_user_id' then '$3'
    when arg.name in ('p_draft_id', 'p_expected_draft_id', 'p_target_id') then '$4' when arg.name = 'p_definition_json' then '$5'
    when arg.name in ('p_canonical_digest', 'p_definition_digest') then '$6' when arg.name = 'p_target_kind' then '''draft'''
    when arg.name = 'p_target_activation_number' then '1' when arg.type = 'bigint' then '0' when arg.type = 'uuid' then 'gen_random_uuid()'
    when arg.type = 'text' then '''x''' when arg.type = 'jsonb' then '''{}''' when arg.type = 'text[]' then 'array[''e2b'']'
  end || '::' || arg.type, ', ' order by arg.position)) as call
from pg_proc proc cross join lateral (
  select position, proc.proargnames[position] as name, format_type(proc.proargtypes[position - 1], null) as type
  from generate_series(1, proc.pronargs) position
) arg
where proc.pronamespace = 'public'::regnamespace and proc.prosrc ~ 'internal\.(lock_factory_definition_head|rollback_factory_definition_at_head)'
group by proc.oid;
insert into command values
  ('capability check', $$select public.start_factory_definition_capability_check($1, (($5::jsonb)->>'repositoryId')::uuid, $3, 'e2b', 'codex', 'gpt-5', $6)$$),
  ('eligibility', $$select public.read_factory_candidate_activation_eligibility($1, $2, $3, 'draft', $4, $6, array['e2b'], array['git'])$$);

-- What each command did, undone again: 'done', 'unavailable', or the later refusal it reached.
create temp table attempt(command text, slot integer, outcome text);
do $$
declare cmd command; scope factory_case; result text;
begin
  for cmd in select * from command loop
    for scope in select * from factory_case loop
      begin
        execute cmd.call using scope.workspace_id, scope.factory_id, pg_temp.fdi_id(1), scope.draft_id, scope.definition, scope.digest;
        raise exception 'done' using errcode = 'ZZ001';
      exception
        when sqlstate 'ZZ001' then result := 'done';
        when no_data_found then result := case when sqlerrm in ('Factory is unavailable.',
          'The selected factory definition is unavailable for this check.') then 'unavailable' else sqlerrm end;
        when others then result := sqlerrm;
      end;
      insert into attempt values (cmd.name, scope.slot, result);
    end loop;
  end loop;
end;
$$;
create temp view violation as
select command, format('%s, %s %s factory: %s', command, scope.status, case when is_default then 'default' else 'additional' end, outcome) as example
from attempt join factory_case scope using (slot) where (outcome = 'unavailable') is distinct from (scope.status = 'archived');

-- Fix: 5b1848f8 (#670)
select is((select format('%s violations, such as: %s', count(*), min(example)) from violation where command not in ('capability check', 'eligibility') having count(*) > 0), null,
  'every command under the shared definition lock is refused on an archived factory and only there');
select is((select format('%s violations, such as: %s', count(*), min(example)) from violation where command = 'capability check' having count(*) > 0), null,
  'a definition capability check starts for any active factory and never for an archived one');
select is((select format('%s violations, such as: %s', count(*), min(example)) from violation where command = 'eligibility' having count(*) > 0), null,
  'candidate eligibility is readable for any active factory and never for an archived one');
select ok((select count(distinct command) >= 12 from attempt) and (select count(*) = 4 from attempt
  where outcome = 'done' and command ~ '^(save_settings_factory_definition_draft|start_factory_definition_smoke_test)'),
  'the commands include draft saves and smoke tests that succeed on an active factory');
select * from finish();
rollback;
