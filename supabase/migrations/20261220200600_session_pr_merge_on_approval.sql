-- Migration: session_pr_merge_on_approval
--
-- Approving the final selected stage of a code session squash-merges its
-- canonical pull request.
--
-- 1. `public.pipeline_merge_on_approval_settings` is a live, per-pipeline
--    opt-out (like `pipeline_review_ready_settings`). A missing row means ON,
--    so existing workspaces and pipelines merge on approval without a
--    backfill. `public.save_pipeline_merge_on_approval` is called by the
--    signed-in manager through RLS (actor = auth.uid()), so the settings
--    route needs no service-role client.
-- 2. `public.session_pr_merge_requests` is a durable outbox, read-only for
--    session members. `internal.approve_session_stage` inserts one row in the
--    approval transaction, right after the approval receipt, so every approval
--    path (dashboard, Slack, plan auto-approval, and any later caller of
--    approve_session_stage) enqueues identically. A row is inserted only when
--    the approval left the session `approved` on the approved stage (the final
--    selected stage), the session is production work, its resolved delivery
--    policy is not `analysis`, the pipeline setting is on, the factory has no
--    Linear landing stage (agent landing keeps owning the merge), the current
--    canonical PR epoch is open with a PR number, and the reviewed checkpoint
--    is the session head. `expected_head_sha` is that checkpoint's commit; the
--    worker always sends it as the merge `sha`, so GitHub refuses to merge any
--    other head.
-- 3. A request is superseded when its session leaves `approved` (Linear
--    Rework, or any other reopening), and settled when its PR epoch closes or
--    merges. These are triggers, so apply_linear_session_transition,
--    reject_session_stage and the PR observation RPCs keep their bodies.
-- 4. Service-only leased RPCs drain the outbox: claim (3-minute lease),
--    begin (re-checks the session right before the merge call) and finish
--    (merged, blocked/retry with backoff until a 24-hour deadline, failed,
--    superseded, released). A claimed request whose lease expired is claimed
--    again, and a merge that already happened is settled from GitHub's state,
--    so a lost response never merges twice.
--
-- Session state is unchanged: the session stays `approved` whatever happens
-- to the merge, and no agent job or run is created. The TLA+ session model is
-- unaffected: approval keeps its guards, locks, and job/run/gate effects; the
-- new insert touches only the outbox.

set lock_timeout = '5s';

-- ------------------------------------------------------------------ setting

create table public.pipeline_merge_on_approval_settings (
  pipeline_id uuid not null,
  workspace_id uuid not null,
  merge_on_approval boolean not null,
  revision bigint not null default 1,
  updated_by uuid not null,
  updated_at timestamptz not null default clock_timestamp(),
  constraint pipeline_merge_on_approval_settings_pkey primary key (pipeline_id),
  constraint pipeline_merge_on_approval_settings_pipeline_id_fkey foreign key (pipeline_id)
    references public.pipelines (id) on delete cascade,
  constraint pipeline_merge_on_approval_settings_workspace_id_fkey foreign key (workspace_id)
    references public.workspaces (id) on delete cascade,
  constraint pipeline_merge_on_approval_settings_revision_check check (revision > 0)
);

comment on table public.pipeline_merge_on_approval_settings is
  'Live per-pipeline opt-out of merging the canonical PR when the final stage is approved. A missing row means on.';

create index pipeline_merge_on_approval_settings_workspace_idx
  on public.pipeline_merge_on_approval_settings (workspace_id);

alter table public.pipeline_merge_on_approval_settings enable row level security;

create policy pipeline_merge_on_approval_settings_read on public.pipeline_merge_on_approval_settings
  for select to authenticated
  using (workspace_id in (select internal.current_user_workspace_ids()));

revoke all on table public.pipeline_merge_on_approval_settings from public, anon, authenticated;
grant select on table public.pipeline_merge_on_approval_settings to authenticated;
grant select on table public.pipeline_merge_on_approval_settings to service_role;

create function internal.pipeline_merges_on_approval(p_pipeline_id uuid) returns boolean
  language sql stable
  set search_path to ''
as $$
  select coalesce((select setting.merge_on_approval from public.pipeline_merge_on_approval_settings setting
    where setting.pipeline_id = p_pipeline_id), true);
$$;

revoke all on function internal.pipeline_merges_on_approval(uuid) from public;
grant execute on function internal.pipeline_merges_on_approval(uuid) to service_role;

create function public.save_pipeline_merge_on_approval(p_workspace_id uuid, p_pipeline_id uuid,
  p_expected_revision bigint, p_merge_on_approval boolean) returns bigint
  language plpgsql security definer
  set search_path to ''
as $$
declare actor uuid := auth.uid(); existing public.pipeline_merge_on_approval_settings; saved_revision bigint;
begin
  if actor is null then
    raise exception 'Active workspace manager required.' using errcode = '42501';
  end if;
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  -- The pipeline -> member lock order of save_pipeline_review_ready_settings.
  perform 1 from public.pipelines p where p.id = p_pipeline_id and p.workspace_id = p_workspace_id for update;
  if not found then
    raise exception 'Merge setting pipeline is unavailable.' using errcode = '42501';
  end if;
  perform 1 from public.workspace_members m where m.workspace_id = p_workspace_id and m.user_id = actor
    and m.kind = 'human' and m.is_active and m.role in ('owner', 'admin') for share;
  if not found then
    raise exception 'Active workspace manager required.' using errcode = '42501';
  end if;
  if p_merge_on_approval is null then
    raise exception 'Invalid merge setting.' using errcode = '22023';
  end if;
  select * into existing from public.pipeline_merge_on_approval_settings where pipeline_id = p_pipeline_id;
  if p_expected_revision is null or p_expected_revision <> coalesce(existing.revision, 0) then
    -- Semantic optimistic-concurrency conflict, not a retryable serialization failure.
    raise exception 'Merge setting changed. Reload before saving.' using errcode = 'PT409';
  end if;
  insert into public.pipeline_merge_on_approval_settings as setting
    (pipeline_id, workspace_id, merge_on_approval, revision, updated_by, updated_at)
  values (p_pipeline_id, p_workspace_id, p_merge_on_approval, 1, actor, clock_timestamp())
  on conflict (pipeline_id) do update set merge_on_approval = excluded.merge_on_approval,
    revision = setting.revision + 1, updated_by = excluded.updated_by, updated_at = excluded.updated_at
  returning setting.revision into saved_revision;
  return saved_revision;
end;
$$;

revoke all on function public.save_pipeline_merge_on_approval(uuid, uuid, bigint, boolean) from public, anon;
grant execute on function public.save_pipeline_merge_on_approval(uuid, uuid, bigint, boolean) to authenticated;

-- ------------------------------------------------------------------ outbox

create table public.session_pr_merge_requests (
  id uuid not null default gen_random_uuid(),
  workspace_id uuid not null,
  session_id uuid not null,
  epoch_id uuid not null,
  approval_receipt_id uuid not null,
  pr_number integer not null,
  expected_head_sha text not null,
  merge_method text not null default 'squash',
  status text not null default 'pending',
  claim_token uuid,
  lease_expires_at timestamptz,
  attempt_count integer not null default 0,
  next_attempt_at timestamptz not null default clock_timestamp(),
  deadline_at timestamptz not null,
  last_error_code text,
  merge_commit_sha text,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  settled_at timestamptz,
  constraint session_pr_merge_requests_pkey primary key (id),
  constraint session_pr_merge_requests_receipt_key unique (approval_receipt_id),
  constraint session_pr_merge_requests_workspace_id_fkey foreign key (workspace_id)
    references public.workspaces (id) on delete cascade,
  constraint session_pr_merge_requests_session_id_fkey foreign key (session_id)
    references public.sessions (id) on delete cascade,
  constraint session_pr_merge_requests_epoch_id_fkey foreign key (epoch_id)
    references public.session_pr_epochs (id) on delete cascade,
  constraint session_pr_merge_requests_receipt_fkey foreign key (approval_receipt_id)
    references public.session_stage_approval_receipts (id) on delete cascade,
  constraint session_pr_merge_requests_pr_number_check check (pr_number > 0),
  constraint session_pr_merge_requests_expected_head_sha_check check (expected_head_sha ~ '^[a-f0-9]{40}$'),
  constraint session_pr_merge_requests_merge_method_check check (merge_method = 'squash'),
  constraint session_pr_merge_requests_status_check
    check (status in ('pending', 'claimed', 'merged', 'blocked', 'failed', 'superseded')),
  constraint session_pr_merge_requests_lease_pair check ((claim_token is null) = (lease_expires_at is null)),
  constraint session_pr_merge_requests_claimed_check check (status <> 'claimed' or claim_token is not null),
  constraint session_pr_merge_requests_attempt_count_check check (attempt_count >= 0),
  constraint session_pr_merge_requests_error_code_check check (last_error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  constraint session_pr_merge_requests_merge_commit_sha_check check (merge_commit_sha ~ '^[a-f0-9]{40}$'),
  constraint session_pr_merge_requests_settled_check
    check ((settled_at is not null) = (status in ('merged', 'failed', 'superseded')))
);

comment on table public.session_pr_merge_requests is
  'Outbox of squash merges requested by final-stage approval. Only the reviewed head (expected_head_sha) may merge; the session phase never depends on the outcome.';

-- At most one unsettled request per session.
create unique index session_pr_merge_requests_active_session_key
  on public.session_pr_merge_requests (session_id) where status in ('pending', 'claimed', 'blocked');
create index session_pr_merge_requests_due_idx
  on public.session_pr_merge_requests (next_attempt_at, id) where status in ('pending', 'claimed', 'blocked');
create index session_pr_merge_requests_epoch_idx on public.session_pr_merge_requests (epoch_id);
create index session_pr_merge_requests_workspace_idx on public.session_pr_merge_requests (workspace_id);

alter table public.session_pr_merge_requests replica identity full;
alter table public.session_pr_merge_requests enable row level security;

create policy session_pr_merge_requests_select_membership on public.session_pr_merge_requests
  for select to authenticated using (internal.can_access_session(session_id));

revoke all on table public.session_pr_merge_requests from public, anon, authenticated;
-- The claim token is a worker capability; members read every other column.
grant select (id, workspace_id, session_id, epoch_id, approval_receipt_id, pr_number, expected_head_sha,
  merge_method, status, attempt_count, next_attempt_at, deadline_at, last_error_code, merge_commit_sha,
  created_at, updated_at, settled_at) on table public.session_pr_merge_requests to authenticated;
grant select on table public.session_pr_merge_requests to service_role;

alter publication supabase_realtime add table only public.session_pr_merge_requests;

-- ------------------------------------------------------------------ eligibility

-- Whether a session's final approval merges its PR, apart from the PR itself:
-- a production session whose delivery policy is not analysis, whose pipeline
-- has not opted out, and whose factory does not land through a land stage.
create function internal.session_merges_on_approval(s public.sessions) returns boolean
  language plpgsql stable security definer
  set search_path to ''
as $$
declare
  policy_revision_id uuid;
  delivery_mode text;
begin
  if s.id is null or s.execution_purpose <> 'production' then return false; end if;
  -- An explicit analysis policy has no PR to merge. No policy, or a code
  -- policy, merges: the canonical PR is what makes this code delivery.
  if s.execute_pinned_definition then
    policy_revision_id := s.pinned_delivery_policy_revision_id;
  else
    select p.current_revision_id into policy_revision_id from public.delivery_policies p
    where (p.pipeline_id, p.workspace_id) = (s.pipeline_id, s.workspace_id);
  end if;
  if policy_revision_id is not null then
    select r.requirements->>'deliveryMode' into delivery_mode from public.delivery_policy_revisions r
    where (r.id, r.workspace_id, r.pipeline_id) = (policy_revision_id, s.workspace_id, s.pipeline_id);
    if delivery_mode is distinct from 'code' then return false; end if;
  end if;
  if not internal.pipeline_merges_on_approval(s.pipeline_id) then return false; end if;
  -- A factory with a Linear landing stage lands through that agent stage.
  return not exists (select 1 from public.factory_linear_stage_routing routing
    where (routing.workspace_id, routing.factory_id) = (s.workspace_id, s.factory_id)
      and routing.land_stage_slug is not null);
end;
$$;

revoke all on function internal.session_merges_on_approval(public.sessions) from public;
grant execute on function internal.session_merges_on_approval(public.sessions) to service_role;

-- ------------------------------------------------------------------ enqueue

create function internal.enqueue_session_pr_merge_request(p_receipt_id uuid) returns uuid
  language plpgsql security definer
  set search_path to ''
as $$
declare
  receipt public.session_stage_approval_receipts;
  s public.sessions;
  sync public.session_pr_sync;
  epoch public.session_pr_epochs;
  head_sha text;
  request_id uuid;
begin
  select * into receipt from public.session_stage_approval_receipts where id = p_receipt_id;
  if not found then return null; end if;
  -- The approval transaction already holds this session lock.
  select * into s from public.sessions
  where (id, workspace_id) = (receipt.session_id, receipt.workspace_id) for no key update;
  -- Only a final selected stage approval leaves the session approved on the
  -- approved stage; a non-final approval advances it to the next stage.
  if not found or s.phase_status <> 'approved' or s.current_stage_id is distinct from receipt.stage_id then
    return null;
  end if;
  if not internal.session_merges_on_approval(s) then return null; end if;
  select * into sync from public.session_pr_sync where session_id = s.id;
  select * into epoch from public.session_pr_epochs where id = sync.current_epoch_id and session_id = s.id;
  if epoch.id is null or epoch.pr_number is null or epoch.pr_state is distinct from 'open' then return null; end if;
  -- The reviewed checkpoint is the session head (assert_reviewed_git_checkpoint
  -- ran in this transaction); its commit is the only head allowed to merge.
  select checkpoint.output_sha into head_sha from public.session_git_heads head
  join public.session_git_checkpoints checkpoint
    on (checkpoint.run_id, checkpoint.session_id, checkpoint.workspace_id) =
       (head.checkpoint_run_id, head.session_id, head.workspace_id)
  where head.session_id = s.id and checkpoint.artifact_id = receipt.artifact_id;
  if head_sha is null then return null; end if;
  update public.session_pr_merge_requests set status = 'superseded', last_error_code = 'approval_replaced',
    settled_at = clock_timestamp(), updated_at = clock_timestamp()
  where session_id = s.id and status in ('pending', 'claimed', 'blocked');
  insert into public.session_pr_merge_requests (workspace_id, session_id, epoch_id, approval_receipt_id,
    pr_number, expected_head_sha, deadline_at)
  values (s.workspace_id, s.id, epoch.id, receipt.id, epoch.pr_number, head_sha,
    receipt.approved_at + interval '24 hours')
  returning id into request_id;
  return request_id;
end;
$$;

revoke all on function internal.enqueue_session_pr_merge_request(uuid) from public;
grant execute on function internal.enqueue_session_pr_merge_request(uuid) to service_role;

-- The baseline body, plus the outbox insert after the receipt.
create or replace function internal.approve_session_stage(target_session_id uuid, expected_workspace_id uuid, expected_stage_id uuid, expected_artifact_id uuid, expected_version integer, approver_member_id uuid, p_agent_model_provider text, p_agent_model_name text, p_run_type text DEFAULT 'project'::text, p_expected_review_revision bigint DEFAULT NULL::bigint) RETURNS TABLE(id uuid, pipeline_id uuid, current_stage_id uuid, current_stage_slug text, phase_status public.pipeline_phase_status, workspace_id uuid, linear_issue_url text, archived_at timestamp with time zone, current_artifact_version integer, rejection_count integer, job_id uuid, run_id uuid, job_created boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare completion uuid; reviewed_text text; receipt_id uuid;
begin
  return query select * from internal.approve_session_stage_before_receipts(target_session_id, expected_workspace_id,
    expected_stage_id, expected_artifact_id, expected_version, approver_member_id, p_agent_model_provider,
    p_agent_model_name, p_run_type, p_expected_review_revision);
  if not found then return; end if;

  select c.id into strict completion from public.session_phase_completions c
  where (c.workspace_id, c.session_id, c.stage_id) = (expected_workspace_id, target_session_id, expected_stage_id)
  order by c.completed_at desc, c.id desc limit 1;
  select internal.approved_predecessor_artifact_text(a.artifact_json) into strict reviewed_text
  from public.session_artifacts a
  where (a.workspace_id, a.session_id, a.stage_id, a.id, a.version) =
    (expected_workspace_id, target_session_id, expected_stage_id, expected_artifact_id, expected_version);
  insert into public.session_stage_approval_receipts (
    workspace_id, session_id, completion_id, stage_id, artifact_id, artifact_version, artifact_digest, approved_by_member_id
  ) values (expected_workspace_id, target_session_id, completion, expected_stage_id, expected_artifact_id, expected_version,
    encode(sha256(convert_to(reviewed_text, 'UTF8')), 'hex'), approver_member_id)
  returning session_stage_approval_receipts.id into receipt_id;
  -- Final-stage approval of a code session queues the squash merge of the
  -- reviewed head in this same transaction.
  perform internal.enqueue_session_pr_merge_request(receipt_id);
end;
$$;

-- ------------------------------------------------------------------ supersede

create function internal.supersede_reopened_session_pr_merge_requests() returns trigger
  language plpgsql security definer
  set search_path to ''
as $$
begin
  -- A claimed request keeps its claim token so an in-flight merge that did
  -- happen can still record the truth; begin_session_pr_merge refuses it.
  update public.session_pr_merge_requests set status = 'superseded', last_error_code = 'session_reopened',
    settled_at = clock_timestamp(), updated_at = clock_timestamp()
  where session_id = new.id and status in ('pending', 'claimed', 'blocked');
  return null;
end;
$$;

revoke all on function internal.supersede_reopened_session_pr_merge_requests() from public;

create trigger sessions_supersede_pr_merge_requests
  after update of phase_status on public.sessions
  for each row
  when (old.phase_status = 'approved' and new.phase_status is distinct from 'approved')
  execute function internal.supersede_reopened_session_pr_merge_requests();

create function internal.settle_pr_merge_requests_for_epoch() returns trigger
  language plpgsql security definer
  set search_path to ''
as $$
begin
  update public.session_pr_merge_requests set
    status = case when new.pr_state = 'merged' then 'merged' else 'superseded' end,
    last_error_code = case when new.pr_state = 'merged' then last_error_code else 'pr_closed' end,
    settled_at = clock_timestamp(), updated_at = clock_timestamp()
  where epoch_id = new.id and status in ('pending', 'claimed', 'blocked');
  return null;
end;
$$;

revoke all on function internal.settle_pr_merge_requests_for_epoch() from public;

create trigger session_pr_epochs_settle_pr_merge_requests
  after update of pr_state on public.session_pr_epochs
  for each row
  when (new.pr_state in ('closed', 'merged') and old.pr_state is distinct from new.pr_state)
  execute function internal.settle_pr_merge_requests_for_epoch();

-- ------------------------------------------------------------------ drain

create function public.claim_session_pr_merge_requests(p_limit integer default 5, p_session_id uuid default null)
  returns jsonb
  language plpgsql security definer
  set search_path to ''
as $$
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
    if now_at > target.deadline_at and target.attempt_count > 0 then
      update public.session_pr_merge_requests set status = 'failed',
        last_error_code = coalesce(target.last_error_code, 'merge_deadline_exceeded'),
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
$$;

revoke all on function public.claim_session_pr_merge_requests(integer, uuid) from public, anon, authenticated;
grant execute on function public.claim_session_pr_merge_requests(integer, uuid) to service_role;

-- Re-check the session immediately before the merge call: a reopened session
-- (Linear Rework), a moved head, or a lost lease refuses the merge.
create function public.begin_session_pr_merge(p_id uuid, p_claim_token uuid) returns boolean
  language plpgsql security definer
  set search_path to ''
as $$
declare target public.session_pr_merge_requests; owner public.sessions; head_sha text;
begin
  perform internal.assert_checkpoint_publication_service();
  select r.* into target from public.session_pr_merge_requests r where r.id = p_id;
  if not found or p_claim_token is null then return false; end if;
  select * into owner from public.sessions where id = target.session_id for share;
  select * into target from public.session_pr_merge_requests where id = p_id for update;
  if target.status is distinct from 'claimed' or target.claim_token is distinct from p_claim_token
     or target.lease_expires_at <= clock_timestamp() or owner.phase_status is distinct from 'approved' then
    return false;
  end if;
  select c.output_sha into head_sha from public.session_git_heads h
  join public.session_git_checkpoints c on c.run_id = h.checkpoint_run_id and c.session_id = h.session_id
  where h.session_id = owner.id;
  return head_sha is not distinct from target.expected_head_sha
    and exists (select 1 from public.session_pr_sync sync
      join public.session_pr_epochs epoch on epoch.id = sync.current_epoch_id
      where sync.session_id = owner.id and epoch.id = target.epoch_id and epoch.pr_state = 'open');
end;
$$;

revoke all on function public.begin_session_pr_merge(uuid, uuid) from public, anon, authenticated;
grant execute on function public.begin_session_pr_merge(uuid, uuid) to service_role;

create function public.finish_session_pr_merge(p_id uuid, p_claim_token uuid, p_outcome text,
  p_error_code text default null, p_merge_commit_sha text default null) returns boolean
  language plpgsql security definer
  set search_path to ''
as $$
declare target public.session_pr_merge_requests; now_at timestamptz := clock_timestamp(); next_status text;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_id is null or p_claim_token is null or p_outcome is null
     or p_outcome not in ('merged', 'blocked', 'retry', 'failed', 'superseded', 'released')
     or (p_error_code is not null and p_error_code !~ '^[a-z][a-z0-9_]{0,63}$')
     or (p_merge_commit_sha is not null and p_merge_commit_sha !~ '^[a-f0-9]{40}$')
     or (p_outcome in ('blocked', 'retry', 'failed', 'superseded') and p_error_code is null)
     or (p_outcome <> 'merged' and p_merge_commit_sha is not null)
     or (p_outcome in ('merged', 'released') and p_error_code is not null) then
    raise exception 'Invalid merge request result.' using errcode = '22023';
  end if;
  select * into target from public.session_pr_merge_requests where id = p_id for update;
  if not found or target.claim_token is distinct from p_claim_token then return false; end if;
  -- A merge that really happened is recorded even after a reopening or an
  -- observed merge settled the row; any other late result only drops the
  -- claim token.
  if target.status <> 'claimed' then
    if p_outcome = 'merged' and target.status in ('superseded', 'merged') then
      update public.session_pr_merge_requests set status = 'merged',
        merge_commit_sha = coalesce(p_merge_commit_sha, target.merge_commit_sha),
        last_error_code = case when target.status = 'merged' then target.last_error_code end,
        claim_token = null, lease_expires_at = null, settled_at = coalesce(target.settled_at, now_at),
        updated_at = now_at
      where id = p_id;
      return true;
    end if;
    update public.session_pr_merge_requests set claim_token = null, lease_expires_at = null, updated_at = now_at
    where id = p_id;
    return false;
  end if;
  if p_outcome = 'released' then
    update public.session_pr_merge_requests set
      status = case when target.last_error_code is null then 'pending' else 'blocked' end,
      attempt_count = greatest(target.attempt_count - 1, 0), claim_token = null, lease_expires_at = null,
      updated_at = now_at
    where id = p_id;
    return true;
  end if;
  next_status := case
    when p_outcome in ('blocked', 'retry') and now_at >= target.deadline_at then 'failed'
    when p_outcome = 'retry' then 'pending'
    else p_outcome end;
  update public.session_pr_merge_requests set status = next_status,
    last_error_code = p_error_code,
    merge_commit_sha = p_merge_commit_sha,
    next_attempt_at = case when next_status in ('pending', 'blocked') then
      least(now_at + make_interval(mins => least(power(2, least(greatest(target.attempt_count - 1, 0), 5))::integer, 30)),
        target.deadline_at)
      else target.next_attempt_at end,
    claim_token = null, lease_expires_at = null,
    settled_at = case when next_status in ('merged', 'failed', 'superseded') then now_at end,
    updated_at = now_at
  where id = p_id;
  return true;
end;
$$;

revoke all on function public.finish_session_pr_merge(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.finish_session_pr_merge(uuid, uuid, text, text, text) to service_role;

-- ------------------------------------------------------------------ reader

-- What the session view shows: whether approving the current stage would merge
-- the PR (the "Approve and merge" label), and the latest merge request. Null
-- when the caller cannot see the session.
create function public.session_pr_merge_status(p_session_id uuid) returns jsonb
  language plpgsql stable security definer
  set search_path to ''
as $$
declare
  s public.sessions;
  current_position integer;
  epoch public.session_pr_epochs;
  latest public.session_pr_merge_requests;
  merges boolean := false;
begin
  if p_session_id is null or not internal.can_access_session(p_session_id) then return null; end if;
  select * into s from public.sessions where id = p_session_id;
  if not found then return null; end if;
  select stage.position into current_position from internal.session_execution_stages(s) stage
  where stage.id = s.current_stage_id;
  select e.* into epoch from public.session_pr_sync sync
  join public.session_pr_epochs e on e.id = sync.current_epoch_id and e.session_id = sync.session_id
  where sync.session_id = s.id;
  merges := current_position is not null
    and epoch.pr_number is not null and epoch.pr_state = 'open'
    and not exists (select 1 from internal.session_execution_stages(s) stage
      join public.session_selected_stages selection
        on (selection.stage_id, selection.session_id, selection.workspace_id) = (stage.id, s.id, s.workspace_id)
      where stage.position > current_position)
    and internal.session_merges_on_approval(s);
  select * into latest from public.session_pr_merge_requests request
  where request.session_id = s.id order by request.created_at desc, request.id desc limit 1;
  return jsonb_build_object(
    'mergesOnFinalApproval', merges,
    'request', case when latest.id is null then null else jsonb_build_object(
      'status', latest.status,
      'prNumber', latest.pr_number,
      'lastErrorCode', latest.last_error_code,
      'mergeCommitSha', latest.merge_commit_sha,
      'attemptCount', latest.attempt_count,
      'nextAttemptAt', latest.next_attempt_at,
      'deadlineAt', latest.deadline_at,
      'createdAt', latest.created_at,
      'settledAt', latest.settled_at) end);
end;
$$;

revoke all on function public.session_pr_merge_status(uuid) from public, anon;
grant execute on function public.session_pr_merge_status(uuid) to authenticated, service_role;
