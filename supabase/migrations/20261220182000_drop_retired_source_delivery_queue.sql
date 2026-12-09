-- Migration: drop_retired_source_delivery_queue
set local lock_timeout = '5s';

-- Drop the legacy per-attempt source delivery queue retired by
-- 20261220171700_retire_legacy_source_delivery.
--
-- public.session_source_deliveries stays the durable source record of every
-- attempt (bundle, fallback bytes, checkpoint_path, base/head SHA, repository,
-- branch). Checkpoint publication, recovery, cleanup and Git lineage keep
-- reading it, and session_checkpoint_publications and session_git_checkpoints
-- keep referencing it. None of that changes here.
--
-- What this migration does
-- 1. Drops the four public queue stubs kept for one release:
--    claim_session_source_delivery, assert_session_source_delivery_claim,
--    finish_session_source_delivery and finish_session_source_delivery_with_ref.
--    No released worker calls them any more.
-- 2. Drops the guard_delivered_git_ref trigger and its function, which only
--    kept the retired delivered_ref receipt immutable.
-- 3. Replaces session_source_deliveries_check without its
--    `status = 'delivered'` branch: a changed source must keep a digest and
--    either its durable checkpoint object or its fallback bytes. The
--    accepted-source guard already stopped a `delivered` status from clearing
--    them in 20261220171700.
-- 4. Drops the inert queue columns status, delivery_attempt_count,
--    next_attempt_at, claim_id, lease_expires_at, last_error_code,
--    delivered_at and delivered_ref, with their defaults and their
--    session_source_deliveries_status_check and
--    session_source_deliveries_delivered_ref_check constraints. No function,
--    view, policy, index, trigger or publication reads them.
-- 5. Moves prepare_session_source_delivery into the internal schema, so the
--    Data API no longer exposes it to service_role. Its only production caller
--    is public.prepare_session_source_and_checkpoint_publication, which now
--    calls internal.prepare_session_source_delivery; that body is otherwise
--    unchanged. The moved function keeps its body, owner, SECURITY INVOKER,
--    search_path and grants. service_role keeps EXECUTE because the
--    publication RPC runs as its caller.
--
-- Effect on production data: no row value changes and no row is deleted. The
-- dropped columns held only defaults there (every row `superseded`, never
-- attempted, claimed or delivered), and every row satisfies the new check.
--
-- Re-running this migration is a no-op: drops use IF EXISTS, the move runs
-- only while the public function exists, the publication RPC is replaced with
-- the same definition, and the check is dropped and re-added unchanged.

-- 1. Retired queue stubs.
drop function if exists public.claim_session_source_delivery();
drop function if exists public.assert_session_source_delivery_claim(uuid, uuid);
drop function if exists public.finish_session_source_delivery(uuid, uuid, boolean);
drop function if exists public.finish_session_source_delivery_with_ref(uuid, uuid, text);

-- 2. Delivered ref immutability guard.
drop trigger if exists guard_delivered_git_ref on public.session_source_deliveries;
drop function if exists internal.guard_delivered_git_ref();

-- 3. Source durability check without the retired `delivered` branch. It must
-- be replaced before `status` is dropped: dropping a column silently drops a
-- multi-column check that names it. The table is already locked ACCESS
-- EXCLUSIVE by this transaction, so NOT VALID + VALIDATE would gain nothing;
-- the check is validated as it is added.
alter table public.session_source_deliveries drop constraint if exists session_source_deliveries_check;
alter table public.session_source_deliveries add constraint session_source_deliveries_check
  check (base_sha = head_sha or (bundle_sha256 is not null and (checkpoint_path is not null or bundle_base64 is not null)));

-- 4. Inert queue columns, with their constraints and defaults.
alter table public.session_source_deliveries
  drop constraint if exists session_source_deliveries_status_check,
  drop constraint if exists session_source_deliveries_delivered_ref_check,
  drop column if exists status,
  drop column if exists delivery_attempt_count,
  drop column if exists next_attempt_at,
  drop column if exists claim_id,
  drop column if exists lease_expires_at,
  drop column if exists last_error_code,
  drop column if exists delivered_at,
  drop column if exists delivered_ref;

-- 5. Source preparation leaves the Data API.
do $$
begin
  if to_regprocedure('public.prepare_session_source_delivery(uuid,uuid,text,text,text,text,text,text,text,text)') is not null then
    alter function public.prepare_session_source_delivery(uuid, uuid, text, text, text, text, text, text, text, text)
      set schema internal;
  end if;
end;
$$;

revoke all on function internal.prepare_session_source_delivery(uuid, uuid, text, text, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function internal.prepare_session_source_delivery(uuid, uuid, text, text, text, text, text, text, text, text)
  to service_role;

comment on function internal.prepare_session_source_delivery(uuid, uuid, text, text, text, text, text, text, text, text) is
  'Records the durable source of a running attempt. Called by public.prepare_session_source_and_checkpoint_publication; not exposed through the Data API.';

-- The previous definition with only the source preparation call moved to
-- internal. Signature, volatility, SECURITY INVOKER, search_path, owner and
-- grants are unchanged.
create or replace function public.prepare_session_source_and_checkpoint_publication(p_run_id uuid, p_repository_id uuid,
  p_base_branch text, p_base_sha text, p_head_sha text, p_title text, p_body text, p_checkpoint_path text,
  p_bundle_sha256 text, p_bundle_base64 text, p_expected_artifact_version integer, p_artifact_md text,
  p_deadline_at timestamp with time zone default null::timestamp with time zone, p_input_tokens bigint default null::bigint,
  p_output_tokens bigint default null::bigint)
returns boolean language plpgsql set search_path to '' as $function$
declare owner_session public.sessions%rowtype; owned_job public.agent_jobs%rowtype; owned_run public.agent_runs%rowtype;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_input_tokens<0 or p_output_tokens<0 then
    raise exception 'Token usage must not be negative.' using errcode='23514';
  end if;
  -- Take the complete lifecycle chain before either preparation API can
  -- mutate a run or intent. This order also holds when a legacy implementation
  -- of source preparation is still installed during a rolling deployment.
  select s.* into owner_session from public.sessions s join public.agent_runs observed_run
    on observed_run.session_id=s.id and observed_run.workspace_id=s.workspace_id
    where observed_run.id=p_run_id for no key update of s;
  if not found then return false; end if;
  select j.* into owned_job from public.agent_jobs j join public.agent_runs observed_run on observed_run.agent_job_id=j.id
    where observed_run.id=p_run_id and j.session_id=owner_session.id and j.workspace_id=owner_session.workspace_id
    for update of j;
  if not found then return false; end if;
  select * into owned_run from public.agent_runs where id=p_run_id and agent_job_id=owned_job.id
    and session_id=owner_session.id and workspace_id=owner_session.workspace_id for update;
  if not found or owned_run.attempt_count is distinct from owned_job.attempt_count
    or owned_run.status<>'running' or owned_job.status not in ('started','running')
    or owned_run.stage_id is distinct from owned_job.stage_id or owned_job.stage_id is distinct from owner_session.current_stage_id
    or owner_session.archived_at is not null or owner_session.phase_status<>'in_progress' then return false; end if;
  if not internal.prepare_session_source_delivery(p_run_id,p_repository_id,p_base_branch,p_base_sha,p_head_sha,
    p_title,p_body,p_checkpoint_path,p_bundle_sha256,p_bundle_base64) then return false; end if;
  if not internal.prepare_session_checkpoint_publication(p_run_id,p_expected_artifact_version,p_artifact_md,p_deadline_at) then
    raise exception 'Checkpoint publication intent could not be prepared.' using errcode='23514';
  end if;
  -- Save usage before remote work or a pending return. A maintenance worker
  -- may perform adoption later without the original processor's memory.
  update public.agent_runs set input_tokens=coalesce(p_input_tokens,input_tokens),
    output_tokens=coalesce(p_output_tokens,output_tokens)
    where id=owned_run.id and workspace_id=owner_session.workspace_id and session_id=owner_session.id
      and agent_job_id=owned_job.id and attempt_count=owned_job.attempt_count and status='running';
  if not found then
    raise exception 'Checkpoint preparation lost execution ownership.' using errcode='23514';
  end if;
  return true;
end;
$function$;
