-- Migration: pr_observation_and_merge_settlement
--
-- 1. `internal.finish_session_pr_observation`: a closed or merged observation
--    opens the pending review only when it is for the session's current PR epoch.
--    An event on a predecessor PR still settles that epoch's own operations.
-- 2. `public.claim_session_pr_merge_requests`: a request whose lease expired past
--    its deadline fails with `merge_outcome_unknown` instead of an earlier code.
-- 3. `internal.settle_pr_merge_requests_for_epoch`: an observed merge also settles
--    the epoch's newest request when it failed without learning GitHub's answer.
--
-- 4. `internal.fail_session_pr_sync`: a claim that armed PR creation but sent no
--    request gives the attempt back even after it lost its authority. Otherwise a
--    pause at that moment would stop PR creation for good.
--
-- Signatures, security, search_path, grants and lock order are unchanged.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION internal.finish_session_pr_observation(p_observation_id uuid, p_pr_url text, p_pr_state text, p_is_draft boolean, p_pr_head_sha text, p_pr_updated_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare identity record; epoch public.session_pr_epochs;
begin
  perform internal.assert_checkpoint_publication_service();
  select id,session_id into identity from public.session_pr_epochs where observation_id=p_observation_id;
  if not found or p_observation_id is null then return false; end if;
  perform 1 from public.sessions where id=identity.session_id for no key update;
  if not found then return false; end if;
  perform 1 from public.session_pr_sync where session_id=identity.session_id for update;
  select * into epoch from public.session_pr_epochs where id=identity.id for update;
  if epoch.observation_id is distinct from p_observation_id then return false; end if;
  if p_pr_url is distinct from epoch.pr_url or p_pr_state is null or p_pr_state not in ('open','closed','merged')
    or p_is_draft is null or p_pr_updated_at is null or not isfinite(p_pr_updated_at)
    or (p_pr_head_sha is not null and p_pr_head_sha !~ '^[a-f0-9]{40}$')
    or (p_pr_state='open' and p_pr_head_sha is null) then
    raise exception 'Invalid canonical PR snapshot.' using errcode='22023';
  end if;
  if p_pr_updated_at<epoch.pr_updated_at or (epoch.pr_state='merged' and p_pr_state<>'merged')
    or (epoch.pr_state='closed' and p_pr_state='open') then return false; end if;
  update public.session_pr_epochs set pr_state=p_pr_state,is_draft=p_is_draft,pr_updated_at=p_pr_updated_at,
    pr_head_sha=p_pr_head_sha,observation_id=null where id=epoch.id;
  update public.session_pull_requests set pull_request_state=p_pr_state,is_draft=p_is_draft,github_updated_at=p_pr_updated_at
    where session_id=epoch.session_id and workspace_id=epoch.workspace_id and branch_name=epoch.branch_name
      and pull_request_number=epoch.pr_number;
  update public.session_pr_sync set observed_pr_head_sha=p_pr_head_sha,
    status=case when p_pr_state in ('closed','merged') then 'successor_required' else 'pending' end,
    last_error_code=case when p_pr_state in ('closed','merged') then 'successor_required' else 'pr_observation_changed' end,
    next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
    where session_id=epoch.session_id and current_epoch_id=epoch.id;
  if p_pr_state in ('closed','merged') then
    perform 1 from public.session_pr_operations where epoch_id=epoch.id and status in ('pending','claimed') order by id for update;
    update public.session_pr_operations set status='terminal',claim_id=null,lease_expires_at=null,last_error_code='successor_required'
      where epoch_id=epoch.id and status in ('pending','claimed');
    -- Only the current epoch's PR gates the review. A predecessor's event must not
    -- open a version whose successor PR does not exist yet.
    if exists (select 1 from public.session_pr_sync
      where session_id=epoch.session_id and current_epoch_id=epoch.id) then
      perform internal.promote_session_pending_review(epoch.session_id);
    end if;
  end if;
  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.claim_session_pr_merge_requests(p_limit integer DEFAULT 5, p_session_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  candidate record;
  target public.session_pr_merge_requests;
  owner public.sessions;
  sync public.session_pr_sync;
  epoch public.session_pr_epochs;
  head_sha text;
  repository public.github_repositories;
  installation public.github_installations;
  token uuid;
  claims jsonb := '[]'::jsonb;
  batch integer := least(greatest(coalesce(p_limit, 5), 1), 20);
  now_at timestamptz := clock_timestamp();
begin
  perform internal.assert_checkpoint_publication_service();
  for candidate in
    select r.id, r.session_id from public.session_pr_merge_requests r
    where (p_session_id is null or r.session_id = p_session_id)
      and ((r.status in ('pending', 'blocked') and r.next_attempt_at <= now_at)
        or (r.status = 'claimed' and r.lease_expires_at <= now_at))
    order by r.next_attempt_at, r.id limit batch * 4
  loop
    exit when jsonb_array_length(claims) >= batch;
    -- Session first, then the request: the order approval and reopening use.
    select * into owner from public.sessions where id = candidate.session_id for share skip locked;
    if not found then continue; end if;
    select * into target from public.session_pr_merge_requests where id = candidate.id for update skip locked;
    if not found or not ((target.status in ('pending', 'blocked') and target.next_attempt_at <= now_at)
        or (target.status = 'claimed' and target.lease_expires_at <= now_at)) then
      continue;
    end if;
    if owner.phase_status <> 'approved' then
      update public.session_pr_merge_requests set status = 'superseded', last_error_code = 'session_reopened',
        claim_token = null, lease_expires_at = null, settled_at = now_at, updated_at = now_at where id = target.id;
      continue;
    end if;
    select c.output_sha into head_sha from public.session_git_heads h
    join public.session_git_checkpoints c on c.run_id = h.checkpoint_run_id and c.session_id = h.session_id
    where h.session_id = owner.id;
    if head_sha is distinct from target.expected_head_sha then
      update public.session_pr_merge_requests set status = 'superseded', last_error_code = 'head_changed',
        claim_token = null, lease_expires_at = null, settled_at = now_at, updated_at = now_at where id = target.id;
      continue;
    end if;
    select * into sync from public.session_pr_sync where session_id = owner.id;
    select * into epoch from public.session_pr_epochs where id = target.epoch_id;
    if epoch.pr_state = 'merged' then
      update public.session_pr_merge_requests set status = 'merged', claim_token = null, lease_expires_at = null,
        settled_at = now_at, updated_at = now_at where id = target.id;
      continue;
    end if;
    if sync.current_epoch_id is distinct from target.epoch_id or epoch.pr_state = 'closed'
       or epoch.pr_number is distinct from target.pr_number then
      update public.session_pr_merge_requests set status = 'superseded',
        last_error_code = case when epoch.pr_state = 'closed' then 'pr_closed' else 'pr_epoch_changed' end,
        claim_token = null, lease_expires_at = null, settled_at = now_at, updated_at = now_at where id = target.id;
      continue;
    end if;
    -- A request that already spent an attempt is not tried again past its
    -- deadline; one that never ran (the worker was down) gets one attempt.
    -- An expired lease means the last attempt may have merged without an answer.
    if now_at > target.deadline_at and target.attempt_count > 0 then
      update public.session_pr_merge_requests set status = 'failed',
        last_error_code = case when target.status = 'claimed' then 'merge_outcome_unknown'
          else coalesce(target.last_error_code, 'merge_deadline_exceeded') end,
        claim_token = null, lease_expires_at = null, settled_at = now_at, updated_at = now_at where id = target.id;
      continue;
    end if;
    -- The canonical PR is still being synchronized to the reviewed head: wait.
    if epoch.pr_head_sha is distinct from target.expected_head_sha and sync.status in ('pending', 'error') then
      if now_at > target.deadline_at then
        update public.session_pr_merge_requests set status = 'failed', last_error_code = 'pr_sync_pending',
          claim_token = null, lease_expires_at = null, settled_at = now_at, updated_at = now_at where id = target.id;
      else
        update public.session_pr_merge_requests set status = 'blocked', last_error_code = 'pr_sync_pending',
          claim_token = null, lease_expires_at = null,
          next_attempt_at = least(now_at + interval '1 minute', target.deadline_at), updated_at = now_at
        where id = target.id;
      end if;
      continue;
    end if;
    select * into repository from public.github_repositories
    where id = epoch.repository_id and workspace_id = owner.workspace_id;
    select * into installation from public.github_installations
    where id = repository.github_installation_id and workspace_id = owner.workspace_id;
    if repository.id is null or installation.id is null or repository.repo_id is distinct from epoch.github_repository_id then
      update public.session_pr_merge_requests set status = 'failed', last_error_code = 'github_repository_unavailable',
        claim_token = null, lease_expires_at = null, settled_at = now_at, updated_at = now_at where id = target.id;
      continue;
    end if;
    token := gen_random_uuid();
    update public.session_pr_merge_requests set status = 'claimed', claim_token = token,
      lease_expires_at = now_at + interval '3 minutes', attempt_count = target.attempt_count + 1,
      updated_at = now_at
    where id = target.id;
    claims := claims || jsonb_build_array(jsonb_build_object(
      'id', target.id, 'claimToken', token, 'sessionId', owner.id, 'workspaceId', owner.workspace_id,
      'epochId', epoch.id, 'repositoryId', repository.id, 'repositoryFullName', epoch.repository_full_name,
      'githubRepositoryId', epoch.github_repository_id, 'branchName', epoch.branch_name,
      'baseBranch', epoch.base_branch, 'prNumber', target.pr_number, 'prUrl', epoch.pr_url,
      'expectedHeadSha', target.expected_head_sha, 'mergeMethod', target.merge_method,
      'attempt', target.attempt_count + 1, 'deadlineAt', target.deadline_at));
  end loop;
  return claims;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.settle_pr_merge_requests_for_epoch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  update public.session_pr_merge_requests set
    status = case when new.pr_state = 'merged' then 'merged' else 'superseded' end,
    last_error_code = case when new.pr_state = 'merged' then last_error_code else 'pr_closed' end,
    settled_at = clock_timestamp(), updated_at = clock_timestamp()
  where epoch_id = new.id and status in ('pending', 'claimed', 'blocked');
  -- A request can reach its deadline without learning whether its merge landed.
  -- An observed merge of the reviewed head answers that; every other failure stands.
  if new.pr_state = 'merged' then
    update public.session_pr_merge_requests request set status = 'merged', last_error_code = null,
      settled_at = clock_timestamp(), updated_at = clock_timestamp()
    where request.epoch_id = new.id and request.status = 'failed'
      and request.last_error_code in ('merge_outcome_unknown', 'github_unavailable')
      -- GitHub may stop reporting the head, and an unknown head proves nothing.
      and new.pr_head_sha = request.expected_head_sha
      and not exists (select 1 from public.session_pr_merge_requests newer
        where newer.epoch_id = request.epoch_id
          and (newer.created_at, newer.id) > (request.created_at, request.id));
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.fail_session_pr_sync(p_operation_id uuid, p_claim_id uuid, p_error_code text, p_is_conflict boolean DEFAULT false, p_retry_creation_safe boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare operation public.session_pr_operations; sync public.session_pr_sync; terminal boolean;
begin
  operation:=internal.lock_session_pr_operation(p_operation_id);
  -- Only the claim that armed creation knows that it sent nothing, so its own
  -- identity is enough here. Everything below still needs a live claim.
  if p_retry_creation_safe and p_error_code='pr_creation_rejected' and operation.id is not null
    and p_claim_id is not null and operation.claim_id is not distinct from p_claim_id then
    update public.session_pr_epochs set create_attempted=false where id=operation.epoch_id and pr_number is null and pr_state is null;
  end if;
  if operation.id is null or operation.status<>'claimed' or operation.claim_id is distinct from p_claim_id
    or p_claim_id is null or operation.lease_expires_at<=clock_timestamp()
    or not internal.assert_session_pr_sync_claim(p_operation_id,p_claim_id) then return false; end if;
  if p_error_code is null or p_error_code !~ '^[a-z][a-z0-9_]{0,63}$' then
    raise exception 'A safe canonical PR error code is required.' using errcode='22023';
  end if;
  select * into sync from public.session_pr_sync where session_id=operation.session_id;
  terminal := p_is_conflict or p_error_code in ('pr_creation_uncertain','repository_unavailable','legacy_pr_cutover_required')
    or operation.attempt_count >= 5
    or (sync.pending_review_since is not null and clock_timestamp() - sync.pending_review_since >= interval '5 minutes');
  update public.session_pr_operations set status=case when p_is_conflict then 'conflict' else 'pending' end,
    claim_id=null,lease_expires_at=null,last_error_code=p_error_code,
    next_attempt_at=clock_timestamp()+make_interval(secs=>least(300,5*power(2,least(attempt_count,6)))::integer)
    where id=operation.id;
  update public.session_pr_sync set status=case when p_is_conflict then 'conflict' else 'error' end,last_error_code=p_error_code,
    next_attempt_at=clock_timestamp()+make_interval(secs=>least(300,5*power(2,least(operation.attempt_count,6)))::integer),
    updated_at=clock_timestamp() where session_id=operation.session_id;
  if terminal and operation.target_generation = sync.target_generation then
    perform internal.promote_session_pending_review(operation.session_id);
  end if;
  return true;
end;
$function$;
