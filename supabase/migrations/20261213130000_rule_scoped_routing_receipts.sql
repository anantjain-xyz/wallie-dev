-- One benchmark receipt per routing rule.
--
-- A routing draft used to keep a single receipt (primary key workspace,
-- factory, draft), from its last "Draft routing change". A per-stage
-- (version 2) policy drafted from a comparison once for `plan` and once for
-- `build`, or a version 1 policy with several classes, therefore lost the
-- earlier rule's receipt. A draft now retains one receipt per rule whose
-- evidence a person reviewed.
--
-- Schema
--  * public.factory_routing_draft_evidence.rule_id is the rule a receipt
--    belongs to, generated from evidence->>'ruleId'. The primary key becomes
--    (workspace_id, factory_id, draft_id, rule_id).
--  * Existing rows: each existing receipt becomes the receipt of the rule its
--    evidence->>'ruleId' names. Qualification has always written that rule id,
--    so every stored receipt names one. A row whose evidence names no rule, or
--    names it in a form that is not a uuid, cannot be assigned to a rule: the
--    migration stops with an error and changes nothing, rather than guess or
--    drop an immutable receipt.
--  * carried_from_draft_id is null on the receipt a routing request wrote. On
--    a receipt copied to a later draft it names the draft whose request wrote
--    it; request_id, request_digest and created_by stay those of that request.
--    request_id stays unique among written receipts (same index name).
--  * Foreign keys that named a draft's single receipt now name the draft
--    (factory_definition_drafts.routing_evidence_source_draft_id and
--    factory_routing_activations.benchmark_evidence_draft_id), or the exact
--    receipt (factory_routing_canary_alerts adds rule_id). Names are unchanged.
--
-- The receipts of a draft are the receipts stored under it, or, when it has
-- none, every receipt stored under the draft its routing_evidence_source_draft_id
-- names. Every reader below uses that rule, so existing data reads as before.
--
-- Carrying receipts forward (internal.factory_routing_draft_retained_receipts).
-- When a draft is saved, each receipt of the preceding draft (or of the
-- published base's source draft) is retained only when, in both bodies, the
-- repository and pipeline are equal and the receipt's rule has the same id,
-- task class id, class slug, configuration and constraints, and its
-- configuration's experiment and its constraints equal the receipt's. The
-- class display name and the rule's onUnavailable response may change, as
-- before: the receipt attests the primary configuration, and activation
-- checks every fallback target on its own.
--  * A save that retains every receipt links to them, as before
--    (routing_evidence_source_draft_id).
--  * A save that retains only some copies each retained receipt to the new
--    draft. A "Draft routing change" writes its own rule's receipt and copies
--    each retained receipt of another rule; it still records the link as
--    before, and its own receipts take precedence over it. The drafted rule's
--    earlier receipt is never copied.
--  * A changed rule's receipt is dropped; the other rules keep theirs.
--
-- Readers
--  * public.activate_reviewed_factory_routing and
--    public.rollback_factory_routing_activation requalify every retained
--    receipt, not only one. benchmark_evidence_draft_id still names the
--    draft that holds the receipts.
--  * internal.build_factory_routing_canary_report and
--    internal.record_factory_routing_canary_alerts use the receipt of the
--    canary class's rule.
--  * internal.get_run_routing_decision tolerates a source draft with several
--    receipts; it already selected the receipt of the decision's rule.
--  * public.activate_factory_routing_canary and
--    internal.get_factory_routing_qualification_status already accept any
--    receipt of the draft and are unchanged.
--
-- With one receipt, every path keeps its results and errors. Signatures,
-- owners, grants, security and volatility of the replaced functions are
-- unchanged.

do $$
begin
  if exists (
    select 1 from public.factory_routing_draft_evidence receipt
    where coalesce(receipt.evidence->>'ruleId', '') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  ) then
    raise exception 'A routing draft receipt names no rule; it cannot be assigned to one.' using errcode = '23514';
  end if;
end;
$$;

alter table public.factory_definition_drafts drop constraint factory_definition_drafts_routing_evidence_source_fk;
alter table public.factory_routing_activations
  drop constraint factory_routing_activations_workspace_id_factory_id_benchm_fkey;
alter table public.factory_routing_canary_alerts
  drop constraint factory_routing_canary_alerts_workspace_id_factory_id_evid_fkey;

alter table public.factory_routing_draft_evidence
  add column rule_id uuid generated always as ((evidence->>'ruleId')::uuid) stored not null,
  add column carried_from_draft_id uuid,
  drop constraint factory_routing_draft_evidence_pkey,
  drop constraint factory_routing_draft_evidenc_workspace_id_factory_id_reque_key;
alter table public.factory_routing_draft_evidence
  add constraint factory_routing_draft_evidence_pkey primary key (workspace_id, factory_id, draft_id, rule_id),
  add constraint factory_routing_draft_evidence_carried_from_fkey
    foreign key (workspace_id, factory_id, carried_from_draft_id, rule_id)
    references public.factory_routing_draft_evidence(workspace_id, factory_id, draft_id, rule_id),
  add constraint factory_routing_draft_evidence_carried_from_check
    check (carried_from_draft_id is distinct from draft_id);
create unique index factory_routing_draft_evidenc_workspace_id_factory_id_reque_key
  on public.factory_routing_draft_evidence(workspace_id, factory_id, request_id)
  where carried_from_draft_id is null;
comment on column public.factory_routing_draft_evidence.rule_id is
  'The routing rule this receipt is evidence for (evidence->>''ruleId''). A draft keeps one receipt per rule.';
comment on column public.factory_routing_draft_evidence.carried_from_draft_id is
  'Null on the receipt a routing request wrote. On a receipt copied to a later draft whose rule is unchanged, the draft whose request wrote it.';

alter table public.factory_definition_drafts
  add constraint factory_definition_drafts_routing_evidence_source_fk
  foreign key (workspace_id, factory_id, routing_evidence_source_draft_id)
  references public.factory_definition_drafts(workspace_id, factory_id, id)
  deferrable initially deferred;
comment on column public.factory_definition_drafts.routing_evidence_source_draft_id is
  'Earlier draft whose benchmark receipts this draft retains in full. Receipts stored under this draft itself take precedence.';
alter table public.factory_routing_activations
  add constraint factory_routing_activations_workspace_id_factory_id_benchm_fkey
  foreign key (workspace_id, factory_id, benchmark_evidence_draft_id)
  references public.factory_definition_drafts(workspace_id, factory_id, id)
  deferrable initially deferred;
alter table public.factory_routing_canary_alerts
  add constraint factory_routing_canary_alerts_workspace_id_factory_id_evid_fkey
  foreign key (workspace_id, factory_id, evidence_draft_id, rule_id)
  references public.factory_routing_draft_evidence(workspace_id, factory_id, draft_id, rule_id)
  deferrable initially deferred;

-- The draft whose stored receipts are p_draft_id's receipts: the draft itself
-- when it stores any, else the draft it links to.
create function internal.factory_routing_draft_receipt_holder(p_workspace_id uuid, p_factory_id uuid, p_draft_id uuid)
returns uuid
language sql
stable
set search_path = ''
as $$
  select case when exists (
    select 1 from public.factory_routing_draft_evidence receipt
    where (receipt.workspace_id, receipt.factory_id, receipt.draft_id) = (p_workspace_id, p_factory_id, p_draft_id)
  ) then p_draft_id else (
    select draft.routing_evidence_source_draft_id from public.factory_definition_drafts draft
    where (draft.workspace_id, draft.factory_id, draft.id) = (p_workspace_id, p_factory_id, p_draft_id)
  ) end
$$;
revoke all on function internal.factory_routing_draft_receipt_holder(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- The ids of the rules of one task class in a stored revision.
create function internal.factory_routing_class_rule_ids(
  p_workspace_id uuid, p_factory_id uuid, p_revision_id uuid, p_task_class_id uuid
) returns uuid[]
language sql
stable
set search_path = ''
as $$
  select coalesce(array_agg((rule.value->>'id')::uuid), '{}'::uuid[])
  from public.factory_definition_revisions revision
  cross join jsonb_array_elements(case when jsonb_typeof(revision.definition_json::jsonb#>'{modelRouting,rules}') = 'array'
    then revision.definition_json::jsonb#>'{modelRouting,rules}' else '[]'::jsonb end) rule(value)
  where (revision.workspace_id, revision.factory_id, revision.id) = (p_workspace_id, p_factory_id, p_revision_id)
    and rule.value->>'taskClassId' = p_task_class_id::text
$$;
revoke all on function internal.factory_routing_class_rule_ids(uuid, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- Each receipt of the draft preceding p_draft (the latest other draft on the
-- same base, else the published base's source draft) and whether p_draft
-- retains it. holder_draft_id is the draft storing the receipt rows.
create function internal.factory_routing_draft_retained_receipts(p_draft public.factory_definition_drafts)
returns table(holder_draft_id uuid, rule_id uuid, retained boolean)
language plpgsql
stable
set search_path = ''
as $$
declare
  previous_draft_id uuid;
  previous_draft public.factory_definition_drafts;
  previous_definition jsonb;
  definition jsonb := p_draft.definition_json::jsonb;
  holder uuid;
begin
  if jsonb_typeof(definition#>'{modelRouting,rules}') is distinct from 'array'
    or jsonb_typeof(definition#>'{modelRouting,taskClasses}') is distinct from 'array' then
    return;
  end if;
  select previous.id into previous_draft_id from public.factory_definition_drafts previous
  where (previous.workspace_id, previous.factory_id) = (p_draft.workspace_id, p_draft.factory_id)
    and previous.base_activation_number is not distinct from nullif(coalesce(p_draft.base_activation_number, 0), 0)
    and previous.id <> p_draft.id
  order by previous.created_at desc, previous.id desc limit 1;
  if previous_draft_id is null and p_draft.base_activation_number is not null then
    select revision.source_draft_id, revision.definition_json::jsonb into previous_draft_id, previous_definition
    from public.factory_definition_activations activation
    join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id) =
         (activation.workspace_id, activation.factory_id, activation.revision_id)
    where (activation.workspace_id, activation.factory_id, activation.activation_number) =
      (p_draft.workspace_id, p_draft.factory_id, p_draft.base_activation_number);
  end if;
  select * into previous_draft from public.factory_definition_drafts previous
  where (previous.workspace_id, previous.factory_id, previous.id) = (p_draft.workspace_id, p_draft.factory_id, previous_draft_id);
  if not found then return; end if;
  holder := internal.factory_routing_draft_receipt_holder(previous_draft.workspace_id, previous_draft.factory_id,
    previous_draft.id);
  if holder is null then return; end if;
  previous_definition := coalesce(previous_definition, previous_draft.definition_json::jsonb);

  return query
  select receipt.draft_id, receipt.rule_id,
    coalesce((previous_definition->'repositoryId', previous_definition->'pipelineId') is not distinct from
      (definition->'repositoryId', definition->'pipelineId')
      and jsonb_array_length(matches.found) = 2 and matches.found->0 = matches.found->1, false)
  from public.factory_routing_draft_evidence receipt
  cross join lateral (
    -- Evidence qualifies the primary configuration and constraints. A display
    -- name or the response to an unavailable primary can change independently.
    select coalesce(jsonb_agg(exact.match), '[]'::jsonb) as found
    from (values (previous_definition), (definition)) policy(body)
    cross join lateral (
      select (jsonb_agg(jsonb_build_object('rule', rule.value - 'onUnavailable', 'classSlug', task_class.value->>'slug')))->0 as match
      from jsonb_array_elements(case when jsonb_typeof(policy.body#>'{modelRouting,rules}') = 'array'
        then policy.body#>'{modelRouting,rules}' else '[]'::jsonb end) rule(value)
      join jsonb_array_elements(case when jsonb_typeof(policy.body#>'{modelRouting,taskClasses}') = 'array'
        then policy.body#>'{modelRouting,taskClasses}' else '[]'::jsonb end) task_class(value)
        on task_class.value->>'id' = rule.value->>'taskClassId'
      where rule.value->>'id' = receipt.rule_id::text
        and rule.value#>>'{configuration,experimentId}' = receipt.experiment_id::text
        and rule.value->'constraints' = receipt.evidence->'constraints'
        and task_class.value->>'slug' is not null
      having count(*) = 1
    ) exact
  ) matches
  where (receipt.workspace_id, receipt.factory_id, receipt.draft_id) =
    (previous_draft.workspace_id, previous_draft.factory_id, holder);
end;
$$;
revoke all on function internal.factory_routing_draft_retained_receipts(public.factory_definition_drafts)
  from public, anon, authenticated, service_role;

-- A "Draft routing change" names the rule whose receipt it writes for the
-- duration of its draft save, so the save does not also carry that rule's
-- earlier receipt.
create function internal.factory_routing_draft_requalified_rule_id()
returns uuid
language sql
stable
set search_path = ''
as $$
  select nullif(current_setting('wallie.routing_draft_rule_id', true), '')::uuid
$$;
revoke all on function internal.factory_routing_draft_requalified_rule_id()
  from public, anon, authenticated, service_role;

-- Copies retained receipts of other rules to a new draft that does not link
-- to its predecessor's receipts, or that writes its own receipt (a routing
-- request), whose own receipts then take precedence over the link.
create function internal.carry_factory_routing_draft_evidence()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.routing_evidence_source_draft_id is not null
    and internal.factory_routing_draft_requalified_rule_id() is null then
    return null;
  end if;
  insert into public.factory_routing_draft_evidence(workspace_id, factory_id, draft_id, request_id, request_digest,
    created_by, experiment_id, candidate_key, evidence, carried_from_draft_id)
  select receipt.workspace_id, receipt.factory_id, new.id, receipt.request_id, receipt.request_digest,
    receipt.created_by, receipt.experiment_id, receipt.candidate_key, receipt.evidence,
    coalesce(receipt.carried_from_draft_id, receipt.draft_id)
  from internal.factory_routing_draft_retained_receipts(new) kept
  join public.factory_routing_draft_evidence receipt
    on (receipt.workspace_id, receipt.factory_id, receipt.draft_id, receipt.rule_id) =
       (new.workspace_id, new.factory_id, kept.holder_draft_id, kept.rule_id)
  where kept.retained
    and kept.rule_id is distinct from internal.factory_routing_draft_requalified_rule_id();
  return null;
end;
$$;
revoke all on function internal.carry_factory_routing_draft_evidence() from public, anon, authenticated, service_role;
create trigger carry_factory_routing_draft_evidence after insert on public.factory_definition_drafts
  for each row execute function internal.carry_factory_routing_draft_evidence();

-- Draft writer ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_factory_routing_draft(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_expected_activation_number bigint, p_definition_json text, p_canonical_digest text, p_settings_metadata jsonb, p_experiment_id uuid, p_candidate_key text, p_suite_revision_id uuid, p_scorer_revision_id uuid, p_rule_id uuid, p_request_id uuid, p_request_digest text, p_expected_draft_id uuid DEFAULT NULL::uuid)
 RETURNS public.factory_definition_drafts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  prior public.factory_routing_draft_evidence;
  draft public.factory_definition_drafts;
  receipt jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text, 0));
  perform internal.lock_factory_definition_head(
    p_workspace_id, p_factory_id, p_actor_user_id, p_expected_activation_number
  );
  select * into prior from public.factory_routing_draft_evidence stored
    where (stored.workspace_id, stored.factory_id, stored.request_id) = (p_workspace_id, p_factory_id, p_request_id)
      and stored.carried_from_draft_id is null;
  if found then
    if (prior.created_by, prior.request_digest) is distinct from (p_actor_user_id, p_request_digest) then
      raise exception 'This routing request ID was already used.' using errcode = 'PT409';
    end if;
    select * into strict draft from public.factory_definition_drafts stored
      where (stored.workspace_id, stored.factory_id, stored.id) = (prior.workspace_id, prior.factory_id, prior.draft_id);
    return draft;
  end if;

  -- The guarded save still performs its normal draft CAS, stage and component validation.
  -- A failed qualification rolls back the draft insert in this same transaction.
  -- The new draft carries the earlier receipts of other unchanged rules; this
  -- rule gets the receipt written below.
  perform set_config('wallie.routing_draft_rule_id', coalesce(p_rule_id::text, ''), true);
  draft := public.save_settings_factory_definition_draft(
    p_workspace_id, p_factory_id, p_actor_user_id, p_expected_activation_number,
    p_definition_json, p_canonical_digest, p_settings_metadata, p_expected_draft_id
  );
  perform set_config('wallie.routing_draft_rule_id', '', true);
  begin
    perform 1 from public.github_repositories repository
    join public.github_installations installation on (installation.workspace_id, installation.id) =
      (repository.workspace_id, repository.github_installation_id)
    where (repository.workspace_id, repository.factory_id, repository.id) =
      (p_workspace_id, p_factory_id, (draft.definition_json::jsonb->>'repositoryId')::uuid)
      and not repository.is_archived and not installation.suspended
    for share of repository, installation nowait;
    if not found then
      raise exception 'The factory writer repository or installation is unavailable.' using errcode = 'PT409';
    end if;
  exception when lock_not_available then
    raise exception 'The factory writer repository or installation is being updated.' using errcode = 'PT409';
  end;
  receipt := internal.qualify_factory_routing_draft(
    p_workspace_id, p_factory_id, p_actor_user_id, p_experiment_id, p_candidate_key,
    p_suite_revision_id, p_scorer_revision_id, draft.definition_json::jsonb, p_rule_id
  );
  insert into public.factory_routing_draft_evidence(
    workspace_id, factory_id, draft_id, request_id, request_digest, created_by, experiment_id, candidate_key, evidence
  ) values (
    p_workspace_id, p_factory_id, draft.id, p_request_id, p_request_digest, p_actor_user_id,
    p_experiment_id, p_candidate_key, receipt
  );
  return draft;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.inherit_factory_routing_draft_evidence()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  new.routing_evidence_source_draft_id := null;
  -- A draft that retains every receipt of its predecessor links to them.
  -- Otherwise, and when a routing request writes its own rule's receipt, the
  -- retained receipts of other rules are copied
  -- (internal.carry_factory_routing_draft_evidence).
  select min(kept.holder_draft_id::text)::uuid into new.routing_evidence_source_draft_id
  from internal.factory_routing_draft_retained_receipts(new) kept
  having bool_and(kept.retained);
  return new;
end;
$function$;

-- Activation --------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.activate_reviewed_factory_routing(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_expected_activation_number bigint, p_draft_id uuid, p_enabled_sandbox_providers text[], p_required_probes text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  head public.factory_definition_activations;
  draft public.factory_definition_drafts;
  evidence public.factory_routing_draft_evidence;
  activation public.factory_definition_activations;
  prospective public.session_factory_admission_inputs;
  execution_grant public.factory_execution_grants;
  reviewer uuid;
  definition jsonb;
  policy jsonb;
  target record;
  checked record;
  reviewed_targets jsonb := '[]'::jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text, 0));
  head := internal.lock_factory_definition_head(p_workspace_id, p_factory_id, p_actor_user_id, p_expected_activation_number);
  if p_draft_id is null or internal.latest_factory_draft_id(p_workspace_id, p_factory_id, p_expected_activation_number)
    is distinct from p_draft_id then
    raise exception 'The factory draft changed. Reload before activating reviewed routing.' using errcode = 'PT409';
  end if;
  select * into strict draft from public.factory_definition_drafts saved
  where (saved.workspace_id, saved.factory_id, saved.id) = (p_workspace_id, p_factory_id, p_draft_id);
  select * into evidence from public.factory_routing_draft_evidence receipt
  where (receipt.workspace_id, receipt.factory_id) = (p_workspace_id, p_factory_id)
    and receipt.draft_id in (draft.id, draft.routing_evidence_source_draft_id)
  order by (receipt.draft_id = draft.id) desc limit 1;
  if not found then raise exception 'Review a routing draft with qualified benchmark evidence first.' using errcode = 'PT422'; end if;
  definition := draft.definition_json::jsonb;
  policy := definition->'modelRouting';
  if (policy->'version' is distinct from '1'::jsonb and policy->'version' is distinct from '2'::jsonb)
    or jsonb_typeof(policy->'taskClasses') is distinct from 'array'
    or jsonb_typeof(policy->'rules') is distinct from 'array' then
    raise exception 'The reviewed draft does not contain a valid routing policy.' using errcode = 'PT422';
  end if;
  -- Version 2 decides per stage and never falls back for an unmatched stage.
  if policy->'version' = '2'::jsonb and policy#>>'{onUnmatched,kind}' is distinct from 'escalate' then
    raise exception 'A version 2 routing policy must escalate unmatched stages.' using errcode = 'PT422';
  end if;
  -- Requalify every receipt the draft retains, one per rule.
  for evidence in select receipt.* from public.factory_routing_draft_evidence receipt
    where (receipt.workspace_id, receipt.factory_id, receipt.draft_id) = (p_workspace_id, p_factory_id, evidence.draft_id)
    order by receipt.rule_id
  loop
  perform internal.qualify_factory_routing_draft(p_workspace_id, p_factory_id, p_actor_user_id,
    evidence.experiment_id, evidence.candidate_key, (evidence.evidence#>>'{suite,revisionId}')::uuid,
    (evidence.evidence->>'scorerRevisionId')::uuid, definition, (evidence.evidence->>'ruleId')::uuid);
  end loop;

  -- The canonical publisher owns materialization, current authorization,
  -- smoke proof, expected-head comparison, and activation history.
  activation := public.publish_factory_definition_draft(p_workspace_id, p_factory_id, p_actor_user_id,
    p_expected_activation_number, p_draft_id, p_enabled_sandbox_providers, p_required_probes);
  select member.id into strict reviewer from public.workspace_members member
  where (member.workspace_id, member.user_id) = (p_workspace_id, p_actor_user_id)
    and member.kind = 'human' and member.is_active and member.role in ('owner', 'admin') for share;
  prospective.workspace_id := p_workspace_id;
  prospective.factory_id := p_factory_id;
  prospective.github_repository_id := (definition->>'repositoryId')::uuid;
  prospective.execution_policy_revision_id := (definition->>'executionPolicyRevisionId')::uuid;
  if definition ? 'executionGrant' then
    execution_grant := internal.resolve_definition_execution_grant(p_workspace_id, p_factory_id, definition,
      prospective.github_repository_id, prospective.execution_policy_revision_id);
    prospective.execution_grant_id := execution_grant.id;
    prospective.execution_grant_version := execution_grant.version;
    prospective.credential_owner_service_principal_id := execution_grant.service_principal_id;
  else
    prospective.credential_owner_member_id := reviewer;
  end if;
  for target in
    select rule.value->>'id' as rule_id, 'primary' as source, rule.value->'configuration' as configuration,
      rule.value->'constraints' as constraints, rule.value->>'taskClassId' as task_class_id
    from jsonb_array_elements(policy->'rules') rule(value)
    union all
    select rule.value->>'id', 'rule_fallback', rule.value#>'{onUnavailable,configuration}', rule.value->'constraints',
      rule.value->>'taskClassId'
    from jsonb_array_elements(policy->'rules') rule(value) where rule.value#>>'{onUnavailable,kind}' = 'fallback'
    union all
    select null, 'unmatched_fallback', policy#>'{onUnmatched,configuration}', policy#>'{onUnmatched,constraints}', null
    where policy#>>'{onUnmatched,kind}' = 'fallback'
  loop
    -- Version 2 checks a target against the evidence of its class's stage.
    if policy->'version' = '2'::jsonb
      and internal.factory_routing_evidence_stage_slug(policy, target.task_class_id) is null then
      raise exception 'A reviewed routing target is unavailable (%)', 'invalid_policy' using errcode = 'PT422';
    end if;
    select * into checked from internal.check_factory_model_routing_target(prospective, null::public.sessions,
      target.configuration, target.constraints, internal.factory_routing_evidence_stage_slug(policy, target.task_class_id));
    if checked.reason is not null or checked.benchmark_candidate_key is null then
      raise exception 'A reviewed routing target is unavailable (%)', coalesce(checked.reason, 'configuration_unavailable')
        using errcode = 'PT422';
    end if;
    perform internal.assert_current_reviewed_routing_evidence(p_workspace_id, p_factory_id, target.configuration);
    perform internal.make_factory_routing_execution(prospective, definition, target.configuration, checked.benchmark_candidate_key);
    reviewed_targets := reviewed_targets || jsonb_build_array(jsonb_build_object(
      'ruleId', target.rule_id, 'target', target.source, 'configuration', target.configuration));
  end loop;

  insert into public.factory_routing_activations(workspace_id, factory_id, activation_number, revision_id,
    previous_activation_number, previous_revision_id, draft_id, draft_digest, benchmark_evidence_draft_id,
    reviewed_by_member_id, reviewed_targets)
  values (p_workspace_id, p_factory_id, activation.activation_number, activation.revision_id,
    head.activation_number, head.revision_id, draft.id, draft.canonical_digest, evidence.draft_id, reviewer, reviewed_targets);
  return jsonb_build_object('activationId', activation.id, 'activationNumber', activation.activation_number,
    'revisionId', activation.revision_id, 'previousActivationNumber', head.activation_number,
    'previousRevisionId', head.revision_id, 'draftId', draft.id, 'draftDigest', draft.canonical_digest,
    'createdAt', activation.created_at);
end;
$function$;

-- Rollback ----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rollback_factory_routing_activation(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_expected_activation_number bigint, p_target_activation_number bigint, p_revision_id uuid, p_enabled_sandbox_providers text[], p_required_probes text[])
 RETURNS public.factory_definition_activations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  head public.factory_definition_activations;
  baseline public.factory_definition_activations;
  designation public.factory_routing_canaries;
  prior_review public.factory_routing_activations;
  evidence public.factory_routing_draft_evidence;
  restored public.factory_definition_activations;
  prospective public.session_factory_admission_inputs;
  execution_grant public.factory_execution_grants;
  reviewer uuid;
  workflow jsonb;
  workflow_digest text;
  head_workflow jsonb;
  head_digest text;
  target record;
  checked record;
  restored_targets jsonb := '[]'::jsonb;
  restoring_reviewed boolean;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_target_activation_number is null or p_target_activation_number <= 0 or p_revision_id is null then
    raise exception 'Select an exact prior factory activation.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text,0));
  head := internal.lock_factory_definition_head(p_workspace_id,p_factory_id,p_actor_user_id,p_expected_activation_number);
  if p_target_activation_number >= p_expected_activation_number then
    raise exception 'Select a factory activation earlier than the current head.' using errcode = 'PT409';
  end if;
  select * into baseline from public.factory_definition_activations activation
  where (activation.workspace_id,activation.factory_id,activation.activation_number,activation.revision_id) =
    (p_workspace_id,p_factory_id,p_target_activation_number,p_revision_id);
  if not found then raise exception 'The exact prior factory activation is unavailable.' using errcode = 'P0002'; end if;
  select * into designation from public.factory_routing_canaries canary
  where (canary.workspace_id,canary.factory_id,canary.activation_number) =
    (p_workspace_id,p_factory_id,baseline.activation_number);
  if found then
    raise exception 'The selected activation contains a canary. Select its earlier baseline activation %.',
      designation.baseline_activation_number using errcode = 'PT422';
  end if;

  select * into prior_review from public.factory_routing_activations reviewed
  where (reviewed.workspace_id,reviewed.factory_id,reviewed.activation_number,reviewed.revision_id) =
    (p_workspace_id,p_factory_id,baseline.activation_number,baseline.revision_id);
  restoring_reviewed := found;
  select revision.definition_json::jsonb,revision.canonical_digest into strict workflow,workflow_digest
  from public.factory_definition_revisions revision
  where (revision.workspace_id,revision.factory_id,revision.id) = (p_workspace_id,p_factory_id,baseline.revision_id);
  if restoring_reviewed or exists (
    select 1 from public.factory_routing_activations reviewed
    where (reviewed.workspace_id,reviewed.factory_id,reviewed.activation_number) =
      (p_workspace_id,p_factory_id,head.activation_number)
  ) then
    select revision.definition_json::jsonb,revision.canonical_digest into strict head_workflow,head_digest
    from public.factory_definition_revisions revision
    where (revision.workspace_id,revision.factory_id,revision.id) = (p_workspace_id,p_factory_id,head.revision_id);
    if workflow - 'modelRouting' is distinct from head_workflow - 'modelRouting' then
      if not exists (
        select 1 from internal.factory_improvement_adoptions adoption
        where (adoption.workspace_id,adoption.factory_id,adoption.activation_number,adoption.adopted_revision_id,adoption.adopted_digest) =
          (p_workspace_id,p_factory_id,head.activation_number,head.revision_id,head_digest)
          and (adoption.baseline_activation_number,adoption.baseline_revision_id,adoption.baseline_digest) =
            (baseline.activation_number,baseline.revision_id,workflow_digest)
      ) then
        raise exception 'The prior activation does not preserve the current workflow and base execution scope.' using errcode = 'PT422';
      end if;
      perform internal.assert_factory_skill_bundle_available(p_workspace_id,p_factory_id,workflow->'skillIds');
    end if;
  end if;
  select member.id into strict reviewer from public.workspace_members member
  where (member.workspace_id,member.user_id) = (p_workspace_id,p_actor_user_id)
    and member.kind = 'human' and member.is_active and member.role in ('owner','admin') for share;
  if restoring_reviewed then
    -- An adoption source already binds this reviewed revision and digest.
    -- Both provenance paths still revalidate every retained target below.
    if prior_review.source_improvement_adoption_id is null then
      select * into evidence from public.factory_routing_draft_evidence receipt
      where (receipt.workspace_id,receipt.factory_id,receipt.draft_id) =
        (p_workspace_id,p_factory_id,prior_review.benchmark_evidence_draft_id);
      if not found then raise exception 'The prior reviewed activation lacks its exact benchmark evidence.' using errcode = 'PT422'; end if;
      -- Requalify every receipt the reviewed activation retained, one per rule.
      for evidence in select receipt.* from public.factory_routing_draft_evidence receipt
        where (receipt.workspace_id,receipt.factory_id,receipt.draft_id) =
          (p_workspace_id,p_factory_id,prior_review.benchmark_evidence_draft_id)
        order by receipt.rule_id
      loop
      perform internal.qualify_factory_routing_draft(p_workspace_id,p_factory_id,p_actor_user_id,
        evidence.experiment_id,evidence.candidate_key,(evidence.evidence#>>'{suite,revisionId}')::uuid,
        (evidence.evidence->>'scorerRevisionId')::uuid,workflow,(evidence.evidence->>'ruleId')::uuid);
      end loop;
    end if;
    prospective.workspace_id := p_workspace_id;
    prospective.factory_id := p_factory_id;
    prospective.github_repository_id := (workflow->>'repositoryId')::uuid;
    prospective.execution_policy_revision_id := (workflow->>'executionPolicyRevisionId')::uuid;
    if workflow ? 'executionGrant' then
      execution_grant := internal.resolve_definition_execution_grant(p_workspace_id,p_factory_id,workflow,
        prospective.github_repository_id,prospective.execution_policy_revision_id);
      prospective.execution_grant_id := execution_grant.id;
      prospective.execution_grant_version := execution_grant.version;
      prospective.credential_owner_service_principal_id := execution_grant.service_principal_id;
    else
      prospective.credential_owner_member_id := reviewer;
    end if;
    for target in select option.* from internal.factory_routing_policy_targets(workflow->'modelRouting') option
    loop
      perform internal.assert_current_reviewed_routing_evidence(p_workspace_id,p_factory_id,target.configuration);
      -- Version 2 checks a target against the evidence of its class's stage.
      if workflow#>'{modelRouting,version}' = '2'::jsonb
        and internal.factory_routing_evidence_stage_slug(workflow->'modelRouting',target.task_class_id) is null then
        raise exception 'The prior reviewed routing target is unavailable (%)','invalid_policy' using errcode = 'PT422';
      end if;
      select * into checked from internal.check_factory_model_routing_target(prospective,null::public.sessions,
        target.configuration,target.constraints,
        internal.factory_routing_evidence_stage_slug(workflow->'modelRouting',target.task_class_id));
      if checked.reason is not null or checked.benchmark_candidate_key is null then
        raise exception 'The prior reviewed routing target is unavailable (%)',coalesce(checked.reason,'configuration_unavailable')
          using errcode = 'PT422';
      end if;
      perform internal.make_factory_routing_execution(prospective,workflow,target.configuration,checked.benchmark_candidate_key);
      restored_targets := restored_targets || jsonb_build_array(jsonb_build_object(
        'ruleId',target.rule_id,'target',target.target,'configuration',target.configuration));
    end loop;
    if jsonb_array_length(restored_targets) = 0
      or jsonb_array_length(restored_targets) <> jsonb_array_length(prior_review.reviewed_targets)
      or not restored_targets @> prior_review.reviewed_targets or not prior_review.reviewed_targets @> restored_targets then
      raise exception 'The prior activation does not match its exact reviewed routing targets.' using errcode = 'PT422';
    end if;
  end if;

  restored := internal.rollback_factory_definition_at_head(p_workspace_id,p_factory_id,p_actor_user_id,
    p_expected_activation_number,p_revision_id,p_enabled_sandbox_providers,p_required_probes);
  if restoring_reviewed then
    insert into public.factory_routing_activations(workspace_id,factory_id,activation_number,revision_id,
      previous_activation_number,previous_revision_id,draft_id,draft_digest,benchmark_evidence_draft_id,
      source_improvement_adoption_id,reviewed_by_member_id,reviewed_targets)
    values (p_workspace_id,p_factory_id,restored.activation_number,restored.revision_id,
      head.activation_number,head.revision_id,prior_review.draft_id,prior_review.draft_digest,
      prior_review.benchmark_evidence_draft_id,prior_review.source_improvement_adoption_id,reviewer,restored_targets);
  end if;
  insert into public.factory_routing_rollbacks(workspace_id,factory_id,activation_number,previous_activation_number,
    target_activation_number,target_revision_id,restored_mode,actor_member_id)
  values (p_workspace_id,p_factory_id,restored.activation_number,head.activation_number,baseline.activation_number,
    baseline.revision_id,case when restoring_reviewed then 'reviewed' else 'shadow' end,reviewer);
  return restored;
end;
$function$;

-- Canary report and alerts: the receipt of the canary class's rule ---------------------------
CREATE OR REPLACE FUNCTION internal.build_factory_routing_canary_report(p_workspace_id uuid, p_factory_id uuid, p_canary_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  canary public.factory_routing_canaries;
  benchmark_key text;
  frozen_scorer_revision_id uuid;
  baseline_definition jsonb;
  baseline_primary jsonb;
  observed_at timestamptz := statement_timestamp();
  window_from timestamptz;
  window_to timestamptz;
  result jsonb;
begin
  select designation.* into canary
  from public.factory_routing_canaries designation
  where (designation.workspace_id, designation.factory_id) = (p_workspace_id, p_factory_id)
    and (p_canary_id is null or designation.id = p_canary_id)
  order by designation.activation_number desc limit 1;
  if not found then return null; end if;

  window_from := coalesce(p_from, canary.created_at);
  window_to := least(coalesce(p_to, observed_at), observed_at);
  if (p_from is not null and not isfinite(p_from)) or (p_to is not null and not isfinite(p_to))
      or window_from > window_to or (window_from = window_to and (p_from is not null or p_to is not null)) then
    raise exception 'The routing canary enrollment window is invalid.' using errcode = '22023';
  end if;

  select evidence.candidate_key, (evidence.evidence->>'scorerRevisionId')::uuid
  into benchmark_key, frozen_scorer_revision_id
  from public.factory_routing_activations reviewed
  join public.factory_routing_draft_evidence evidence
    on (evidence.workspace_id, evidence.factory_id, evidence.draft_id) =
       (reviewed.workspace_id, reviewed.factory_id, reviewed.benchmark_evidence_draft_id)
  where (reviewed.workspace_id, reviewed.factory_id, reviewed.activation_number, reviewed.revision_id) =
    (p_workspace_id, p_factory_id, canary.activation_number, canary.candidate_revision_id)
    and evidence.rule_id = any(internal.factory_routing_class_rule_ids(p_workspace_id, p_factory_id,
      canary.candidate_revision_id, canary.task_class_id));

  select revision.definition_json::jsonb into baseline_definition
  from public.factory_definition_revisions revision
  where (revision.workspace_id, revision.factory_id, revision.id) =
    (p_workspace_id, p_factory_id, canary.baseline_revision_id);

  select rule.value->'configuration' into baseline_primary
  from jsonb_array_elements(baseline_definition#>'{modelRouting,taskClasses}') task_class(value)
  join jsonb_array_elements(baseline_definition#>'{modelRouting,rules}') rule(value)
    on rule.value->>'taskClassId' = task_class.value->>'id'
  where task_class.value->>'slug' = canary.task_class_slug;

  with assignments as materialized (
    select admission.session_id, admission.routing_canary_arm as arm,
      admission.routing_canary_eligible as eligible, admission.selected_stage_ids[1] as stage_id,
      admission.github_repository_id as repository_id,
      override.session_id is not null as overridden,
      case when admission.routing_canary_arm = 'candidate' then
        admission.routing_decision->>'source' is distinct from 'primary'
        or admission.routing_execution->>'benchmarkCandidateKey' is distinct from benchmark_key
      else admission.routing_canary_baseline_execution is not null
        and admission.routing_canary_baseline_execution->'configuration' is distinct from baseline_primary
      end as fallback,
      case when admission.routing_canary_arm = 'candidate' then admission.routing_execution
        else admission.routing_canary_baseline_execution end as execution,
      admission.model_provider, admission.model_name,
      owner.phase_status = 'approved' or owner.archived_at is not null
        or owner.execution_exhausted_at is not null as workflow_closed,
      null::uuid as run_stage_id
    from public.session_factory_admission_inputs admission
    join public.sessions owner
      on (owner.workspace_id, owner.factory_id, owner.id) =
         (admission.workspace_id, admission.factory_id, admission.session_id)
    left join public.session_factory_routing_overrides override
      on (override.workspace_id, override.factory_id, override.activation_number, override.session_id) =
         (admission.workspace_id, admission.factory_id, admission.activation_number, admission.session_id)
    where (admission.workspace_id, admission.factory_id, admission.routing_canary_id, admission.activation_number) =
          (p_workspace_id, p_factory_id, canary.id, canary.activation_number)
      and admission.created_at >= window_from and admission.created_at < window_to
      and owner.execution_purpose = 'production' and owner.execute_pinned_definition
      and admission.routing_scope = 'session'
    union all
    -- Stage scope: the session's canary-eligible stage decision (else one
    -- ineligible assignment) carries membership and arm; only that stage's
    -- runs are measured.
    (select distinct on (decision.session_id) decision.session_id, decision.canary_arm as arm,
      decision.canary_eligible as eligible, decision.stage_id,
      admission.github_repository_id as repository_id,
      override.stage_id is not null as overridden,
      case when decision.canary_arm = 'candidate' then
        decision.decision->>'source' is distinct from 'primary'
        or decision.execution->>'benchmarkCandidateKey' is distinct from benchmark_key
      else decision.canary_baseline_execution is not null
        and decision.canary_baseline_execution->'configuration' is distinct from baseline_primary
      end as fallback,
      case when decision.canary_arm = 'candidate' then decision.execution
        else decision.canary_baseline_execution end as execution,
      admission.model_provider, admission.model_name,
      owner.phase_status = 'approved' or owner.archived_at is not null
        or owner.execution_exhausted_at is not null as workflow_closed,
      decision.stage_id as run_stage_id
    from public.session_factory_stage_routing_decisions decision
    join public.session_factory_admission_inputs admission
      on (admission.session_id, admission.workspace_id, admission.factory_id, admission.activation_number) =
         (decision.session_id, decision.workspace_id, decision.factory_id, decision.activation_number)
    join public.sessions owner
      on (owner.workspace_id, owner.factory_id, owner.id) =
         (admission.workspace_id, admission.factory_id, admission.session_id)
    left join public.session_factory_routing_overrides override
      on (override.workspace_id, override.factory_id, override.activation_number, override.session_id) =
         (admission.workspace_id, admission.factory_id, admission.activation_number, admission.session_id)
      and override.stage_id = decision.stage_id
    where (decision.workspace_id, decision.factory_id, decision.canary_id, decision.activation_number) =
          (p_workspace_id, p_factory_id, canary.id, canary.activation_number)
      and admission.routing_scope = 'stage'
      and admission.created_at >= window_from and admission.created_at < window_to
      and owner.execution_purpose = 'production' and owner.execute_pinned_definition
    order by decision.session_id, decision.canary_eligible desc, decision.stage_position)
  ), members as materialized (
    select * from assignments where eligible
  ), attempts as (
    select member.session_id, run.status::text as status,
      case when run.status in ('success', 'error', 'canceled') and run.finished_at between run.started_at and observed_at
        then extract(epoch from (run.finished_at - run.started_at)) * 1000 end as latency_ms,
      case when run.status not in ('success', 'error', 'canceled') then 'pending'
        when run.usage_finalized_at <= observed_at and run.total_cost_usd >= 0
          and run.total_cost_usd not in ('NaN'::numeric, 'Infinity'::numeric)
          and run.cost_provenance in ('measured', 'estimated') then run.cost_provenance
        else 'unavailable' end as cost_state,
      run.total_cost_usd as cost_usd,
      (run.model_provider, run.model_name, run.agent_id::text, run.agent_prompt_revision_id::text)
        is distinct from (
          -- Without a routed execution a stage-scoped member runs on its canary
          -- stage's own runtime when the baseline definition gives it one.
          coalesce(member.execution#>>'{configuration,harness}',
            case when member.run_stage_id is null then baseline_definition#>>'{agent,provider}'
              else internal.factory_definition_stage_agent(baseline_definition, member.run_stage_id)->>'provider' end,
            member.model_provider),
          coalesce(member.execution->>'modelName',
            case when member.run_stage_id is null then baseline_definition#>>'{agent,model}'
              else internal.factory_definition_stage_agent(baseline_definition, member.run_stage_id)->>'model' end,
            member.model_name),
          coalesce(member.execution#>>'{implementationAgent,agentId}', baseline_definition#>>'{implementationAgent,agentId}', run.agent_id::text),
          coalesce(member.execution#>>'{implementationAgent,promptRevisionId}', baseline_definition#>>'{implementationAgent,promptRevisionId}', run.agent_prompt_revision_id::text)
        ) or (member.execution is not null and (manifest.run_id is null
          or (manifest.worker_runtime, manifest.sandbox_provider, manifest.sandbox_connection_revision::text,
            manifest.agent_effort) is distinct from (
            member.execution#>>'{configuration,workerRuntime}', member.execution->>'sandboxProvider',
            member.execution->>'sandboxConnectionRevision', case when member.execution#>>'{configuration,harness}' = 'codex'
              then coalesce(member.execution->>'effort', 'xhigh') end))) as exposure_mismatch
    from members member
    join public.agent_runs run on (run.workspace_id, run.session_id) = (p_workspace_id, member.session_id)
    left join public.session_attempt_manifests manifest
      on (manifest.workspace_id, manifest.session_id, manifest.run_id, manifest.attempt_count) =
         (run.workspace_id, run.session_id, run.id, run.attempt_count)
    where run.started_at <= observed_at
      and (member.run_stage_id is null or run.stage_id = member.run_stage_id)
  ), usage_by_session as (
    select session_id, count(*) as started, count(*) filter (where status = 'success') as succeeded,
      count(*) filter (where status = 'error') as failed, count(*) filter (where status = 'canceled') as canceled,
      count(*) filter (where status not in ('success', 'error', 'canceled')) as pending,
      count(*) filter (where cost_state = 'measured') as measured,
      count(*) filter (where cost_state = 'estimated') as estimated,
      count(*) filter (where cost_state = 'unavailable') as unavailable,
      count(*) filter (where cost_state = 'pending') as pending_cost,
      sum(cost_usd) filter (where cost_state in ('measured', 'estimated')) as known_spend,
      count(latency_ms) as measured_latencies, sum(latency_ms) as measured_wall_ms,
      bool_or(exposure_mismatch) as exposure_mismatch
    from attempts group by session_id
  ), session_evidence as materialized (
    select member.*, usage.started, usage.succeeded, usage.failed, usage.canceled, usage.pending,
      usage.measured, usage.estimated, usage.unavailable, usage.pending_cost, usage.known_spend,
      coalesce(usage.exposure_mismatch, false) as exposure_mismatch,
      case when member.workflow_closed and not open_jobs.present and usage.measured + usage.estimated = usage.started
        then usage.known_spend end as complete_spend,
      case when member.workflow_closed and not open_jobs.present and usage.measured_latencies = usage.started
        then usage.measured_wall_ms end as complete_wall_ms,
      score.status as score_status, score.numeric_score, score.scoring_contract
    from members member
    left join usage_by_session usage using (session_id)
    cross join lateral (
      select exists (select 1 from public.agent_jobs job
        where (job.workspace_id, job.session_id) = (p_workspace_id, member.session_id)
          and job.status in ('queued', 'started', 'running')) as present
    ) open_jobs
    -- Fix the observed quality target before looking at samples or judgments.
    -- The first approved output of the matching stage is stable after reruns.
    left join lateral (
      select artifact as item
      from public.session_stage_approval_receipts approval
      join public.session_artifacts artifact
        on (artifact.workspace_id, artifact.session_id, artifact.stage_id, artifact.id, artifact.version) =
           (approval.workspace_id, approval.session_id, approval.stage_id, approval.artifact_id, approval.artifact_version)
      where (approval.workspace_id, approval.session_id, approval.stage_id) =
        (p_workspace_id, member.session_id, member.stage_id) and approval.approved_at <= observed_at
      order by approval.approval_number limit 1
    ) accepted on true
    left join lateral internal.factory_session_artifact_producer(accepted.item, member.repository_id) producer on true
    left join lateral (
      select case
          when sample.outcome <> 'sampled' then sample.outcome
          when skipped.sample_receipt_id is not null or job.status = 'canceled' then 'skipped'
          when job.status in ('queued', 'claimed') or job.id is null then 'pending'
          when job.status = 'succeeded' then case
            when receipt.status in ('pass', 'fail') and receipt.profile_revision_id is null then 'inconclusive'
            else receipt.status end
          else 'error' end as status,
        case when job.status = 'succeeded' and receipt.status in ('pass', 'fail')
          and receipt.profile_revision_id is not null
          and receipt.result#>>'{score,kind}' = 'numeric' then (receipt.result#>>'{score,value}')::numeric end as numeric_score,
        case when job.status = 'succeeded' and receipt.status in ('pass', 'fail')
          and receipt.profile_revision_id is not null then jsonb_build_array(
          sample.policy_id, receipt.profile_revision_id, receipt.provider_name, receipt.provider_model,
          receipt.adapter_runtime, receipt.worker_runtime, receipt.result#>>'{score,kind}') end as scoring_contract
      from public.factory_scorer_sample_receipts sample
      left join public.factory_scorer_admission_skips skipped on skipped.sample_receipt_id = sample.id
      left join public.factory_evaluation_jobs job
        on (job.workspace_id, job.factory_id, job.session_id, job.run_id, job.scorer_revision_id, job.sample_receipt_id, job.target_commit_sha) =
           (sample.workspace_id, sample.factory_id, sample.session_id, sample.run_id, sample.scorer_revision_id, sample.id, sample.target_commit_sha)
        and job.source_attempt_id is null
      left join lateral (
        select recorded.* from public.factory_evaluation_receipts recorded
        where (recorded.workspace_id, recorded.factory_id, recorded.session_id, recorded.run_id,
          recorded.scorer_revision_id, recorded.job_id, recorded.sample_receipt_id, recorded.target_commit_sha) =
          (job.workspace_id, job.factory_id, job.session_id, job.run_id,
            job.scorer_revision_id, job.id, job.sample_receipt_id, job.target_commit_sha)
          and recorded.finished_at <= observed_at
        order by recorded.attempt_number desc limit 1
      ) receipt on true
      where (sample.workspace_id, sample.factory_id, sample.session_id, sample.run_id, sample.attempt_count,
        sample.scorer_revision_id, sample.target_commit_sha) = (p_workspace_id, p_factory_id, member.session_id,
        producer.run_id, producer.attempt_count, frozen_scorer_revision_id, producer.commit_sha)
        and sample.benchmark_trial_id is null and sample.policy_id is not null and sample.created_at <= observed_at
      order by (job.id is not null) desc, sample.created_at, sample.id limit 1
    ) score on true
  ), score_semantics as (
    select count(distinct scoring_contract) > 1 as mixed from session_evidence
  ), arm_totals as (
    select arm.name, count(evidence.session_id) as assignments,
      count(evidence.complete_spend) as spend_support, count(evidence.complete_wall_ms) as latency_support,
      count(*) filter (where evidence.score_status in ('pass', 'fail')) as score_support,
      coalesce(sum(evidence.unavailable + evidence.pending_cost), 0) > 0 as incomplete_usage,
      coalesce(bool_or(evidence.overridden or evidence.fallback or evidence.exposure_mismatch), false) as deviated,
      jsonb_build_object(
        'assignedSessions', count(evidence.session_id), 'startedSessions', count(evidence.started),
        'startedAttempts', coalesce(sum(evidence.started), 0), 'succeededAttempts', coalesce(sum(evidence.succeeded), 0),
        'failedAttempts', coalesce(sum(evidence.failed), 0), 'canceledAttempts', coalesce(sum(evidence.canceled), 0),
        'pendingAttempts', coalesce(sum(evidence.pending), 0),
        'overriddenSessions', count(*) filter (where evidence.overridden),
        'fallbackSessions', count(*) filter (where evidence.fallback),
        'exposureMismatchSessions', count(*) filter (where evidence.exposure_mismatch),
        'measuredCostAttempts', coalesce(sum(evidence.measured), 0), 'estimatedCostAttempts', coalesce(sum(evidence.estimated), 0),
        'unavailableCostAttempts', coalesce(sum(evidence.unavailable), 0), 'pendingCostAttempts', coalesce(sum(evidence.pending_cost), 0),
        'knownSpendUsd', sum(evidence.known_spend), 'completeSpendSessions', count(evidence.complete_spend),
        'meanSpendUsd', avg(evidence.complete_spend), 'knownLatencySessions', count(evidence.complete_wall_ms),
        'meanLatencyMs', avg(evidence.complete_wall_ms),
        'scoredSessions', count(*) filter (where evidence.score_status in ('pass', 'fail')),
        'scorePasses', count(*) filter (where evidence.score_status = 'pass'),
        'scoreFailures', count(*) filter (where evidence.score_status = 'fail'),
        'scoreInconclusiveSessions', count(*) filter (where evidence.score_status = 'inconclusive'),
        'scorePendingSessions', count(*) filter (where evidence.score_status = 'pending'),
        'scoreNotSampledSessions', count(*) filter (where evidence.score_status = 'not_sampled'),
        'unavailableScoreSessions', count(evidence.session_id) filter (where coalesce(evidence.score_status, '') not in ('pass', 'fail')),
        'meanNumericScore', case when not (select mixed from score_semantics) then avg(evidence.numeric_score) end
      ) as metrics
    from (values ('baseline'), ('candidate')) as arm(name)
    left join session_evidence evidence on evidence.arm = arm.name
    group by arm.name
  ), reliability as (
    select array_remove(array[
      case when min(assignments) < canary.minimum_support then 'insufficient_enrollment' end,
      case when min(score_support) < canary.minimum_support then 'insufficient_quality' end,
      case when min(spend_support) < canary.minimum_support then 'insufficient_spend' end,
      case when min(latency_support) < canary.minimum_support then 'insufficient_latency' end,
      case when (select mixed from score_semantics) then 'incomparable_scores' end,
      case when bool_or(incomplete_usage) then 'incomplete_usage' end,
      case when bool_or(deviated) then 'exposure_deviations' end
    ], null) as reasons
    from arm_totals
  )
  select jsonb_build_object(
    'canary', jsonb_build_object(
      'id', canary.id, 'activationNumber', canary.activation_number, 'baselineActivationNumber', canary.baseline_activation_number,
      'candidateRevisionId', canary.candidate_revision_id, 'baselineRevisionId', canary.baseline_revision_id,
      'taskClassId', canary.task_class_id, 'taskClassSlug', canary.task_class_slug,
      'candidateBps', canary.candidate_bps, 'minimumSupport', canary.minimum_support, 'createdAt', canary.created_at,
      'scorerRevisionId', frozen_scorer_revision_id),
    'window', jsonb_build_object('from', window_from, 'to', window_to, 'asOf', observed_at),
    'status', case when cardinality(reliability.reasons) = 0 then 'comparable' else 'inconclusive' end,
    'reasons', to_jsonb(reliability.reasons),
    'outsideClassSessions', (select count(*) from assignments where not eligible),
    'baseline', (select metrics from arm_totals where name = 'baseline'),
    'candidate', (select metrics from arm_totals where name = 'candidate')
  ) into result from reliability;
  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.record_factory_routing_canary_alerts(p_canary public.factory_routing_canaries, p_report jsonb)
 RETURNS integer
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  with inserted as (
    insert into public.factory_routing_canary_alerts(workspace_id, factory_id, canary_id, activation_number,
      rule_id, evidence_draft_id, evidence, metric, threshold_revision, threshold_bps, baseline_value,
      candidate_value, baseline_support, candidate_support, observed_at, report)
    select p_canary.workspace_id, p_canary.factory_id, p_canary.id, p_canary.activation_number,
      (source.evidence->>'ruleId')::uuid, source.draft_id, source.evidence, breach.metric, 1, breach.threshold_bps,
      breach.baseline_value, breach.candidate_value, breach.baseline_support, breach.candidate_support,
      (p_report#>>'{window,asOf}')::timestamptz, p_report
    from public.factory_routing_activations reviewed
    join public.factory_routing_draft_evidence source
      on (source.workspace_id, source.factory_id, source.draft_id) =
         (reviewed.workspace_id, reviewed.factory_id, reviewed.benchmark_evidence_draft_id)
    cross join internal.factory_routing_canary_breaches(p_report) breach
    where (reviewed.workspace_id, reviewed.factory_id, reviewed.activation_number, reviewed.revision_id) =
      (p_canary.workspace_id, p_canary.factory_id, p_canary.activation_number, p_canary.candidate_revision_id)
      and source.rule_id = any(internal.factory_routing_class_rule_ids(p_canary.workspace_id, p_canary.factory_id,
        p_canary.candidate_revision_id, p_canary.task_class_id))
    on conflict (workspace_id, factory_id, canary_id, metric) do nothing
    returning id
  )
  select count(*)::integer from inserted
$function$;

-- Run Inspector: a source draft can hold several receipts --------------------------------------
CREATE OR REPLACE FUNCTION internal.get_run_routing_decision(target_workspace_id uuid, target_run_id uuid, target_attempt_count integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with recorded as (
    select admission.workspace_id, admission.factory_id, routed.decision,
      stage_decision.stage_id, stage_decision.stage_slug,
      revision.source_draft_id, draft.routing_evidence_source_draft_id,
      revision.definition_json::jsonb->'modelRouting' as policy,
      internal.can_manage_factory(admission.workspace_id, admission.factory_id) as can_manage_factory
    from public.session_attempt_manifests manifest
    join public.agent_runs run
      on (run.workspace_id, run.session_id, run.id, run.agent_job_id, run.attempt_count, run.stage_id) =
         (manifest.workspace_id, manifest.session_id, manifest.run_id, manifest.job_id, manifest.attempt_count, manifest.stage_id)
    join public.sessions owner on (owner.workspace_id, owner.id) = (run.workspace_id, run.session_id)
    join public.session_factory_admission_inputs admission
      on (admission.workspace_id, admission.factory_id, admission.session_id, admission.definition_revision_id, admission.definition_digest) =
         (manifest.workspace_id, owner.factory_id, manifest.routing_decision_session_id, manifest.definition_revision_id, manifest.definition_digest)
    join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
         (admission.workspace_id, admission.factory_id, admission.definition_revision_id, admission.definition_digest)
    -- Stage scope: the decision of the attempt's stage, linked by its manifest.
    left join public.session_factory_stage_routing_decisions stage_decision
      on admission.routing_scope = 'stage'
        and (stage_decision.session_id, stage_decision.stage_id, stage_decision.workspace_id,
          stage_decision.factory_id, stage_decision.activation_number) =
        (manifest.routing_decision_session_id, manifest.routing_decision_stage_id, admission.workspace_id,
          admission.factory_id, admission.activation_number)
    cross join lateral (
      select case when admission.routing_scope = 'stage' then stage_decision.decision
        else admission.routing_decision end as decision
    ) routed
    left join public.factory_definition_drafts draft
      on (draft.workspace_id, draft.factory_id, draft.id) =
         (revision.workspace_id, revision.factory_id, revision.source_draft_id)
    where manifest.workspace_id = target_workspace_id and manifest.run_id = target_run_id
      and manifest.attempt_count = target_attempt_count and routed.decision is not null
      and auth.uid() is not null and internal.can_access_session(owner.id)
  )
  select jsonb_build_object('factoryId', history.factory_id, 'canManageFactory', history.can_manage_factory,
    'decision', history.decision, 'taskClassName', (
      select task_class.value->>'name'
      from jsonb_array_elements(case when jsonb_typeof(history.policy->'taskClasses') = 'array'
        then history.policy->'taskClasses' else '[]'::jsonb end) task_class(value)
      where task_class.value->>'id' = history.decision->>'taskClassId'
      limit 1
    ), 'benchmarkEvidence', case when history.can_manage_factory and history.decision->>'source' = 'primary' then (
      select receipt.evidence from public.factory_routing_draft_evidence receipt
      where (receipt.workspace_id, receipt.factory_id, receipt.draft_id) =
        (history.workspace_id, history.factory_id, coalesce((
          select direct.draft_id from public.factory_routing_draft_evidence direct
          where (direct.workspace_id, direct.factory_id, direct.draft_id) =
            (history.workspace_id, history.factory_id, history.source_draft_id)
          limit 1
        ), history.routing_evidence_source_draft_id))
        and receipt.experiment_id::text = history.decision#>>'{configuration,experimentId}'
        and receipt.candidate_key = history.decision->>'benchmarkCandidateKey'
        and receipt.evidence->>'ruleId' = history.decision->>'ruleId'
        and receipt.evidence->>'scorerRevisionId' = history.decision#>>'{configuration,scorerRevisionId}'
        and exists (
          select 1 from jsonb_array_elements(history.policy->'rules') rule(value)
          where rule.value->>'id' = history.decision->>'ruleId'
            and rule.value->'constraints' = receipt.evidence->'constraints'
            and rule.value->'configuration' = history.decision->'configuration'
        )
    ) end) || case when history.stage_id is null then '{}'::jsonb
      else jsonb_build_object('stage', jsonb_build_object('id', history.stage_id, 'slug', history.stage_slug)) end
  from recorded history
$function$;
