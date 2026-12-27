-- Migration: name_every_session_origin
--
-- `internal.factory_request_attribution` records what started a session, but
-- knew only the browser, API and MCP. Merged PRs of sessions started by an
-- automation, a Sentry incident, a Linear issue, a GitHub label or a Slack
-- mention were counted as "Unknown", and a session the bot worker started was
-- recorded as `browser`. Each origin is now proved from its own admission
-- record. The next migration validates the wider checks and fills in the
-- sessions that already exist.
--
-- The two loop guards each searched only their own origin table. Automation
-- admission now also refuses an event caused by an incident session, and
-- incident admission follows an automation session back to the incident that
-- caused it.

set lock_timeout = '5s';

-- Replaced by the wider check below, which keeps every source the old one allowed.
-- squawk-ignore ban-drop-constraint
alter table internal.factory_request_attribution drop constraint factory_request_attribution_source_check;
-- The same rule for the wider list: only an API or MCP command has a command admission.
-- squawk-ignore ban-drop-constraint
alter table internal.factory_request_attribution drop constraint factory_request_attribution_check;
alter table internal.factory_request_attribution
  add constraint factory_request_attribution_source_check check (source = any (array[
    'browser'::text, 'api'::text, 'mcp'::text, 'automation'::text, 'incident'::text,
    'linear'::text, 'github'::text, 'slack'::text, 'bot'::text
  ])) not valid;
alter table internal.factory_request_attribution
  add constraint factory_request_attribution_check check (
    (command_admission_id is not null) = (source = any (array['api'::text, 'mcp'::text]))
  ) not valid;
comment on column internal.factory_request_attribution.command_admission_id is
  'Retained identity of the exact original API or MCP command admission. The attribution survives admission pruning.';

-- The origin a create receipt proves, or null. Linear and GitHub store their
-- admission after the receipt, so their triggers below ask again.
create or replace function internal.factory_creation_receipt_source(p_receipt internal.session_mutation_receipts) returns text
    language sql stable
    set search_path to ''
    as $$
  select case
    when p_receipt.operation <> 'create' then null
    when p_receipt.actor_member_id is not null and exists (
      select 1 from internal.session_creation_requests browser
      where (browser.workspace_id, browser.creator_member_id, browser.request_id, browser.session_id) =
        (p_receipt.workspace_id, p_receipt.actor_member_id, p_receipt.request_id, p_receipt.session_id)
    ) then case when current_setting('wallie.session_origin', true) = 'bot' then 'bot' else 'browser' end
    when exists (
      select 1 from internal.linear_issue_discovery_receipts issue
      where (issue.session_id, issue.workspace_id, issue.factory_id, issue.issue_id) =
        (p_receipt.session_id, p_receipt.workspace_id, p_receipt.factory_id, p_receipt.request_id)
    ) then 'linear'
    when p_receipt.actor_member_id is not null and exists (
      select 1 from internal.github_connector_work_deliveries delivery
      where (delivery.session_id, delivery.workspace_id, delivery.factory_id, delivery.delivery_id, delivery.disposition) =
        (p_receipt.session_id, p_receipt.workspace_id, p_receipt.factory_id, p_receipt.request_id, 'admitted')
    ) then 'github'
    when p_receipt.actor_member_id is not null and exists (
      select 1 from internal.slack_connector_event_receipts event
      where (event.id, event.workspace_id, event.factory_id) =
        (p_receipt.request_id, p_receipt.workspace_id, p_receipt.factory_id)
    ) then 'slack'
    when p_receipt.actor_service_principal_id is not null and p_receipt.request_id = p_receipt.admission_id and exists (
      select 1 from internal.factory_automation_occurrences occurrence
      where (occurrence.id, occurrence.workspace_id, occurrence.factory_id) =
        (p_receipt.admission_id, p_receipt.workspace_id, p_receipt.factory_id)
    ) then 'automation'
    when p_receipt.actor_service_principal_id is not null and p_receipt.request_id = p_receipt.admission_id and exists (
      select 1 from internal.factory_monitoring_incidents incident
      where (incident.id, incident.workspace_id, incident.factory_id) =
        (p_receipt.admission_id, p_receipt.workspace_id, p_receipt.factory_id)
    ) then 'incident'
    when p_receipt.actor_service_principal_id is not null then (
      select admission.surface::text
      from internal.factory_command_admissions admission
      where (admission.id, admission.workspace_id, admission.factory_id, admission.service_principal_id,
        admission.execution_grant_id, admission.execution_grant_version, admission.scope) =
        (p_receipt.admission_id, p_receipt.workspace_id, p_receipt.factory_id, p_receipt.actor_service_principal_id,
          p_receipt.grant_id, p_receipt.grant_version, 'sessions:create')
        and admission.consenting_member_id is not distinct from p_receipt.consenting_member_id
    )
  end
$$;

-- Runs for a create receipt and for the Linear and GitHub admission stored
-- after one. Every table it is attached to names the session and its scope.
create or replace function internal.capture_factory_request_attribution() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  creation internal.session_mutation_receipts;
  proved_source text;
begin
  select original.* into creation from internal.session_mutation_receipts original
  where (original.session_id, original.workspace_id, original.factory_id, original.operation) =
    (new.session_id, new.workspace_id, new.factory_id, 'create')
  order by original.created_at, original.id limit 1;
  if not found then return new; end if;
  proved_source := internal.factory_creation_receipt_source(creation);
  if proved_source is not null then
    insert into internal.factory_request_attribution (
      session_id, workspace_id, factory_id, source, creation_receipt_id, command_admission_id
    ) values (
      creation.session_id, creation.workspace_id, creation.factory_id, proved_source, creation.id,
      case when proved_source in ('api', 'mcp') then creation.admission_id end
    ) on conflict (session_id) do nothing;
  end if;
  return new;
end;
$$;

create trigger capture_linear_request_attribution
  after insert on internal.linear_issue_discovery_receipts
  for each row execute function internal.capture_factory_request_attribution();
create trigger capture_github_request_attribution
  after insert on internal.github_connector_work_deliveries
  for each row when (new.disposition = 'admitted')
  execute function internal.capture_factory_request_attribution();

-- Redefined to name the new sources; nothing else changes.
create or replace function internal.factory_throughput_contributions(p_workspace_id uuid, p_factory_id uuid, p_from timestamp with time zone, p_to timestamp with time zone) RETURNS TABLE(merge_id uuid, merge_observation_id uuid, merged_at timestamp with time zone, session_id uuid, repository_id uuid, pull_request_number integer, run_id uuid, attempt_count integer, request_source text, request_source_receipt_id uuid, invoking_actor_member_id uuid, invoking_actor_service_principal_id uuid, credential_owner_member_id uuid, credential_owner_service_principal_id uuid, budget_payer_member_id uuid, agent_id uuid, agent_prompt_revision_id uuid, model_name text, harness text, worker_runtime text, definition_revision_id uuid, definition_digest text, dimension_keys jsonb, dimension_labels jsonb)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  with cohort as materialized (
    select merge.id, merge.observation_id, merge.merged_at, merge.workspace_id, merge.factory_id,
      merge.session_id, merge.repository_id, merge.pull_request_number
    from internal.current_factory_canonical_pull_request_merges merge
    where (merge.workspace_id, merge.factory_id, merge.status) = (p_workspace_id, p_factory_id, 'observed')
      and merge.merged_at >= p_from and merge.merged_at < p_to
      and merge.merged_at <= merge.observed_at
  ), contribution as (
    select merge.id as merge_id, merge.observation_id as merge_observation_id, merge.merged_at, merge.session_id,
      merge.repository_id, merge.pull_request_number, link.run_id, link.attempt_count,
      coalesce(source.source, 'unknown') as request_source, source.creation_receipt_id as request_source_receipt_id,
      case when coalesce(admission.invoking_actor_service_principal_id,
        receipt.actor_service_principal_id, creation.actor_service_principal_id) is null
        then coalesce(admission.invoking_actor_member_id, receipt.actor_member_id, creation.actor_member_id)
        end as invoking_actor_member_id,
      coalesce(admission.invoking_actor_service_principal_id,
        receipt.actor_service_principal_id, creation.actor_service_principal_id) as invoking_actor_service_principal_id,
      admission.credential_owner_member_id, admission.credential_owner_service_principal_id, admission.budget_payer_member_id,
      agent.id as agent_id, prompt.id as agent_prompt_revision_id, agent.name as agent_name,
      manifest.model_name, manifest.model_provider as harness, manifest.worker_runtime,
      manifest.definition_revision_id, manifest.definition_digest
    from cohort merge
    left join internal.factory_request_attribution source on
      (source.session_id, source.workspace_id, source.factory_id) = (merge.session_id, merge.workspace_id, merge.factory_id)
    left join internal.session_mutation_receipts receipt on
      (receipt.id, receipt.session_id, receipt.workspace_id, receipt.factory_id) =
      (source.creation_receipt_id, merge.session_id, merge.workspace_id, merge.factory_id)
    left join lateral (
      select observation.actor_member_id, observation.actor_service_principal_id
      from internal.factory_outcome_observations observation
      where (observation.session_id, observation.workspace_id, observation.factory_id) =
        (merge.session_id, merge.workspace_id, merge.factory_id) and observation.event_type = 'session.created'
      order by observation.occurred_at, observation.id limit 1
    ) creation on true
    left join public.session_factory_admission_inputs admission on
      (admission.session_id, admission.workspace_id, admission.factory_id) = (merge.session_id, merge.workspace_id, merge.factory_id)
    left join internal.factory_canonical_pull_request_merge_runs link on link.observation_id = merge.observation_id
    left join public.agent_runs run on (run.id, run.attempt_count, run.workspace_id, run.session_id) =
      (link.run_id, link.attempt_count, merge.workspace_id, merge.session_id)
    left join public.session_attempt_manifests manifest on
      (manifest.run_id, manifest.attempt_count, manifest.workspace_id, manifest.session_id, manifest.repository_id) =
      (link.run_id, link.attempt_count, merge.workspace_id, merge.session_id, merge.repository_id)
    -- Older retained runs received a default agent ID during migration.
    -- Require every exact attempt manifest and its contemporaneous identity.
    left join public.factory_agent_prompt_revisions prompt on
      (prompt.id, prompt.agent_id, prompt.workspace_id, prompt.factory_id) =
      (run.agent_prompt_revision_id, run.agent_id, merge.workspace_id, merge.factory_id)
      and prompt.created_at <= manifest.created_at
    left join public.factory_agents agent on
      (agent.id, agent.workspace_id, agent.factory_id) = (prompt.agent_id, merge.workspace_id, merge.factory_id)
      and agent.created_at <= manifest.created_at
  ), classified as (
    select contribution.*,
      case when invoking_actor_service_principal_id is not null then 'service:' || invoking_actor_service_principal_id::text
        when invoking_actor_member_id is not null then 'member:' || invoking_actor_member_id::text
        else 'unknown' end as person_key,
      case when invoking_actor_service_principal_id is not null
        then 'Service principal ' || left(invoking_actor_service_principal_id::text, 8)
        when invoking_actor_member_id is not null
        then 'Workspace member ' || left(invoking_actor_member_id::text, 8)
        else 'Unknown' end as person_label,
      case when run_id is null then 'unlinked' else 'unknown' end as missing_producer,
      case when run_id is null then 'Unlinked' else 'Unknown' end as missing_producer_label
    from contribution
  )
  select fact.merge_id, fact.merge_observation_id, fact.merged_at, fact.session_id, fact.repository_id,
    fact.pull_request_number, fact.run_id, fact.attempt_count, fact.request_source, fact.request_source_receipt_id,
    fact.invoking_actor_member_id, fact.invoking_actor_service_principal_id, fact.credential_owner_member_id,
    fact.credential_owner_service_principal_id, fact.budget_payer_member_id, fact.agent_id,
    case when fact.agent_id is not null then fact.agent_prompt_revision_id end,
    fact.model_name, fact.harness, fact.worker_runtime, fact.definition_revision_id, fact.definition_digest,
    jsonb_build_object(
      'source', fact.request_source, 'person', fact.person_key,
      'agent', coalesce(fact.agent_id::text, fact.missing_producer),
      'model', coalesce('model:' || fact.model_name, fact.missing_producer),
      'harness', coalesce('harness:' || fact.harness, fact.missing_producer),
      'definition', coalesce(fact.definition_revision_id::text, fact.missing_producer)
    ),
    jsonb_build_object(
      'source', case fact.request_source
        when 'browser' then 'Browser' when 'api' then 'API' when 'mcp' then 'MCP'
        when 'automation' then 'Automation' when 'incident' then 'Incident' when 'linear' then 'Linear issue'
        when 'github' then 'GitHub label' when 'slack' then 'Slack mention' when 'bot' then 'Bot'
        else 'Unknown' end,
      'person', fact.person_label,
      'agent', coalesce(fact.agent_name, fact.missing_producer_label),
      'model', coalesce(fact.model_name, fact.missing_producer_label),
      'harness', coalesce(fact.harness, fact.missing_producer_label),
      'definition', coalesce('Revision ' || left(fact.definition_digest, 12), fact.missing_producer_label)
    )
  from classified fact
$$;

-- Redefined to mark the session it creates as started by the bot. The member's
-- own Confirm on the same card stays a browser request.
create or replace function public.start_bot_new_session(
  p_turn_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_card_message_id uuid,
  p_title text default null,
  p_provider text default null,
  p_model text default null
) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  owner public.workspace_members;
  turn public.bot_turns;
  bot public.bots;
  card public.bot_messages;
  prior public.bot_messages;
  factory public.factories;
  created record;
  existing_session_id uuid;
  digest text;
  scope text;
  stored_digest text;
  title text;
  prompt text;
  provider text;
  model text;
  repository_id uuid;
  request_id uuid;
  request_hash text;
  started jsonb;
  result_code text;
  recent integer;
  limits record;
  problem text;
  factory_id uuid;
  command_factory_id uuid;
  command_digest text;
begin
  owner := internal.bot_turn_owner(p_turn_id, p_attempt_id, p_lease_id);
  if p_card_message_id is null then
    raise exception 'A card is required.' using errcode = '22023';
  end if;
  if not internal.bot_turn_has_member_message(p_turn_id) then
    return jsonb_build_object('status', 'refused', 'code', 'not_allowed_on_this_turn');
  end if;

  select t.* into strict turn from public.bot_turns t where t.id = p_turn_id;
  select b.* into strict bot from public.bots b where b.id = turn.bot_id;
  select message.* into card from public.bot_messages message
  where message.bot_id = bot.id and message.id = p_card_message_id
    and message.kind = 'card' and message.author = 'bot';
  if not found then
    return jsonb_build_object('status', 'refused', 'code', 'not_found');
  end if;
  if card.turn_id is distinct from p_turn_id
    or coalesce(card.payload->>'card', '') <> 'new_session'
    or coalesce(card.payload->>'action', '') <> 'create_session' then
    raise exception 'This card cannot start a session from this turn.' using errcode = '22023';
  end if;

  select message.* into prior from public.bot_messages message
  where message.bot_id = bot.id
    and message.request_id = (card.payload->>'resolution_request_id')::uuid;
  if found then
    return internal.bot_resolved_start_result(owner, card, prior);
  end if;

  factory_id := (card.payload->'factory'->>'id')::uuid;
  select f.* into factory from public.factories f
  where f.workspace_id = owner.workspace_id and f.id = factory_id;
  if factory.id is null or not internal.member_can_access_factory(factory.workspace_id, factory.id, owner.id) then
    result_code := 'not_found';
  elsif factory.status <> 'active' then
    result_code := 'factory_archived';
  else
    select revision.canonical_digest into digest
    from public.factory_definition_activations activation
    join public.factory_definition_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id) =
        (activation.workspace_id, activation.factory_id, activation.revision_id)
    where (activation.workspace_id, activation.factory_id) = (factory.workspace_id, factory.id)
    order by activation.activation_number desc
    limit 1;
    scope := card.payload->'expected'->>'scope';
    stored_digest := card.payload->'expected'->>'definition_digest';
    if digest is null and not factory.is_default then
      result_code := 'factory_definition_required';
    elsif scope = 'factory' and digest is distinct from stored_digest then
      result_code := 'session_options_changed';
    elsif scope = 'workspace_default' and digest is not null then
      result_code := 'session_options_changed';
    elsif scope is distinct from 'factory' and scope is distinct from 'workspace_default' then
      result_code := 'session_options_changed';
    end if;
  end if;

  prompt := card.payload->'input'->>'prompt';
  request_id := (card.payload->>'request_id')::uuid;
  title := nullif(card.payload->'input'->>'title', '');
  if title is null and p_title is not null then
    select l.* into limits from internal.bot_card_input_limits() l;
    problem := internal.bot_card_input_problem(p_title, limits.title, true);
    if problem is null then
      title := p_title;
    end if;
  end if;
  if title is null then
    title := internal.bot_session_title_from_prompt(prompt);
  end if;

  if scope = 'factory' then
    command_factory_id := factory.id;
    command_digest := stored_digest;
    repository_id := null;
  else
    command_factory_id := null;
    command_digest := null;
    repository_id := internal.bot_default_github_repository_id(owner.workspace_id);
  end if;
  request_hash := encode(sha256(convert_to(jsonb_build_object(
    'v', 1,
    'workspace_id', owner.workspace_id,
    'member_id', owner.id,
    'request_id', request_id,
    'factory_id', factory.id,
    'scope', scope,
    'digest', stored_digest,
    'prompt', prompt,
    'title', coalesce(card.payload->'input'->>'title', '')
  )::text, 'UTF8')), 'hex');

  -- Replay a session already created under this card's request id before
  -- counting the create-rate bound, so a retry is not refused as rate limited.
  if result_code is null then
    begin
      select found.session_id into existing_session_id
      from public.find_session_creation_command(
        owner.workspace_id, owner.id, request_id, request_hash, command_factory_id, null) found;
    exception
      when sqlstate 'P0005' then
        result_code := 'session_request_conflict';
      when others then
        existing_session_id := null;
    end;
  end if;

  if result_code is null and existing_session_id is null then
    select count(*)::integer into recent from public.sessions session
    where session.workspace_id = owner.workspace_id
      and session.creator_member_id = owner.id
      and session.created_at > clock_timestamp() - interval '1 minute';
    if recent >= 10 then
      result_code := 'rate_limited';
    end if;
  end if;

  if result_code is null and existing_session_id is null then
    provider := nullif(btrim(coalesce(p_provider, '')), '');
    model := nullif(btrim(coalesce(p_model, '')), '');
    if provider is null or model is null then
      select config.provider, config.model into provider, model
      from internal.bot_workspace_agent_config(owner.workspace_id) config;
      provider := coalesce(nullif(btrim(coalesce(p_provider, '')), ''), provider);
      model := coalesce(nullif(btrim(coalesce(p_model, '')), ''), model);
    end if;
    if provider is null or model is null then
      result_code := 'unready';
    end if;
  end if;

  if result_code is null and existing_session_id is null then
    -- The outer block undoes the created session when the card turns out to be
    -- resolved already.
    begin
      begin
        -- Names the origin of the request receipt this call writes. A failed
        -- create rolls the setting back with its subtransaction.
        perform set_config('wallie.session_origin', 'bot', true);
        select * into strict created from public.create_session_command_once(
          owner.workspace_id,
          owner.id,
          request_id,
          request_hash,
          command_digest,
          title,
          prompt,
          provider,
          model,
          '{}'::uuid[],
          null,
          null,
          repository_id,
          null,
          null,
          null,
          command_factory_id
        );
        perform set_config('wallie.session_origin', '', true);
        existing_session_id := created.session_id;
      exception
        when sqlstate 'P0003' then
          result_code := 'session_options_changed';
        when sqlstate 'PT422' then
          result_code := 'factory_definition_required';
        when sqlstate '42501' then
          result_code := 'forbidden';
        when sqlstate 'P0005' then
          result_code := 'session_request_conflict';
        when sqlstate 'P0002' then
          result_code := 'unready';
        when sqlstate 'PT409' then
          result_code := 'unready';
        when others then
          result_code := 'failed';
      end;
      if existing_session_id is not null then
        -- Create first (idempotent), then lock the bot and resolve, so this
        -- path does not invert create vs bot lock order. `resolve_bot_card`
        -- takes the same lock, so no resolution can land after this check. A
        -- confirmation that names this session is an earlier send of this call.
        perform 1 from public.bots b where b.id = turn.bot_id for no key update;
        perform 1 from public.bot_messages message
        where message.bot_id = turn.bot_id
          and message.request_id = (card.payload->>'resolution_request_id')::uuid
          and (message.payload->>'outcome', message.payload->>'session_number')
            is distinct from ('confirmed', created.session_number::text);
        if found then
          raise exception 'The card was resolved first.' using errcode = 'WB001';
        end if;
      end if;
    exception
      when sqlstate 'WB001' then
        existing_session_id := null;
    end;
  end if;

  select b.* into strict bot from public.bots b where b.id = turn.bot_id for no key update;
  perform 1 from public.bot_turns t
  where (t.id, t.attempt_id, t.lease_id) = (p_turn_id, p_attempt_id, p_lease_id)
    and t.status = 'running' and t.lease_expires_at > clock_timestamp()
  for share;
  if not found then
    raise exception 'Bot turn lease is no longer held.' using errcode = 'PT409';
  end if;

  select message.* into prior from public.bot_messages message
  where message.bot_id = bot.id
    and message.request_id = (card.payload->>'resolution_request_id')::uuid;
  if found then
    return internal.bot_resolved_start_result(owner, card, prior);
  end if;

  if existing_session_id is not null then
    started := internal.bot_card_started_session(owner, card);
    perform internal.resolve_bot_card_from_worker(
      bot, card, 'confirmed', null, (started->>'number')::integer, started->>'path');
    return jsonb_build_object('status', 'started', 'session', started,
      'factory', (card.payload->'factory') - 'id');
  end if;

  if result_code = 'session_request_conflict' then
    -- The member's Confirm created the session under this card's request id
    -- and their browser records the outcome.
    started := internal.bot_card_started_session(owner, card);
    if started is not null then
      return jsonb_build_object('status', 'started', 'session', started,
        'factory', (card.payload->'factory') - 'id');
    end if;
  end if;

  perform internal.resolve_bot_card_from_worker(
    bot, card, 'failed', coalesce(result_code, 'failed'), null, null);
  return jsonb_build_object(
    'status', 'refused',
    'code', coalesce(result_code, 'failed'),
    'reason', result_code
  );
end;
$$;

-- Only the worker's resolution of a card names the session it started, so the
-- sessions the bot already started can be told from ones a member confirmed.
alter table internal.factory_request_attribution disable trigger factory_request_attribution_immutable;
update internal.factory_request_attribution attribution set source = 'bot'
from public.bot_messages resolution
join public.bots bot on bot.id = resolution.bot_id
join public.bot_messages card
  on (card.bot_id, card.id::text) = (resolution.bot_id, resolution.payload->>'card_message_id')
join internal.session_mutation_receipts receipt
  on (receipt.workspace_id, receipt.actor_member_id, receipt.request_id::text) =
    (bot.workspace_id, bot.owner_member_id, card.payload->>'request_id')
where resolution.kind = 'notice' and resolution.author = 'system'
  and resolution.payload->>'code' = 'card_resolved' and resolution.payload->>'outcome' = 'confirmed'
  and resolution.payload ? 'session_number'
  and (attribution.creation_receipt_id, attribution.source) = (receipt.id, 'browser');
alter table internal.factory_request_attribution enable trigger factory_request_attribution_immutable;

-- Redefined so an event caused by an incident session, or by work delegated
-- from one, is refused like an event caused by an automation session.
create or replace function internal.factory_automation_causal_blocker(p_occurrence internal.factory_automation_occurrences) RETURNS text
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  github_delivery internal.github_automation_pr_deliveries;
  causal_root_id uuid;
  causal_root public.sessions;
  workflow_status text;
  delegation_policy jsonb;
  root_requirements jsonb;
  committed_budget record;
begin
  -- Keep the source fence through admission. The legacy webhook can queue a
  -- delayed occurrence before the connector session has a PR publication.
  if p_occurrence.source_namespace = 'github.pr' then
    select receipt.* into github_delivery from internal.github_automation_pr_deliveries receipt
    where (receipt.workspace_id, receipt.factory_id, receipt.repository_id::text, receipt.source_key, receipt.disposition) =
      (p_occurrence.workspace_id, p_occurrence.factory_id, p_occurrence.event->>'repositoryId',
        p_occurrence.source_key, 'accepted');
    if found then
      perform internal.lock_github_connector_thread(p_occurrence.factory_id, github_delivery.github_repository_id,
        'pull_request', github_delivery.pull_request_number, p_wait => false);
      if exists (
        select 1 from public.factory_connector_resources resource
        join public.session_conversation_sources source
          on (source.workspace_id, source.factory_id, source.provider, source.source_namespace) =
            (resource.workspace_id, resource.factory_id, 'github', resource.id::text)
        where (resource.workspace_id, resource.factory_id, resource.provider, resource.resource_kind, resource.external_resource_id) =
          (p_occurrence.workspace_id, p_occurrence.factory_id, 'github', 'repository', github_delivery.github_repository_id::text)
          and source.external_thread_id = 'pull_request:' || github_delivery.pull_request_id::text
      ) then
        return 'recursive_event';
      end if;
    end if;
  end if;
  if p_occurrence.causal_session_id is null then return null; end if;
  select coalesce(delegation.root_session_id, source.id) into causal_root_id
  from public.sessions source
  left join internal.factory_workflow_delegations delegation on
    (delegation.workspace_id, delegation.factory_id, delegation.child_session_id) =
    (source.workspace_id, source.factory_id, source.id)
  where (source.workspace_id, source.factory_id, source.id) =
    (p_occurrence.workspace_id, p_occurrence.factory_id, p_occurrence.causal_session_id)
    and (p_occurrence.event->>'kind' <> 'pull-request'
      or source.github_repository_id = (p_occurrence.event->>'repositoryId')::uuid);
  if not found then return 'invalid_cause'; end if;

  if exists (
    select 1 from internal.factory_automation_occurrences origin
    where origin.session_id in (causal_root_id, p_occurrence.causal_session_id)
      and (origin.workspace_id, origin.factory_id) = (p_occurrence.workspace_id, p_occurrence.factory_id)
  ) or exists (
    select 1 from internal.factory_monitoring_incidents origin
    where origin.session_id in (causal_root_id, p_occurrence.causal_session_id)
      and (origin.workspace_id, origin.factory_id) = (p_occurrence.workspace_id, p_occurrence.factory_id)
  ) then
    return 'recursive_event';
  end if;

  select * into causal_root from public.sessions root
  where (root.workspace_id, root.factory_id, root.id) = (p_occurrence.workspace_id, p_occurrence.factory_id, causal_root_id)
  for no key update nowait;
  if not found or causal_root.phase_status = 'rejected' then return 'invalid_cause'; end if;
  if internal.refresh_session_execution_exhaustion(causal_root_id, p_occurrence.workspace_id) is not null then
    return 'budget_exhausted';
  end if;

  select execution.workflow_json::jsonb->'delegationPolicy', execution.lifecycle_status
  into delegation_policy, workflow_status
  from internal.factory_workflow_executions execution
  where execution.root_session_id = causal_root_id
    and (execution.workspace_id, execution.factory_id) = (p_occurrence.workspace_id, p_occurrence.factory_id);
  if workflow_status = 'canceled' then return 'invalid_cause'; end if;
  if delegation_policy is not null then
    select requirements into root_requirements from public.execution_policy_revisions
    where (workspace_id, id) = (p_occurrence.workspace_id, causal_root.execution_policy_revision_id);
    select * into committed_budget from internal.factory_workflow_attempt_budget(causal_root_id, delegation_policy);
    if committed_budget.attempts >= (delegation_policy->>'maxAttempts')::integer
      or committed_budget.tokens >= least((root_requirements->>'maxTotalTokens')::bigint,
        (delegation_policy->>'maxTotalTokens')::bigint)
      or committed_budget.spend_usd >= least((root_requirements->>'maxCostUsd')::numeric,
        (delegation_policy->>'maxCostUsd')::numeric) then
      return 'budget_exhausted';
    end if;
  end if;
  return null;
end;
$$;

-- An automation session is a link in the chain, not its start: follow the event
-- that started it. The first incident of a chain can still open.
create or replace function internal.factory_monitoring_cause_allowed(p_workspace_id uuid, p_factory_id uuid, p_source_session_id uuid) returns boolean
    language sql stable
    set search_path to ''
    as $$
  with recursive cause(session_id) as (
    select p_source_session_id
    union
    select earlier.session_id from cause
    cross join lateral (
      select delegation.root_session_id as session_id from internal.factory_workflow_delegations delegation
      where (delegation.workspace_id, delegation.factory_id, delegation.child_session_id) =
        (p_workspace_id, p_factory_id, cause.session_id)
      union all
      select occurrence.causal_session_id from internal.factory_automation_occurrences occurrence
      where (occurrence.workspace_id, occurrence.factory_id, occurrence.session_id) =
        (p_workspace_id, p_factory_id, cause.session_id) and occurrence.causal_session_id is not null
    ) earlier
  )
  select not exists (
    select 1 from internal.factory_monitoring_incidents incident
    join cause on cause.session_id = incident.session_id
    where (incident.workspace_id, incident.factory_id) = (p_workspace_id, p_factory_id)
  )
$$;
