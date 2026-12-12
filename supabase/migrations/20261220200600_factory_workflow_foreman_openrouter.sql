-- Migration: factory_workflow_foreman_openrouter
--
-- The workflow foreman could only run from a Codex execution profile: it called
-- the OpenAI Responses API with the profile's bound OpenAI key. New workspaces
-- default to the OpenCode agent with OpenRouter models, so a foreman profile may
-- now also be an OpenCode profile whose model is `openrouter/<author>/<model>`.
-- Its existing scoped credential binding (agent provider `opencode`, OpenCode
-- provider `openrouter`, checked by `lock_definition_credential_binding`) already
-- resolves the OpenRouter key; the worker then calls OpenRouter with that key
-- and the profile's own model.
--
-- 1. `internal.factory_workflow_foreman_provider_route(definition)` names the
--    inference API a profile selects: `openai` for Codex with a model,
--    `openrouter` for OpenCode with exactly `openrouter/<author>/<model>`
--    (no moving `~` aliases, which cannot be priced or pinned), else null.
--    It mirrors `foremanProviderRoute()` in
--    `src/lib/factory-workflows/foreman-provider-route.ts`.
-- 2. `internal.is_enrollable_factory_workflow_foreman` and
--    `internal.begin_factory_workflow_foreman_inference_before_triage` accept
--    either route instead of Codex only. Both bodies are otherwise copied
--    unchanged from the baseline.
-- 3. An issued ticket now names its `providerRoute`, so the worker binds the
--    matching transport. `inference_model` keeps the profile's model verbatim.
--    Existing Codex profiles, issued runs and settlements are unchanged.

set lock_timeout = '5s';

create function internal.factory_workflow_foreman_provider_route(p_definition jsonb) returns text
    language sql immutable
    set search_path to ''
    as $$
  select case
    when p_definition#>>'{agent,provider}' = 'codex'
      and nullif(btrim(p_definition#>>'{agent,model}'), '') is not null then 'openai'
    when p_definition#>>'{agent,provider}' = 'opencode'
      and p_definition#>>'{agent,model}' ~
        '^openrouter/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$'
      then 'openrouter'
  end;
$$;

revoke all on function internal.factory_workflow_foreman_provider_route(jsonb) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION internal.is_enrollable_factory_workflow_foreman(p_workspace_id uuid, p_factory_id uuid, p_plan jsonb) RETURNS boolean
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
declare
  route record;
  profile jsonb;
begin
  for route in select key, value from jsonb_each(p_plan#>'{routePolicy,nodes}') loop
    if not (route.value ? 'foremanProfile') then continue; end if;
    profile := route.value->'foremanProfile';
    if jsonb_typeof(profile) is distinct from 'object'
      or jsonb_typeof(p_plan->'delegationPolicy') is distinct from 'object' then
      return false;
    end if;
    if profile - array['definitionRevisionId', 'definitionDigest'] <> '{}'::jsonb
      or jsonb_typeof(profile->'definitionRevisionId') is distinct from 'string'
      or jsonb_typeof(profile->'definitionDigest') is distinct from 'string'
      or not exists (
        select 1 from public.factory_definition_revisions revision
        where (revision.workspace_id, revision.factory_id, revision.id::text, revision.canonical_digest) =
          (p_workspace_id, p_factory_id, profile->>'definitionRevisionId', profile->>'definitionDigest')
          and revision.definition_json::jsonb ?& array['executionGrant', 'credentialBindingId']
          and not (revision.definition_json::jsonb ? 'modelRouting')
          and internal.factory_workflow_foreman_provider_route(revision.definition_json::jsonb) is not null
          and exists (
            select 1 from jsonb_array_elements(p_plan->'nodes') node
            where (node->>'id', node->>'kind', node->>'agentPromptRevisionId') =
              (route.key, 'route', revision.definition_json::jsonb#>>'{implementationAgent,promptRevisionId}')
          )
          and exists (
            select 1 from public.factory_definition_activations activation
            where (activation.workspace_id, activation.factory_id, activation.revision_id) =
              (revision.workspace_id, revision.factory_id, revision.id)
          )
      ) then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

CREATE OR REPLACE FUNCTION internal.begin_factory_workflow_foreman_inference_before_triage(p_root_session_id uuid, p_workspace_id uuid, p_factory_id uuid, p_expected_generation bigint, p_ownership_token uuid, p_route_occurrence_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  execution internal.factory_workflow_executions;
  invocation internal.factory_workflow_foreman_runs;
  root public.sessions;
  parent public.sessions;
  parent_id uuid;
  source_run_id uuid;
  route_node jsonb;
  route_policy jsonb;
  profile_pin jsonb;
  profile public.factory_definition_revisions;
  profile_definition jsonb;
  root_definition jsonb;
  parent_definition jsonb;
  root_grant public.factory_execution_grants;
  parent_grant public.factory_execution_grants;
  profile_grant public.factory_execution_grants;
  binding public.factory_secret_bindings;
  prompt public.factory_agent_prompt_revisions;
  input_pin public.session_factory_admission_inputs;
  encrypted_credential text;
  offered_children jsonb;
  budget_policy jsonb;
  root_budget record;
  consumed record;
  reserved_tokens bigint;
  reserved_cost_usd numeric;
  issue_time timestamptz;
begin
  execution := internal.lock_factory_workflow_owner(p_root_session_id, p_workspace_id, p_factory_id,
    p_expected_generation, p_ownership_token);
  select run.* into invocation from internal.factory_workflow_foreman_runs run
  where (run.root_session_id, run.route_occurrence_id) = (p_root_session_id, p_route_occurrence_id);
  if found then
    return jsonb_build_object('status', 'existing', 'run', internal.factory_workflow_foreman_run_projection(invocation));
  end if;

  if execution.graph_revision_id is null then
    return jsonb_build_object('status', 'blocked', 'code', 'profile_unavailable');
  end if;
  select node into route_node
  from internal.factory_workflow_node_occurrences occurrence
  cross join lateral jsonb_array_elements(execution.workflow_json::jsonb->'nodes') node
  where (occurrence.root_session_id, occurrence.occurrence_id, occurrence.node_kind) =
    (p_root_session_id, p_route_occurrence_id, 'route') and node->>'id' = occurrence.node_id
    and node->>'kind' = 'route';
  if not found then return jsonb_build_object('status', 'blocked', 'code', 'route_unavailable'); end if;
  if exists (select 1 from internal.factory_workflow_node_results result
    where (result.root_session_id, result.occurrence_id) = (p_root_session_id, p_route_occurrence_id)) then
    return jsonb_build_object('status', 'blocked', 'code', 'route_already_decided');
  end if;
  route_policy := execution.workflow_json::jsonb#>array['routePolicy', 'nodes', route_node->>'id'];
  profile_pin := route_policy->'foremanProfile';
  if jsonb_typeof(profile_pin) is distinct from 'object'
    or profile_pin - array['definitionRevisionId', 'definitionDigest'] <> '{}'::jsonb then
    return jsonb_build_object('status', 'blocked', 'code', 'profile_unavailable');
  end if;

  select session.* into strict root from public.sessions session
  where (session.id, session.workspace_id, session.factory_id) = (p_root_session_id, p_workspace_id, p_factory_id);
  if root.execution_purpose <> 'production' or not root.execute_pinned_definition or root.phase_status = 'rejected'
    or (root.archived_at is not null and root.phase_status <> 'approved') then
    return jsonb_build_object('status', 'blocked', 'code', 'root_unavailable');
  end if;

  -- The nearest delegated ancestor owns the route, otherwise the root owns it.
  with recursive ancestry(occurrence_id, distance) as (
    select p_route_occurrence_id, 0
    union all
    select transition.source_occurrence_id, ancestry.distance + 1
    from ancestry join internal.factory_workflow_transition_receipts transition
      on (transition.root_session_id, transition.target_occurrence_id) = (p_root_session_id, ancestry.occurrence_id)
    where ancestry.distance < 1023
  )
  select coalesce((select marker.child_session_id from ancestry join internal.factory_workflow_delegations marker
    on (marker.root_session_id, marker.workspace_id, marker.factory_id, marker.target_occurrence_id) =
      (p_root_session_id, p_workspace_id, p_factory_id, ancestry.occurrence_id)
    order by ancestry.distance limit 1), p_root_session_id) into parent_id;

  if not internal.recheck_factory_workflow_delegation_lineage(
    p_root_session_id, p_workspace_id, p_factory_id, parent_id
  ) then
    return jsonb_build_object('status', 'blocked', 'code', 'parent_unavailable');
  end if;
  select session.* into strict parent from public.sessions session
  where (session.id, session.workspace_id, session.factory_id) = (parent_id, p_workspace_id, p_factory_id);

  budget_policy := execution.workflow_json::jsonb->'delegationPolicy';
  select * into strict root_budget from public.get_session_execution_budget(p_root_session_id);
  if budget_policy is null or root_budget.policy_revision is null then
    return jsonb_build_object('status', 'blocked', 'code', 'execution_policy_required');
  end if;
  if root_budget.exhaustion_code is not null or root_budget.remaining_execution_ms <= 0 then
    return jsonb_build_object('status', 'blocked', 'code', 'budget_exhausted');
  end if;
  reserved_tokens := (budget_policy->>'maxTokensPerAttempt')::bigint;
  reserved_cost_usd := (budget_policy->>'maxCostUsdPerAttempt')::numeric;
  select * into strict consumed from internal.factory_workflow_attempt_budget(p_root_session_id, budget_policy);
  if consumed.attempts + 1 > (budget_policy->>'maxAttempts')::integer
    or consumed.tokens + reserved_tokens > least(root_budget.max_total_tokens, (budget_policy->>'maxTotalTokens')::bigint)
    or consumed.spend_usd + reserved_cost_usd > least(root_budget.max_cost_usd, (budget_policy->>'maxCostUsd')::numeric) then
    return jsonb_build_object('status', 'blocked', 'code', 'budget_exhausted');
  end if;

  select revision.* into profile from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id::text, revision.canonical_digest) =
    (p_workspace_id, p_factory_id, profile_pin->>'definitionRevisionId', profile_pin->>'definitionDigest')
    and exists (select 1 from public.factory_definition_activations activation
      where (activation.workspace_id, activation.factory_id, activation.revision_id) =
        (revision.workspace_id, revision.factory_id, revision.id));
  if not found then return jsonb_build_object('status', 'blocked', 'code', 'profile_unavailable'); end if;
  profile_definition := profile.definition_json::jsonb;
  if profile_definition ? 'modelRouting'
    or internal.factory_workflow_foreman_provider_route(profile_definition) is null
    or profile_definition#>>'{implementationAgent,promptRevisionId}' is distinct from route_node->>'agentPromptRevisionId'
    or profile_definition->>'repositoryId' is distinct from root.github_repository_id::text then
    return jsonb_build_object('status', 'blocked', 'code', 'profile_unavailable');
  end if;

  select revision.* into prompt from public.factory_agent_prompt_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id::text, revision.agent_id::text) =
    (p_workspace_id, p_factory_id, route_node->>'agentPromptRevisionId', profile_definition#>>'{implementationAgent,agentId}')
    and revision.prompt_sha256 = profile_definition#>>'{implementationAgent,promptSha256}'
    and revision.prompt_sha256 = encode(sha256(convert_to(revision.prompt_md, 'UTF8')), 'hex')
    and octet_length(convert_to(revision.prompt_md, 'UTF8')) <= 24576;
  if not found then return jsonb_build_object('status', 'blocked', 'code', 'profile_unavailable'); end if;

  root_definition := internal.pinned_session_execution_definition(root);
  select approved.* into root_grant from public.session_factory_admission_inputs pin
  join public.factory_execution_grants approved on (approved.workspace_id, approved.factory_id, approved.id, approved.version) =
    (pin.workspace_id, pin.factory_id, pin.execution_grant_id, pin.execution_grant_version)
  where pin.session_id = root.id;
  if parent.id = root.id then
    parent_definition := root_definition;
    parent_grant := root_grant;
  else
    parent_definition := internal.pinned_session_execution_definition(parent);
    select approved.* into parent_grant from public.session_factory_admission_inputs pin
    join public.factory_execution_grants approved on (approved.workspace_id, approved.factory_id, approved.id, approved.version) =
      (pin.workspace_id, pin.factory_id, pin.execution_grant_id, pin.execution_grant_version)
    where pin.session_id = parent.id;
  end if;
  profile_grant := internal.resolve_definition_execution_grant(p_workspace_id, p_factory_id, profile_definition,
    root.github_repository_id, (profile_definition->>'executionPolicyRevisionId')::uuid);
  if internal.factory_workflow_delegated_scope_is_subset(profile_grant, root_grant, profile_definition, root_definition) is not true
    or internal.factory_workflow_delegated_scope_is_subset(profile_grant, parent_grant, profile_definition, parent_definition) is not true
    or (route_node ? 'grantId' and not exists (
      select 1 from jsonb_array_elements(execution.workflow_json::jsonb->'grants') declared
      where (declared->>'id', declared->'version') = (root_grant.id::text, to_jsonb(root_grant.version))
        and declared->>'id' = route_node->>'grantId'
    )) then
    raise exception 'The foreman profile exceeds inherited execution authority.' using errcode = '42501';
  end if;
  binding := internal.lock_definition_credential_binding(p_workspace_id, p_factory_id, profile_definition,
    profile_grant.id, profile_grant.service_principal_id);
  select secret.encrypted_value into strict encrypted_credential from public.workspace_secrets secret
  where (secret.workspace_id, secret.id) = (p_workspace_id, binding.workspace_secret_id);

  select pin.* into strict input_pin from public.session_factory_admission_inputs pin
  where (pin.session_id, pin.workspace_id, pin.factory_id) = (parent.id, p_workspace_id, p_factory_id);
  select head.checkpoint_run_id into source_run_id from public.session_git_heads head
  where (head.session_id, head.workspace_id) = (parent.id, p_workspace_id) for share;
  select coalesce(jsonb_agg(jsonb_build_object(
      'childRef', 'child-' || offered.child_session_id,
      'childSessionId', offered.child_session_id,
      'targetOccurrenceId', offered.target_occurrence_id,
      'phaseStatus', offered.phase_status
    ) order by offered.created_at, offered.child_session_id), '[]'::jsonb) into offered_children
  from (
    select marker.child_session_id, marker.target_occurrence_id, marker.created_at, child.phase_status
    from internal.factory_workflow_delegations marker join public.sessions child on child.id = marker.child_session_id
    where (marker.root_session_id, marker.workspace_id, marker.factory_id, marker.parent_session_id) =
      (p_root_session_id, p_workspace_id, p_factory_id, parent.id)
    order by marker.created_at, marker.child_session_id limit 16
  ) offered;

  issue_time := clock_timestamp();
  insert into internal.factory_workflow_foreman_runs (
    root_session_id, route_occurrence_id, workspace_id, factory_id, issued_generation, issued_owner_hash,
    workflow_digest, parent_session_id, source_checkpoint_run_id, offered_children, profile_revision_id, profile_digest,
    prompt_revision_id, prompt_sha256, inference_model, execution_grant_id, execution_grant_version, credential_binding_id,
    reserved_tokens, reserved_cost_usd, issued_at, deadline_at
  ) values (
    p_root_session_id, p_route_occurrence_id, p_workspace_id, p_factory_id, execution.generation,
    sha256(convert_to(p_ownership_token::text, 'UTF8')), execution.workflow_digest, parent.id, source_run_id, offered_children,
    profile.id, profile.canonical_digest, prompt.id, prompt.prompt_sha256, profile_definition#>>'{agent,model}',
    profile_grant.id, profile_grant.version, binding.id, reserved_tokens, reserved_cost_usd, issue_time,
    issue_time + least(root_budget.remaining_execution_ms, 30000) * interval '1 millisecond'
  ) returning * into invocation;

  return jsonb_build_object(
    'status', 'issued', 'foremanRunId', invocation.foreman_run_id, 'issueId', invocation.issue_id,
    'rootSessionId', p_root_session_id, 'workspaceId', p_workspace_id, 'factoryId', p_factory_id,
    'routeOccurrenceId', p_route_occurrence_id, 'routeNodeId', route_node->>'id',
    'workflowDigest', execution.workflow_digest, 'executionGeneration', execution.generation,
    'providerRoute', internal.factory_workflow_foreman_provider_route(profile_definition),
    'model', invocation.inference_model, 'promptRevisionId', prompt.id, 'promptSha256', prompt.prompt_sha256,
    'promptMd', prompt.prompt_md, 'encryptedCredential', encrypted_credential,
    'reservedTokens', reserved_tokens, 'reservedCostUsd', reserved_cost_usd,
    'maxInputBytes', 49152, 'maxOutputTokens', least(reserved_tokens, 4096),
    'deadlineAt', invocation.deadline_at,
    'parentSessionId', parent.id, 'sourceCheckpointRunId', source_run_id,
    'title', left(input_pin.original_title, 200), 'taskPromptMd', left(input_pin.original_prompt_md, 12000),
    'allowedDestinationIds', route_policy->'allowedDestinationIds',
    'offeredChildren', offered_children
  );
end;
$$;
