-- Migration: factory_run_retention
--
-- Run retention limits (transcripts, validation evidence, historical context)
-- move from one row per workspace to one row per factory, so factories with
-- different data sensitivity can keep run content for different periods.
--
-- 1. `public.factory_run_retention` stores the three limits per
--    (workspace_id, factory_id). A factory without a row keeps everything
--    indefinitely, exactly as a workspace without a `workspace_run_retention`
--    row did; new factories therefore start with "keep indefinitely".
-- 2. Backfill: every existing factory (active or archived) receives its
--    workspace's current limits, so nothing is deleted sooner or kept longer
--    on deploy. The export-revocation trigger is attached only after the
--    backfill so copying unchanged limits does not expire existing exports.
-- 3. Enforcement (`mark_expired_workspace_run_content`,
--    `mark_expired_visual_proofs`), the export snapshot's source deadlines,
--    and the benchmark transcript-expiry readout resolve each run's limits
--    through its session's factory. A run is only ever matched against the
--    policy row of its own session's factory; a run whose session or factory
--    cannot be resolved matches no policy and is kept. Every existing safety
--    rule (terminal runs only, required evidence kept until the session is
--    archived, current context revisions kept, existing withholdings kept)
--    is unchanged.
-- 4. `public.workspace_run_retention` stays in place (forward-only) but is no
--    longer read or written. `save_workspace_run_retention` is retired: it
--    now refuses with PT409 so a still-deployed old Settings page asks the
--    editor to reload instead of saving limits that nothing enforces. A later
--    contract migration can drop both once no deployed caller remains.

set lock_timeout = '5s';

-- ---------------------------------------------------------------- storage

create table public.factory_run_retention (
  workspace_id uuid not null,
  factory_id uuid not null,
  transcript_days integer,
  evidence_days integer,
  context_days integer,
  updated_at timestamptz not null default clock_timestamp(),
  last_swept_at timestamptz,
  constraint factory_run_retention_pkey primary key (workspace_id, factory_id),
  constraint factory_run_retention_factory_fkey foreign key (workspace_id, factory_id)
    references public.factories (workspace_id, id) on delete cascade,
  constraint factory_run_retention_transcript_days_check
    check (transcript_days >= 1 and transcript_days <= 3650),
  constraint factory_run_retention_evidence_days_check
    check (evidence_days >= 1 and evidence_days <= 3650),
  constraint factory_run_retention_context_days_check
    check (context_days >= 1 and context_days <= 3650)
);

comment on table public.factory_run_retention is
  'Per-factory run retention limits in whole days (null keeps that content indefinitely). A factory without a row keeps everything indefinitely.';

create index factory_run_retention_due_idx on public.factory_run_retention
  (last_swept_at nulls first, workspace_id, factory_id)
  where transcript_days is not null or evidence_days is not null or context_days is not null;

alter table public.factory_run_retention enable row level security;
revoke all on table public.factory_run_retention from public, anon, authenticated, service_role;
grant select on table public.factory_run_retention to authenticated;
grant select, insert, update on table public.factory_run_retention to service_role;

create policy factory_run_retention_read on public.factory_run_retention
  for select to authenticated
  using (internal.can_access_factory(workspace_id, factory_id));

-- ---------------------------------------------------------------- backfill

-- Copy each workspace's limits to every factory in it. The trigger below is
-- created afterwards, so this copy does not expire existing exports.
insert into public.factory_run_retention (
  workspace_id, factory_id, transcript_days, evidence_days, context_days, updated_at, last_swept_at
)
select factory.workspace_id, factory.id, policy.transcript_days, policy.evidence_days,
  policy.context_days, policy.updated_at, policy.last_swept_at
from public.workspace_run_retention policy
join public.factories factory on factory.workspace_id = policy.workspace_id
on conflict (workspace_id, factory_id) do nothing;

-- Shortening (or first setting) a factory's transcript or evidence limit
-- expires the workspace's running and completed exports, as before. Exports
-- are workspace-wide and can contain any factory's runs.
create trigger revoke_exports_on_stricter_retention
  after insert or update of transcript_days, evidence_days on public.factory_run_retention
  for each row execute function internal.revoke_run_exports_for_retention_policy();

-- ---------------------------------------------------------------- save

create function public.save_factory_run_retention(
  p_workspace_id uuid,
  p_factory_id uuid,
  p_actor_user_id uuid,
  p_expected_limits jsonb,
  p_confirm_shortening boolean,
  p_transcript_days integer default null,
  p_evidence_days integer default null,
  p_context_days integer default null
) returns public.factory_run_retention
  language plpgsql
  set search_path to ''
as $$
declare
  saved public.factory_run_retention;
begin
  -- The workspace row is the retention fence shared with the sweep, export
  -- snapshots and workspace deletion.
  perform 1 from public.workspaces w
    where w.id = p_workspace_id and w.deletion_requested_at is null for no key update;
  if not found then raise exception 'Workspace is unavailable.' using errcode = 'P0002'; end if;
  perform 1 from public.workspace_members m
    where m.workspace_id = p_workspace_id and m.user_id = p_actor_user_id and m.kind = 'human'
      and m.is_active and m.role in ('owner', 'admin') for share;
  if not found then raise exception 'Workspace administrator access is required.' using errcode = '42501'; end if;
  -- Archived factories keep their saved limits; restore one before editing it.
  perform 1 from public.factories f
    where (f.workspace_id, f.id) = (p_workspace_id, p_factory_id) and f.status = 'active';
  if not found then raise exception 'Factory is unavailable.' using errcode = 'P0002'; end if;

  select * into saved from public.factory_run_retention
    where (workspace_id, factory_id) = (p_workspace_id, p_factory_id);
  if p_expected_limits is distinct from jsonb_build_object(
    'transcriptDays', saved.transcript_days,
    'evidenceDays', saved.evidence_days,
    'contextDays', saved.context_days
  ) then
    raise exception 'Retention limits changed.' using errcode = 'PT409';
  end if;
  if p_confirm_shortening is not true and (
    (p_transcript_days is not null and (saved.transcript_days is null or p_transcript_days < saved.transcript_days))
    or (p_evidence_days is not null and (saved.evidence_days is null or p_evidence_days < saved.evidence_days))
    or (p_context_days is not null and (saved.context_days is null or p_context_days < saved.context_days))
  ) then
    raise exception 'Shorter retention limits require confirmation.' using errcode = 'PT422';
  end if;

  if saved.factory_id is not null and
    (saved.transcript_days, saved.evidence_days, saved.context_days)
      is not distinct from (p_transcript_days, p_evidence_days, p_context_days) then
    return saved;
  end if;

  insert into public.factory_run_retention (workspace_id, factory_id, transcript_days, evidence_days, context_days)
  values (p_workspace_id, p_factory_id, p_transcript_days, p_evidence_days, p_context_days)
  on conflict (workspace_id, factory_id) do update
  set transcript_days = excluded.transcript_days, evidence_days = excluded.evidence_days,
    context_days = excluded.context_days,
    updated_at = clock_timestamp(), last_swept_at = null
  returning * into strict saved;
  return saved;
end;
$$;

comment on function public.save_factory_run_retention(uuid, uuid, uuid, jsonb, boolean, integer, integer, integer) is
  'Service-only: save one active factory''s run retention limits for a workspace owner or admin, against the expected current limits. Shortening requires confirmation.';

revoke all on function public.save_factory_run_retention(uuid, uuid, uuid, jsonb, boolean, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.save_factory_run_retention(uuid, uuid, uuid, jsonb, boolean, integer, integer, integer)
  to service_role;

-- Retired: limits are per factory now. A still-deployed old Settings page
-- maps PT409 to "reload the saved limits" instead of saving an unenforced row.
create or replace function public.save_workspace_run_retention(
  p_workspace_id uuid,
  p_actor_user_id uuid,
  p_expected_limits jsonb,
  p_confirm_shortening boolean,
  p_transcript_days integer default null,
  p_evidence_days integer default null,
  p_context_days integer default null
) returns public.workspace_run_retention
  language plpgsql
  set search_path to ''
as $$
begin
  raise exception 'Run retention is saved per factory.' using errcode = 'PT409';
end;
$$;

-- ---------------------------------------------------------------- sweep

create function internal.purge_factory_retained_context(
  target_workspace uuid,
  target_factory uuid,
  cutoff timestamptz,
  item_limit integer
) returns void
  language plpgsql
  set search_path to ''
as $$
begin
  with due as materialized (
    select revision.id
    from public.factory_context_source_revisions revision
    join public.factory_context_sources source on
      (source.workspace_id, source.factory_id, source.id) =
      (revision.workspace_id, revision.factory_id, revision.source_id)
    where (revision.workspace_id, revision.factory_id) = (target_workspace, target_factory)
      and revision.content_purged_at is null
      and revision.created_at <= cutoff and source.current_revision_id is distinct from revision.id
    order by revision.created_at, revision.id
    limit item_limit
    for update of revision skip locked
  )
  update public.factory_context_source_revisions revision
  set content = null, content_purged_at = clock_timestamp()
  from due where revision.id = due.id;

  with due as materialized (
    select candidate.run_id
    from internal.factory_run_memory_proposals candidate
    join public.agent_runs run on (run.id, run.workspace_id, run.session_id, run.attempt_count) =
      (candidate.run_id, candidate.workspace_id, candidate.session_id, candidate.attempt_count)
    join public.sessions owner on (owner.id, owner.workspace_id) = (run.session_id, run.workspace_id)
    where (candidate.workspace_id, candidate.factory_id) = (target_workspace, target_factory)
      and owner.factory_id = target_factory
      and candidate.created_at <= cutoff
      and run.status in ('success', 'error', 'canceled')
    order by candidate.created_at, candidate.run_id
    limit item_limit
    for update of candidate skip locked
  )
  delete from internal.factory_run_memory_proposals candidate
  using due where candidate.run_id = due.run_id;
end;
$$;

revoke all on function internal.purge_factory_retained_context(uuid, uuid, timestamptz, integer) from public, anon, authenticated;

-- The workspace-wide variant would purge every factory with one limit. Its only
-- caller is the sweep replaced below in this transaction, and no role but its
-- owner can execute it, so no deployed client can depend on it.
-- squawk-ignore ban-drop-function
drop function internal.purge_factory_retained_context(uuid, timestamptz, integer);

create or replace function public.mark_expired_workspace_run_content(
  p_workspace_limit integer default 4,
  p_item_limit integer default 25
) returns table(transcripts_expired integer, evidence_expired integer)
  language plpgsql
  security definer
  set search_path to ''
as $$
declare
  target record;
  policy public.factory_run_retention;
  item_limit integer := least(greatest(coalesce(p_item_limit, 25), 1), 100);
  sweep_time timestamptz := statement_timestamp();
  transcript_cutoff timestamptz;
  evidence_cutoff timestamptz;
  changed integer;
begin
  transcripts_expired := 0;
  evidence_expired := 0;

  -- p_workspace_limit bounds the factory policies swept per call.
  for target in
    select settings.workspace_id, settings.factory_id from public.factory_run_retention settings
    join public.workspaces w on w.id = settings.workspace_id
    where (settings.transcript_days is not null or settings.evidence_days is not null or settings.context_days is not null)
      and w.deletion_requested_at is null
    order by settings.last_swept_at asc nulls first, settings.workspace_id, settings.factory_id
    limit least(greatest(coalesce(p_workspace_limit, 4), 1), 10)
    for no key update of w skip locked
  loop
    -- Take the workspace lock before reading policy or changing availability.
    -- Settings, export snapshots and workspace deletion use this same fence.
    select * into strict policy from public.factory_run_retention
      where (workspace_id, factory_id) = (target.workspace_id, target.factory_id);

    -- Every query below matches runs only through a session in this exact
    -- factory. A run whose session or factory cannot be resolved is kept.
    if policy.transcript_days is not null then
      transcript_cutoff := sweep_time - internal.run_retention_duration(policy.transcript_days);
      insert into public.agent_run_transcript_expirations(run_id, workspace_id)
      select r.id, r.workspace_id from public.agent_runs r
      join public.sessions s on (s.id, s.workspace_id) = (r.session_id, r.workspace_id)
      where r.workspace_id = policy.workspace_id and s.factory_id = policy.factory_id
        and r.status in ('success', 'error', 'canceled')
        and coalesce(r.finished_at, r.updated_at) <= transcript_cutoff
        and not exists (select 1 from public.agent_run_transcript_expirations expiry where expiry.run_id = r.id)
        and exists (
          select 1 from public.agent_run_events e
          where (e.agent_run_id, e.workspace_id, e.attempt_count) = (r.id, policy.workspace_id, r.attempt_count)
        )
      order by coalesce(r.finished_at, r.updated_at), r.id
      limit item_limit for update of r skip locked
      on conflict (run_id) do nothing;
      get diagnostics changed = row_count;
      transcripts_expired := transcripts_expired + changed;
    end if;

    if policy.evidence_days is not null then
      evidence_cutoff := sweep_time - internal.run_retention_duration(policy.evidence_days);
      insert into public.session_validation_asset_withholdings(asset_id, state)
      select a.id, 'expired' from public.agent_runs r
      join public.session_validation_evidence e
        on (e.run_id, e.workspace_id, e.session_id, e.job_id, e.attempt_count) =
           (r.id, r.workspace_id, r.session_id, r.agent_job_id, r.attempt_count)
      join public.session_validation_assets a
        on (a.run_id, a.workspace_id, a.session_id) = (e.run_id, e.workspace_id, e.session_id)
      join public.sessions s on (s.id, s.workspace_id) = (r.session_id, r.workspace_id)
      where r.workspace_id = policy.workspace_id and s.factory_id = policy.factory_id
        and r.status in ('success', 'error', 'canceled')
        and coalesce(r.finished_at, r.updated_at) <= evidence_cutoff
        and e.created_at <= evidence_cutoff
        and (not a.required or s.archived_at is not null)
        and not exists (select 1 from public.session_validation_asset_withholdings x where x.asset_id = a.id)
      order by coalesce(r.finished_at, r.updated_at), r.id, a.id
      limit item_limit for share of s skip locked
      on conflict (asset_id) do nothing;
      get diagnostics changed = row_count;
      evidence_expired := evidence_expired + changed;

      insert into public.session_browser_asset_withholdings(asset_id, state)
      select asset.id, 'expired' from public.agent_runs run
      join public.session_validation_plans plan
        on (plan.run_id, plan.workspace_id, plan.session_id, plan.job_id, plan.attempt_count) =
          (run.id, run.workspace_id, run.session_id, run.agent_job_id, run.attempt_count)
      join public.session_browser_verification_receipts receipt
        on (receipt.run_id, receipt.workspace_id, receipt.session_id) = (plan.run_id, plan.workspace_id, plan.session_id)
      join public.session_browser_verification_assets asset
        on (asset.run_id, asset.workspace_id, asset.session_id) = (receipt.run_id, receipt.workspace_id, receipt.session_id)
      join public.sessions owner on (owner.id, owner.workspace_id) = (run.session_id, run.workspace_id)
      where run.workspace_id = policy.workspace_id and owner.factory_id = policy.factory_id
        and run.status in ('success', 'error', 'canceled')
        and coalesce(run.finished_at, run.updated_at) <= evidence_cutoff
        and receipt.created_at <= evidence_cutoff
        and (not asset.required or owner.archived_at is not null)
        and not exists(select 1 from public.session_browser_asset_withholdings x where x.asset_id = asset.id)
      order by coalesce(run.finished_at, run.updated_at), run.id, asset.id
      limit item_limit for share of owner skip locked
      on conflict (asset_id) do nothing;
      get diagnostics changed = row_count;
      evidence_expired := evidence_expired + changed;
    end if;

    if policy.context_days is not null then
      perform internal.purge_factory_retained_context(
        policy.workspace_id, policy.factory_id,
        sweep_time - internal.run_retention_duration(policy.context_days), item_limit
      );
    end if;

    update public.factory_run_retention set last_swept_at = sweep_time
      where (workspace_id, factory_id) = (policy.workspace_id, policy.factory_id);
  end loop;

  return next;
end;
$$;

create or replace function public.mark_expired_visual_proofs(
  p_workspace_limit integer default 4,
  p_item_limit integer default 25
) returns integer
  language plpgsql
  security definer
  set search_path to ''
as $$
declare
  target record;
  policy public.factory_run_retention;
  item_limit integer := least(greatest(coalesce(p_item_limit, 25), 1), 100);
  sweep_time timestamptz := statement_timestamp();
  evidence_cutoff timestamptz;
  total integer := 0;
  changed integer;
begin
  -- p_workspace_limit bounds the factory policies swept per call.
  for target in
    select settings.workspace_id, settings.factory_id from public.factory_run_retention settings
    join public.workspaces w on w.id = settings.workspace_id
    where settings.evidence_days is not null and w.deletion_requested_at is null
    order by settings.last_swept_at asc nulls first, settings.workspace_id, settings.factory_id
    limit least(greatest(coalesce(p_workspace_limit, 4), 1), 10)
    for no key update of w skip locked
  loop
    select * into strict policy from public.factory_run_retention
      where (workspace_id, factory_id) = (target.workspace_id, target.factory_id);
    evidence_cutoff := sweep_time - internal.run_retention_duration(policy.evidence_days);
    insert into public.session_visual_proof_withholdings(asset_id, state)
    select asset.id, 'expired' from public.agent_runs run
    join public.session_validation_evidence evidence
      on (evidence.run_id, evidence.workspace_id, evidence.session_id) =
        (run.id, run.workspace_id, run.session_id)
    join public.session_visual_proof_assets asset
      on (asset.run_id, asset.workspace_id, asset.session_id) =
        (evidence.run_id, evidence.workspace_id, evidence.session_id)
    join public.sessions owner on (owner.id, owner.workspace_id) = (run.session_id, run.workspace_id)
    where run.workspace_id = policy.workspace_id and owner.factory_id = policy.factory_id
      and run.status in ('success', 'error', 'canceled')
      and coalesce(run.finished_at, run.updated_at) <= evidence_cutoff
      and evidence.created_at <= evidence_cutoff
      -- Like text reports: optional proofs follow the retention window, while
      -- proofs a delivery policy may depend on wait for the session archive.
      and (not asset.required or owner.archived_at is not null)
      and not exists (select 1 from public.session_visual_proof_withholdings existing
        where existing.asset_id = asset.id)
    order by coalesce(run.finished_at, run.updated_at), run.id, asset.id
    limit item_limit for share of owner skip locked
    on conflict (asset_id) do nothing;
    get diagnostics changed = row_count;
    total := total + changed;
  end loop;
  return total;
end;
$$;

-- ---------------------------------------------------------------- readers

-- Benchmark evidence predicts transcript expiry from the run's own factory.
create or replace function internal.factory_benchmark_evidence_transcript_expired_at(run public.agent_runs)
  returns timestamptz
  language sql
  stable
  set search_path to ''
as $$
  select coalesce(expired.expired_at, case when run.status in ('success','error','canceled') and
    coalesce(run.finished_at,run.updated_at) <= statement_timestamp() - internal.run_retention_duration(policy.transcript_days)
    then coalesce(run.finished_at,run.updated_at) + internal.run_retention_duration(policy.transcript_days) end)
  from (values (run.workspace_id, run.session_id)) scoped(workspace_id, session_id)
  left join public.sessions owner on (owner.id, owner.workspace_id) = (scoped.session_id, scoped.workspace_id)
  left join public.factory_run_retention policy
    on (policy.workspace_id, policy.factory_id) = (owner.workspace_id, owner.factory_id)
  left join public.agent_run_transcript_expirations expired on (expired.workspace_id,expired.run_id) = (run.workspace_id,run.id);
$$;

-- The export snapshot is unchanged except that each run's limits come from
-- its session's factory (the `policy` join).
create or replace function internal.snapshot_run_export(p_job public.run_exports) RETURNS TABLE(item_count bigint, source_expires_at timestamp with time zone, snapshot_visibility pg_snapshot)
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  with runs as materialized (
    select r.id, r.session_id, s.number as session_number, left(s.title, 200) as session_title,
      r.agent_job_id, r.attempt_count, r.stage_id, left(r.stage_slug, 128) as stage_slug,
      left(r.stage_name, 128) as stage_name, left(r.model_provider, 64) as model_provider,
      left(r.model_name, 128) as model_name, r.status, r.created_at, r.started_at,
      r.finished_at, r.last_activity_at, r.input_tokens, r.output_tokens, r.total_cost_usd,
      r.token_provenance, r.cost_provenance, r.usage_finalized_at,
      coalesce(expiry.expired_at, transcript_deadline.expired_at) as expired_at,
      s.archived_at as session_archived_at, policy.evidence_days,
      case when r.status in ('success', 'error', 'canceled') then coalesce(r.finished_at, r.updated_at)
        else p_job.snapshot_at end as terminal_at,
      case when r.status in ('success', 'error', 'canceled') then coalesce(r.finished_at, r.updated_at)
        else p_job.snapshot_at end + internal.run_retention_duration(policy.transcript_days) as transcript_cutoff
    from public.agent_runs r
    join public.sessions s on (s.id, s.workspace_id) = (r.session_id, r.workspace_id)
    left join public.agent_run_transcript_expirations expiry
      on (expiry.run_id, expiry.workspace_id) = (r.id, r.workspace_id)
    left join public.factory_run_retention policy
      on (policy.workspace_id, policy.factory_id) = (s.workspace_id, s.factory_id)
    left join lateral (
      select coalesce(r.finished_at, r.updated_at) + internal.run_retention_duration(policy.transcript_days) as expired_at
      where expiry.run_id is null and policy.transcript_days is not null
        and r.status in ('success', 'error', 'canceled')
        and coalesce(r.finished_at, r.updated_at) <= p_job.snapshot_at - internal.run_retention_duration(policy.transcript_days)
        and exists (
          select 1 from public.agent_run_events o
          where (o.agent_run_id, o.workspace_id, o.attempt_count) = (r.id, r.workspace_id, r.attempt_count)
        )
    ) transcript_deadline on true
    where r.workspace_id = p_job.workspace_id
      and s.execution_purpose = 'production'
      and not exists (select 1 from public.session_retained_content_erasures erasure
        where (erasure.workspace_id, erasure.session_id) = (r.workspace_id, r.session_id))
  ),
  events as materialized (
    select e.agent_run_id, e.attempt_count, e.sequence, e.causation_sequence, e.kind,
      e.schema_version, e.truncated, e.created_at,
      case when e.kind = 'capture_end' then e.payload->>'status' end as capture_status,
      lag(e.sequence, 1, 0) over (partition by e.agent_run_id order by e.sequence) as previous_sequence
    from runs r join public.agent_run_events e
      on (e.agent_run_id, e.attempt_count) = (r.id, r.attempt_count)
    where e.workspace_id = p_job.workspace_id and r.expired_at is null
  ),
  capture_ends as (
    select distinct on (agent_run_id) agent_run_id, capture_status
    from events where kind = 'capture_end' order by agent_run_id, sequence desc
  ),
  diagnostics as materialized (
    select m.id, m.agent_run_id, r.attempt_count, m.kind, m.created_at,
      case when octet_length(m.message_md) > 1048576 then 'inaccessible' else 'available' end as state
    from runs r join public.agent_run_messages m on m.agent_run_id = r.id
    where m.workspace_id = p_job.workspace_id
      and m.kind in ('run_failure', 'worker_error', 'worker_progress', 'worker_completion')
  ),
  checkpoints as materialized (
    select c.run_id, c.session_id, c.artifact_id, c.attempt_count, c.repository_id,
      c.initial_base_sha, c.input_sha, c.output_sha, c.output_kind, c.bundle_sha256, c.created_at
    from runs r join public.session_git_checkpoints c
      on (c.run_id, c.session_id, c.job_id, c.attempt_count) =
         (r.id, r.session_id, r.agent_job_id, r.attempt_count)
    where c.workspace_id = p_job.workspace_id
  ),
  receipts as materialized (
    select e.run_id, e.session_id, e.job_id, e.attempt_count, e.repository_id, e.commit_sha,
      e.validation_tree_sha, e.created_at, r.session_archived_at, r.evidence_days, r.terminal_at, r.status
    from runs r join public.session_validation_evidence e
      on (e.run_id, e.session_id, e.job_id, e.attempt_count) =
         (r.id, r.session_id, r.agent_job_id, r.attempt_count)
    where e.workspace_id = p_job.workspace_id
  ),
  stage_artifacts as (
    select a.id, a.session_id, c.run_id, c.attempt_count, a.stage_id, a.stage_slug, a.version,
      a.created_at, markdown.body
    from public.session_artifacts a
    join public.sessions s on (s.id, s.workspace_id) = (a.session_id, a.workspace_id)
    left join checkpoints c on (c.artifact_id, c.session_id) = (a.id, a.session_id)
    cross join lateral (
      select case when jsonb_typeof(a.artifact_json) = 'string' then a.artifact_json #>> '{}' end as body
    ) markdown
    where a.workspace_id = p_job.workspace_id
      and s.execution_purpose = 'production'
      and not exists (select 1 from public.session_retained_content_erasures erasure
        where (erasure.workspace_id, erasure.session_id) = (a.workspace_id, a.session_id))
  ),
  validation_assets as materialized (
    select a.id, a.run_id, a.session_id, a.kind, a.evidence_key, a.required, a.sha256,
      a.size_bytes, a.content_type, e.attempt_count, e.commit_sha, e.validation_tree_sha,
      a.required and e.session_archived_at is null as requires_archive,
      greatest(e.created_at, e.terminal_at) + internal.run_retention_duration(e.evidence_days) as age_deadline,
      coalesce(w.state, case when e.evidence_days is not null and (not a.required or e.session_archived_at is not null)
        and e.status in ('success', 'error', 'canceled')
        and greatest(e.created_at, e.terminal_at) <= p_job.snapshot_at - internal.run_retention_duration(e.evidence_days)
        then 'expired' else 'recorded' end) as state
    from receipts e join public.session_validation_assets a
      on (a.run_id, a.session_id) = (e.run_id, e.session_id)
    left join public.session_validation_asset_withholdings w on w.asset_id = a.id
    where a.workspace_id = p_job.workspace_id
  ),
  entries as (
    select 1 as rank, 'run' as kind, r.id as source_id, r.id as run_id, r.attempt_count,
      null::integer as event_sequence, 'available' as state,
      to_jsonb(r) - '{id,expired_at,session_archived_at,evidence_days,terminal_at,transcript_cutoff}'::text[] as metadata
    from runs r

    union all
    select 2, 'event', md5('agent_run_event:' || e.agent_run_id::text || ':' ||
      e.attempt_count::text || ':' || e.sequence::text)::uuid,
      e.agent_run_id, e.attempt_count, e.sequence,
      case when e.kind = 'capture_gap' then 'gap' else 'available' end,
      to_jsonb(e) - 'agent_run_id' - 'previous_sequence' - 'capture_status'
    from events e

    union all
    select 3, 'run_diagnostic', d.id, d.agent_run_id, d.attempt_count, null, d.state,
      jsonb_strip_nulls(jsonb_build_object('kind', d.kind, 'created_at', d.created_at,
        'reason', case when d.state = 'inaccessible' then 'diagnostic_exceeds_limit' end))
    from diagnostics d

    union all
    select 4, 'capture_gap', r.id, r.id, r.attempt_count, null,
      case when r.expired_at is not null then 'expired' else 'gap' end,
      jsonb_strip_nulls(jsonb_build_object('expired_at', r.expired_at, 'reason', case
        when r.expired_at is not null then 'retention_expired'
        when ce.capture_status = 'interrupted' then 'capture_interrupted'
        when exists(select 1 from events e where e.agent_run_id = r.id) then 'capture_end_missing'
        else 'no_retained_transcript' end))
    from runs r left join capture_ends ce on ce.agent_run_id = r.id
    where r.expired_at is not null or ce.capture_status is distinct from 'complete'

    union all
    select 4, 'capture_gap',
      md5('agent_run_export_gap:' || e.agent_run_id::text || ':' || e.attempt_count::text ||
        ':' || e.sequence::text)::uuid,
      e.agent_run_id, e.attempt_count, e.sequence, 'gap',
      jsonb_build_object('reason', 'missing_event_sequences', 'first_sequence', e.previous_sequence + 1,
        'last_sequence', e.sequence - 1)
    from events e where e.sequence > e.previous_sequence + 1

    union all
    select 5, 'stage_markdown', a.id, a.run_id, a.attempt_count, null,
      case when octet_length(a.body) <= 1048576 then 'available' else 'inaccessible' end,
      jsonb_strip_nulls(jsonb_build_object('session_id', a.session_id, 'stage_id', a.stage_id,
        'stage_slug', left(a.stage_slug, 128), 'version', a.version, 'created_at', a.created_at,
        'content_type', 'text/markdown', 'size_bytes', octet_length(a.body),
        'sha256', case when octet_length(a.body) <= 1048576
          then encode(sha256(convert_to(a.body, 'UTF8')), 'hex') end,
        'provenance', case when a.run_id is null then 'legacy_unlinked' else 'accepted_checkpoint' end,
        'reason', case when a.body is null then 'unsupported_markdown_encoding'
          when octet_length(a.body) > 1048576 then 'markdown_exceeds_limit' end))
    from stage_artifacts a

    union all
    select 6, 'checkpoint', c.run_id, c.run_id, c.attempt_count, null, 'metadata_only',
      to_jsonb(c) - 'run_id' || jsonb_build_object('reason', 'private_source_checkpoint')
    from checkpoints c

    union all
    select 7, 'validation_receipt', e.run_id, e.run_id, e.attempt_count, null, 'available',
      to_jsonb(e) - '{run_id,session_archived_at,evidence_days,terminal_at,status}'::text[]
    from receipts e

    union all
    select 8, 'validation_asset', a.id, a.run_id, a.attempt_count, null, a.state,
      jsonb_build_object('session_id', a.session_id, 'kind', a.kind, 'key', a.evidence_key,
        'required', a.required, 'sha256', a.sha256, 'size_bytes', a.size_bytes,
        'content_type', a.content_type, 'validation_commit_sha', a.commit_sha,
        'validation_tree_sha', a.validation_tree_sha)
    from validation_assets a
  ),
  roster as (
    insert into internal.run_export_entries(
      export_id, ordinal, record_kind, record_id, run_id, attempt_count, event_sequence, availability, metadata
    )
    select p_job.id, row_number() over (order by x.rank, x.run_id, x.event_sequence, x.source_id),
      x.kind, x.source_id, x.run_id, x.attempt_count, x.event_sequence, x.state, x.metadata
    from entries x
    returning 1
  ),
  archive_deadlines as (
    insert into internal.run_export_archive_deadlines(export_id, session_id, age_deadline)
    select p_job.id, a.session_id, min(a.age_deadline) from validation_assets a
    where a.state = 'recorded' and a.requires_archive and a.age_deadline is not null
    group by a.session_id
  )
  select (select count(*) from roster), least(
    (select min(a.age_deadline) from validation_assets a where a.state = 'recorded' and not a.requires_archive),
    (select min(r.transcript_cutoff) from runs r
      where exists(select 1 from events e where e.agent_run_id = r.id))
  ), pg_current_snapshot() into item_count, source_expires_at, snapshot_visibility;
  return next;
end;
$$;
