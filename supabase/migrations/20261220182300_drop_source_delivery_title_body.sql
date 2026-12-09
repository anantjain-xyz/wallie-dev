-- Migration: drop_source_delivery_title_body
set local lock_timeout = '5s';

-- Drop the unused title and body columns of public.session_source_deliveries.
--
-- Both columns date from the retired per-attempt delivery queue, which opened
-- the pull request from them. Since that queue was dropped in
-- 20261220182000_drop_retired_source_delivery_queue, nothing reads them: no
-- function, view, policy, index, trigger or publication names them, and the
-- TypeScript readers either select other columns or ignore them. body was a
-- copy of the artifact markdown, which session_checkpoint_publications and
-- session_artifacts already keep; title was "<stage name>: <session title>".
-- Together they are most of the table's size.
--
-- What this migration does
-- 1. Adds internal.prepare_session_source_delivery with eight arguments, the
--    previous body without p_title and p_body, and drops the ten-argument
--    version. Owner, SECURITY INVOKER, volatility, empty search_path, comment
--    and grants (service_role only) are unchanged.
-- 2. Adds public.prepare_run_source_and_checkpoint_publication: the previous
--    public.prepare_session_source_and_checkpoint_publication without p_title
--    and p_body, calling the eight-argument source preparation. Volatility,
--    SECURITY INVOKER, empty search_path, owner and grants (service_role only)
--    match the previous RPC. It has a new name, not an overload, so PostgREST
--    never has to choose between two signatures that share named arguments.
-- 3. Replaces public.prepare_session_source_and_checkpoint_publication, with
--    the same signature and grants, by a wrapper that ignores p_title and
--    p_body and calls the new RPC. It exists only for workers deployed before
--    this migration and is dropped in a follow-up once none runs.
-- 4. Drops the title and body columns with their single-column checks
--    session_source_deliveries_title_check and
--    session_source_deliveries_body_check. No other constraint, index,
--    trigger or view names them.
--
-- Deploy order does not matter. Migrations and the Cloudflare worker deploy
-- independently after merge:
-- - A worker deployed before this migration keeps calling the old RPC name
--   with p_title and p_body. Before the migration it records them as before;
--   after it the wrapper accepts and ignores them, with the same signature,
--   so PostgREST resolves the call even from a stale schema cache.
-- - A worker deployed with this migration calls the new RPC. If the new RPC
--   is not in PostgREST's schema cache yet (PGRST202: the migration has not
--   applied, or the cache has not reloaded), that worker retries the old name
--   with empty title and body, which both the previous and the replaced RPC
--   accept. PGRST202 means no function ran, so the retry cannot double-apply.
-- The recorded source row, publication intent and token usage are the same
-- either way; only the two dropped columns differ.
--
-- Effect on production data: no row is deleted and no other value changes.
-- The two columns disappear from every row. Dropping a column only marks it
-- dropped in the catalog: Postgres reclaims the space when rows are rewritten,
-- for example by VACUUM FULL public.session_source_deliveries, which cannot
-- run inside this migration's transaction. The migration takes a brief
-- ACCESS EXCLUSIVE lock on session_source_deliveries (lock_timeout 5s; it
-- fails fast and can be retried).
--
-- Re-running this migration is a no-op: functions use CREATE OR REPLACE,
-- drops use IF EXISTS, and grants and comments are re-applied unchanged.

-- 1. Source preparation without title and body. Previous body from
-- 20261105135108_checkpoint_lifecycle_handoff, moved to internal by
-- 20261220182000, with only p_title and p_body removed.
create or replace function internal.prepare_session_source_delivery(p_run_id uuid, p_repository_id uuid,
  p_base_branch text, p_base_sha text, p_head_sha text, p_checkpoint_path text, p_bundle_sha256 text,
  p_bundle_base64 text)
returns boolean language plpgsql set search_path to '' as $function$
declare s public.sessions%rowtype; r public.agent_runs%rowtype; j public.agent_jobs%rowtype;
  repository public.github_repositories%rowtype; pinned public.session_job_git_inputs%rowtype;
  installation bigint; prior public.session_source_deliveries%rowtype; decoded bytea;
begin
  select owner.* into s from public.sessions owner join public.agent_runs candidate on candidate.session_id=owner.id
    where candidate.id=p_run_id for no key update of owner;
  if not found then return false; end if;
  select job.* into j from public.agent_jobs job join public.agent_runs candidate on candidate.agent_job_id=job.id
    where candidate.id=p_run_id for update of job;
  if not found or j.status not in ('started','running') or j.workspace_id<>s.workspace_id
    or s.archived_at is not null or s.phase_status<>'in_progress' or j.stage_id is distinct from s.current_stage_id then return false; end if;
  select * into r from public.agent_runs where id=p_run_id for update;
  if not found or r.status<>'running' or r.agent_job_id is distinct from j.id
    or j.attempt_count is distinct from r.attempt_count or r.session_id<>s.id or r.workspace_id<>s.workspace_id
    or r.stage_id is distinct from j.stage_id or r.branch_name is null then return false; end if;
  perform internal.assert_workspace_accepts_work(r.workspace_id);
  select * into pinned from public.session_job_git_inputs where job_id=j.id;
  if not found or pinned.pinned_run_id is null or pinned.pinned_attempt_count is null
    or pinned.repository_id is distinct from p_repository_id or pinned.base_branch is distinct from p_base_branch
    or pinned.input_sha is distinct from p_base_sha then
    raise exception 'Source does not match the pinned Git input.' using errcode='23514';
  end if;
  select * into repository from public.github_repositories where id=p_repository_id and workspace_id=r.workspace_id;
  if not found or repository.full_name<>pinned.repository_full_name
    or (s.github_repository_id is not null and s.github_repository_id<>p_repository_id) then
    raise exception 'Source repository is not in the workspace.' using errcode='23514';
  end if;
  select installation_id into installation from public.github_installations
    where id=repository.github_installation_id and workspace_id=r.workspace_id and not suspended;
  if installation is null then raise exception 'Source installation is unavailable.' using errcode='23514'; end if;
  if p_base_sha<>p_head_sha then
    if nullif(p_bundle_base64,'') is not null then
      decoded:=decode(p_bundle_base64,'base64');
      if octet_length(decoded)>4194304 or encode(extensions.digest(decoded,'sha256'),'hex') is distinct from p_bundle_sha256 then
        raise exception 'Invalid source checkpoint.' using errcode='23514';
      end if;
    elsif not exists(select 1 from storage.objects where bucket_id='session-source-checkpoints' and name=p_checkpoint_path) then
      raise exception 'Source checkpoint is not durable.' using errcode='23514';
    end if;
  end if;
  insert into public.session_source_deliveries(run_id,workspace_id,session_id,job_id,attempt_count,repository_id,
    installation_id,repository_full_name,branch_name,base_branch,base_sha,head_sha,checkpoint_path,bundle_sha256,bundle_base64)
  values(r.id,r.workspace_id,r.session_id,j.id,r.attempt_count,repository.id,installation,repository.full_name,
    r.branch_name,p_base_branch,p_base_sha,p_head_sha,nullif(p_checkpoint_path,''),nullif(p_bundle_sha256,''),nullif(p_bundle_base64,''))
  on conflict(run_id) do nothing;
  select * into prior from public.session_source_deliveries where run_id=r.id;
  if prior.head_sha=p_head_sha and prior.base_sha=p_base_sha and prior.repository_id=p_repository_id
    and prior.base_branch=p_base_branch and prior.branch_name=r.branch_name
    and prior.bundle_sha256 is not distinct from nullif(p_bundle_sha256,'') then
    update public.agent_runs set source_recovery_required=false where id=r.id;
    return true;
  end if;
  return false;
end;
$function$;

revoke all on function internal.prepare_session_source_delivery(uuid, uuid, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function internal.prepare_session_source_delivery(uuid, uuid, text, text, text, text, text, text)
  to service_role;
comment on function internal.prepare_session_source_delivery(uuid, uuid, text, text, text, text, text, text) is
  'Records the durable source of a running attempt. Called by public.prepare_run_source_and_checkpoint_publication; not exposed through the Data API.';

-- 2. The publication RPC without title and body. Previous body from
-- 20261220182000_drop_retired_source_delivery_queue, with only p_title and
-- p_body removed from its signature and its source preparation call.
create or replace function public.prepare_run_source_and_checkpoint_publication(p_run_id uuid, p_repository_id uuid,
  p_base_branch text, p_base_sha text, p_head_sha text, p_checkpoint_path text,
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
    p_checkpoint_path,p_bundle_sha256,p_bundle_base64) then return false; end if;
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

revoke all on function public.prepare_run_source_and_checkpoint_publication(uuid, uuid, text, text, text, text, text, text,
  integer, text, timestamp with time zone, bigint, bigint) from public, anon, authenticated;
grant execute on function public.prepare_run_source_and_checkpoint_publication(uuid, uuid, text, text, text, text, text, text,
  integer, text, timestamp with time zone, bigint, bigint) to service_role;
comment on function public.prepare_run_source_and_checkpoint_publication(uuid, uuid, text, text, text, text, text, text,
  integer, text, timestamp with time zone, bigint, bigint) is
  'Records the durable source, complete artifact intent and token usage of a running attempt in one transaction. Service workers only.';

-- 3. Legacy wrapper for workers deployed before this migration. Signature,
-- volatility, SECURITY INVOKER, search_path, owner and grants are unchanged
-- (CREATE OR REPLACE keeps the existing grants). Drop it in a follow-up once
-- no such worker runs.
create or replace function public.prepare_session_source_and_checkpoint_publication(p_run_id uuid, p_repository_id uuid,
  p_base_branch text, p_base_sha text, p_head_sha text, p_title text, p_body text, p_checkpoint_path text,
  p_bundle_sha256 text, p_bundle_base64 text, p_expected_artifact_version integer, p_artifact_md text,
  p_deadline_at timestamp with time zone default null::timestamp with time zone, p_input_tokens bigint default null::bigint,
  p_output_tokens bigint default null::bigint)
returns boolean language plpgsql set search_path to '' as $function$
begin
  -- p_title and p_body are accepted for older workers and ignored.
  return public.prepare_run_source_and_checkpoint_publication(p_run_id,p_repository_id,p_base_branch,p_base_sha,
    p_head_sha,p_checkpoint_path,p_bundle_sha256,p_bundle_base64,p_expected_artifact_version,p_artifact_md,
    p_deadline_at,p_input_tokens,p_output_tokens);
end;
$function$;

comment on function public.prepare_session_source_and_checkpoint_publication(uuid, uuid, text, text, text, text, text, text,
  text, text, integer, text, timestamp with time zone, bigint, bigint) is
  'Deprecated: kept only for workers deployed before 20261220182300_drop_source_delivery_title_body. Ignores p_title and p_body and calls public.prepare_run_source_and_checkpoint_publication. Drop in a follow-up.';

-- 1 (continued). Nothing calls the ten-argument source preparation any more.
drop function if exists internal.prepare_session_source_delivery(uuid, uuid, text, text, text, text, text, text, text, text);

-- 4. The unused columns, with their single-column checks.
alter table public.session_source_deliveries
  drop constraint if exists session_source_deliveries_title_check,
  drop constraint if exists session_source_deliveries_body_check,
  drop column if exists title,
  drop column if exists body;
