-- Migration: factory_workflow_exact_review_openrouter
--
-- An exact workflow review runs with the agent model and scoped credential of the
-- session it reviews, but only a Codex definition could supply them. A workflow
-- on an OpenCode definition (the default for new workspaces) published normally,
-- ran every branch and join, and then always failed its review with
-- `provider_unavailable`, so the steps after the review never opened.
--
-- 1. `read_factory_workflow_exact_review_provider` accepts the definitions that
--    can run the workflow foreman (`internal.is_factory_workflow_foreman_profile`):
--    a listed Codex model, or an exact, non-denylisted
--    `openrouter/<author>/<model>` OpenCode model. The worker sends the first to
--    OpenAI and the second to OpenRouter with the bound key. The returned object
--    keeps its shape, so a worker that predates this migration still reviews
--    Codex definitions.
-- 2. `internal.can_run_factory_workflow_reviews` finds the definitions that will
--    own each review, and `publish_factory_workflow_authoring_draft` refuses a
--    graph whose review could only fail. Already published graphs are unchanged.
--
-- Both replaced bodies are otherwise unchanged.

set lock_timeout = '5s';

create function internal.can_run_factory_workflow_reviews(p_workspace_id uuid, p_factory_id uuid, p_definition jsonb, p_plan jsonb)
 returns boolean
 language sql
 stable
 set search_path to ''
as $$
  -- A review belongs to the session its fork started from. That is the nearest
  -- delegated agent before the fork, or the root session, which runs the base
  -- definition. This mirrors internal.factory_workflow_branch_source().
  with recursive nodes as (
    select value->>'id' as id, value->>'kind' as kind from jsonb_array_elements(p_plan->'nodes')
  ), edges as (
    select value->>'from' as source, value->>'to' as target, value->>'kind' as kind
    from jsonb_array_elements(p_plan->'edges')
  ), forks as (
    select distinct arm.source as fork_id, result.target as join_id
    from edges arm join edges result on result.source = arm.target and result.kind = 'branch-result'
    where arm.kind = 'branch'
  ), walk(id, kind) as (
    select id, kind from nodes where kind = 'review'
    union
    select previous.id, previous.kind
    from walk
    join lateral (
      select fork.fork_id as id from forks fork where walk.kind = 'join' and fork.join_id = walk.id
      union all
      select edge.source from edges edge where walk.kind not in ('join', 'agent') and edge.target = walk.id
    ) step on true
    join nodes previous on previous.id = step.id
  ), owners as (
    select p_definition as definition from walk where walk.id = p_plan->>'entryNodeId' and walk.kind <> 'agent'
    union all
    select revision.definition_json::jsonb
    from walk join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id::text) =
        (p_workspace_id, p_factory_id, p_plan#>>array['delegationPolicy','targets',walk.id,'definitionRevisionId'])
    where walk.kind = 'agent'
  )
  -- Model routing picks the root session's agent at admission, so it is checked then.
  select not exists (
    select 1 from owners
    where not (owners.definition ? 'modelRouting')
      and not internal.is_factory_workflow_foreman_profile(owners.definition)
  );
$$;

revoke all on function internal.can_run_factory_workflow_reviews(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.read_factory_workflow_exact_review_provider(p_root_session_id uuid, p_workspace_id uuid, p_factory_id uuid, p_expected_generation bigint, p_ownership_token uuid, p_review_id uuid, p_review_run_id uuid, p_permit uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  review internal.factory_workflow_exact_reviews;
  owner public.sessions;
  pinned public.session_factory_admission_inputs;
  definition jsonb;
  prompt public.factory_agent_prompt_revisions;
  binding public.factory_secret_bindings;
  checkpoint record;
  repair internal.factory_workflow_review_repairs;
  prior_review jsonb;
  encrypted_credential text;
begin
  if not public.is_factory_workflow_exact_review_active(p_root_session_id, p_workspace_id, p_factory_id,
    p_expected_generation, p_ownership_token, p_review_id, p_review_run_id, p_permit) then return null; end if;
  select bound.* into strict review from internal.factory_workflow_exact_reviews bound
  where (bound.root_session_id, bound.review_id) = (p_root_session_id, p_review_id);
  select * into strict owner from public.sessions session where (session.id, session.workspace_id, session.factory_id) =
    (review.parent_session_id, p_workspace_id, p_factory_id);
  select * into strict pinned from public.session_factory_admission_inputs admission
  where (admission.session_id, admission.workspace_id, admission.factory_id, admission.definition_revision_id) =
    (owner.id, p_workspace_id, p_factory_id, owner.factory_definition_revision_id);
  definition := internal.pinned_session_execution_definition(owner);
  if not internal.is_factory_workflow_foreman_profile(definition)
    or definition->>'repositoryId' is distinct from review.repository_id::text
    then return null; end if;
  select revision.* into prompt from public.factory_agent_prompt_revisions revision
  where (revision.id, revision.workspace_id, revision.factory_id) =
    (review.reviewer_prompt_revision_id, p_workspace_id, p_factory_id)
    and revision.prompt_sha256 = encode(sha256(convert_to(revision.prompt_md, 'UTF8')), 'hex')
    and octet_length(revision.prompt_md) <= 24576;
  if not found then return null; end if;
  binding := internal.lock_definition_credential_binding(p_workspace_id, p_factory_id, definition,
    pinned.execution_grant_id, pinned.credential_owner_service_principal_id);
  select secret.encrypted_value into strict encrypted_credential from public.workspace_secrets secret
  where (secret.workspace_id, secret.id) = (p_workspace_id, binding.workspace_secret_id);
  -- The immutable join pins the comparison base for the entire repair chain.
  -- The current checkpoint still pins its own immediate producing input.
  select accepted.input_sha, accepted.job_id, manifest.base_sha as comparison_base_sha into strict checkpoint
  from public.session_git_checkpoints accepted
  join internal.factory_workflow_joins manifest on
    (manifest.root_session_id, manifest.join_id, manifest.workspace_id, manifest.factory_id,
      manifest.parent_session_id, manifest.repository_id, manifest.workflow_digest) =
    (review.root_session_id, review.join_id, review.workspace_id, review.factory_id,
      review.parent_session_id, review.repository_id, review.workflow_digest)
  where (accepted.run_id, accepted.workspace_id, accepted.session_id, accepted.repository_id) =
    (review.checkpoint_run_id, p_workspace_id, review.parent_session_id, review.repository_id);

  select marker.* into repair from internal.factory_workflow_review_repairs marker
  where (marker.root_session_id, marker.next_review_occurrence_id) =
    (p_root_session_id, review.review_occurrence_id);
  if found then
    select jsonb_build_object('checkpointRunId', previous.checkpoint_run_id, 'commitSha', previous.commit_sha,
      'treeSha', previous.tree_sha, 'findings', report.report->'findings')
    into prior_review
    from internal.factory_workflow_exact_reviews previous
    join internal.factory_workflow_exact_review_reports report on
      (report.root_session_id, report.review_id, report.receipt_id) =
      (previous.root_session_id, previous.review_id, repair.review_receipt_id)
    join public.session_job_git_inputs input on
      (input.job_id, input.workspace_id, input.session_id, input.repository_id, input.source_checkpoint_run_id,
        input.input_sha, input.pinned_run_id) =
      (repair.job_id, p_workspace_id, review.parent_session_id, review.repository_id, previous.checkpoint_run_id,
        previous.commit_sha, review.checkpoint_run_id)
    where (previous.root_session_id, previous.review_id, previous.join_id, previous.parent_session_id,
      previous.repository_id, previous.commit_sha) =
      (p_root_session_id, repair.review_id, review.join_id, review.parent_session_id,
        review.repository_id, checkpoint.input_sha)
      and repair.job_id = checkpoint.job_id and report.report->>'verdict' = 'findings';
    if not found then return null; end if;
  end if;

  return jsonb_build_object('model', definition#>>'{agent,model}', 'promptMd', prompt.prompt_md,
    'promptSha256', prompt.prompt_sha256, 'encryptedCredential', encrypted_credential,
    'inputSha', checkpoint.input_sha, 'comparisonBaseSha', checkpoint.comparison_base_sha, 'priorReview', prior_review);
end;
$function$;

CREATE OR REPLACE FUNCTION public.publish_factory_workflow_authoring_draft(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_workflow_id uuid, p_request_id uuid, p_expected_draft_id uuid, p_expected_base_activation_id uuid, p_expected_base_revision_id uuid, p_expected_base_digest text, p_verified_draft_digest text, p_expected_activation_id uuid DEFAULT NULL::uuid, p_request_fingerprint text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid;
  draft internal.factory_workflow_authoring_drafts;
  prior internal.factory_workflow_authoring_activations;
  published internal.factory_workflow_authoring_activations;
  base record;
  graph record;
  plan jsonb;
begin
  actor:=internal.lock_factory_workflow_authoring_head(p_workspace_id,p_factory_id,p_actor_user_id,p_workflow_id);
  if p_request_id is null or p_expected_draft_id is null then
    raise exception 'Select the exact workflow draft to publish.' using errcode='22023'; end if;
  select * into published from internal.factory_workflow_authoring_activations
  where workflow_id=p_workflow_id and request_id=p_request_id;
  if found then
    if (published.published_by_member_id,published.draft_id,published.previous_activation_id,published.base_activation_id,
      published.base_definition_revision_id,published.base_definition_digest,published.workflow_digest,published.request_fingerprint) is distinct from
      (actor,p_expected_draft_id,p_expected_activation_id,p_expected_base_activation_id,p_expected_base_revision_id,
        p_expected_base_digest,p_verified_draft_digest,p_request_fingerprint)
      then raise exception 'Workflow publish request already identifies a different change.' using errcode='PT409'; end if;
    return jsonb_build_object('activationId',published.id,'draftId',published.draft_id,'graphRevisionId',published.graph_revision_id,
      'digest',published.workflow_digest,'created',false);
  end if;

  select * into base from internal.factory_workflow_authoring_base(p_workspace_id,p_factory_id);
  if not found or (base.id,base.revision_id,base.digest) is distinct from
    (p_expected_base_activation_id,p_expected_base_revision_id,p_expected_base_digest)
    then raise exception 'The active base definition changed.' using errcode='PT409'; end if;
  select * into draft from internal.factory_workflow_authoring_drafts
  where workflow_id=p_workflow_id order by revision_number desc limit 1;
  select * into prior from internal.factory_workflow_authoring_activations
  where workflow_id=p_workflow_id order by activation_number desc limit 1;
  if (draft.id,prior.id) is distinct from (p_expected_draft_id,p_expected_activation_id) or prior.draft_id=draft.id
    then raise exception 'The workflow draft or published activation changed.' using errcode='PT409'; end if;
  if (draft.base_activation_id,draft.base_definition_revision_id,draft.base_definition_digest) is distinct from
    (base.id,base.revision_id,base.digest)
    then raise exception 'The workflow draft requires a rebase before publication.' using errcode='PT409'; end if;
  if draft.workflow_digest is distinct from p_verified_draft_digest
    then raise exception 'The recompiled workflow does not match the saved draft.' using errcode='PT409'; end if;

  plan:=internal.validate_factory_workflow_authoring_payload(draft.workflow_json,draft.workflow_digest);
  perform internal.assert_factory_workflow_authoring_references(p_workspace_id,p_factory_id,base.definition,plan);
  if exists (select 1 from jsonb_array_elements(plan->'nodes') node
    where coalesce(node->>'kind','') not in ('deterministic','human-gate','route','agent','branch','join','review')
      or (node->>'kind'='deterministic' and coalesce(node->>'operation','') not in ('validation','policy','checkpoint'))) then
    raise exception 'The graph requires workflow capabilities that are unavailable.' using errcode='PT422';
  end if;
  if exists (select 1 from jsonb_array_elements(plan->'nodes') node
    where node->>'kind'='route'
      and jsonb_typeof(plan#>array['routePolicy','nodes',node->>'id','foremanProfile']) is distinct from 'object') then
    raise exception 'Published workflow routes require a Foreman profile.' using errcode='PT422';
  end if;
  if not internal.is_enrollable_factory_workflow_delegation(p_workspace_id,p_factory_id,plan) then
    raise exception 'The graph requires bounded delegation and exact scoped child profiles.' using errcode='PT422';
  end if;
  if not internal.is_enrollable_factory_workflow_foreman(p_workspace_id,p_factory_id,plan) then
    raise exception 'The graph requires a scoped foreman profile and bounded delegation.' using errcode='PT422';
  end if;
  if not internal.is_enrollable_factory_workflow_review(p_workspace_id,p_factory_id,plan) then
    raise exception 'The review requires its scoped prompt, declared rules, and exact joined input.' using errcode='PT422';
  end if;
  if not internal.can_run_factory_workflow_reviews(p_workspace_id,p_factory_id,base.definition,plan) then
    raise exception 'The commit review runs on the agent of the definition it reviews. Choose a supported Codex model or an OpenCode openrouter/<author>/<model> model, or remove the review.'
      using errcode='PT422';
  end if;
  if exists (select 1 from jsonb_array_elements(plan->'nodes') node where node->>'kind' in ('branch','join')) then
    if not internal.is_bounded_factory_workflow_branch_graph(plan) then
      raise exception 'The graph requires workflow capabilities that are unavailable.' using errcode='PT422'; end if;
  elsif exists (select 1 from jsonb_array_elements(plan->'nodes') node where node->>'kind'='route') then
    if not internal.is_bounded_factory_workflow_route_graph(plan) then
      raise exception 'The graph requires workflow capabilities that are unavailable.' using errcode='PT422'; end if;
  elsif not internal.is_bounded_factory_workflow_next_path(plan) then
    raise exception 'The graph requires workflow capabilities that are unavailable.' using errcode='PT422';
  end if;
  perform internal.assert_factory_workflow_authoring_source_policies(p_workspace_id,p_factory_id,base.definition,plan);
  select * into strict graph from public.register_factory_workflow_graph_revision(p_workspace_id,p_factory_id,
    base.revision_id,base.digest,draft.workflow_json,draft.workflow_digest);
  insert into internal.factory_workflow_authoring_activations(workspace_id,factory_id,workflow_id,activation_number,
    previous_activation_id,draft_id,base_activation_id,base_activation_number,base_definition_revision_id,base_definition_digest,
    graph_revision_id,workflow_digest,request_id,published_by_member_id,request_fingerprint)
  values(p_workspace_id,p_factory_id,p_workflow_id,coalesce(prior.activation_number,0)+1,prior.id,draft.id,base.id,
    base.activation_number,base.revision_id,base.digest,graph.graph_revision_id,draft.workflow_digest,p_request_id,actor,p_request_fingerprint)
  returning * into published;
  return jsonb_build_object('activationId',published.id,'draftId',published.draft_id,'graphRevisionId',published.graph_revision_id,
    'digest',published.workflow_digest,'created',true);
end;
$function$;
