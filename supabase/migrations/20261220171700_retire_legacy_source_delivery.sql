set local lock_timeout = '5s';

-- Retire the legacy per-attempt source delivery queue.
--
-- public.session_source_deliveries keeps its first role: the durable source
-- record of every attempt (bundle, fallback bytes, checkpoint_path, base/head
-- SHA, repository, branch). Checkpoint publication, recovery, cleanup and Git
-- lineage read it, and session_checkpoint_publications and
-- session_git_checkpoints reference it. None of that changes here.
--
-- Its second role, a per-attempt pull request queue (claim -> push and open a
-- PR -> finish), ends. Pull requests are owned by the canonical session_pr_sync
-- path since 20261105151156, and every production row has been ineligible for
-- the queue since then: all of them are `superseded`, none was ever attempted
-- (delivery_attempt_count = 0) and none was ever `delivered`.
--
-- What this migration does
-- 1. The four queue RPCs that released workers call keep their exact
--    signatures and grants for one release, as stubs: the claim returns NULL,
--    the claim assertion and both finish RPCs return FALSE. They read and
--    write nothing. See "Rolling deployment" below.
-- 2. The queue-only helpers internal.source_delivery_is_eligible,
--    internal.settle_superseded_source_deliveries and
--    internal.finish_session_source_delivery_with_ref are dropped.
-- 3. Dependents stop consulting queue state; every other check is unchanged:
--    * finish_workspace_deletion no longer waits for a `claimed` delivery
--      with a live lease;
--    * internal.claim_session_pr_sync_before_release no longer skips a
--      session with a live delivery lease, and no longer marks a session
--      `legacy_pr_cutover_required` because one of its deliveries was
--      attempted but not delivered. An open legacy pull request link without
--      a canonical epoch still requires cutover;
--    * internal.checkpoint_cleanup_ref_is_protected no longer protects a ref
--      because it equals a recorded delivered_ref;
--    * internal.checkpoint_execution_input no longer falls back to a
--      delivered_ref when a code checkpoint has no adopted, verified remote
--      publication;
--    * internal.guard_accepted_git_delivery no longer lets a `delivered`
--      status clear the fallback bytes of an accepted source.
-- 4. The queue columns (status, delivery_attempt_count, next_attempt_at,
--    claim_id, lease_expires_at, last_error_code, delivered_at, delivered_ref)
--    stay, inert: nothing reads them and nothing writes them except the
--    column defaults. They are not dropped in this release because a released
--    Cloudflare worker reads `status` by name for its queue-health log, and
--    the stubs above must keep working until every worker is upgraded.
--    `status` is constrained to the terminal values `delivered` and
--    `superseded`, defaults to `superseded`, and the admission trigger and
--    indexes that served the queue are dropped.
--
-- Effect on production data: the only data statement settles rows whose
-- status is `pending` or `claimed` as `superseded` (clearing claim_id and
-- lease_expires_at). Production has no such row, so it changes no row there.
-- No row is deleted, and no source-record column (bundle, fallback bytes,
-- checkpoint_path, SHAs, repository, branch) is touched. On a database where
-- the legacy queue did deliver, historical delivered_ref values stay stored
-- but no longer serve as a fetch ref or cleanup protection.
--
-- Rolling deployment. Migrations apply on merge; the hosted worker is
-- deployed separately by Cloudflare's Git integration, and self-hosted Node
-- workers are upgraded by their operators. A released worker polls
-- claim_session_source_delivery() from its maintenance loop. After this
-- migration the stub returns NULL, which that worker already treats as "no
-- work", so it never loads a row or calls the assertion or finish RPCs. A
-- worker that was in the middle of a delivery when this migration ran finds
-- its claim gone: the assertion stub returns FALSE before its push and before
-- its pull request request, and the finish stubs return FALSE.
--
-- Follow-up, once no worker older than this release runs: drop the four
-- public stubs and the inert queue columns, replace
-- session_source_deliveries_check without its `status = 'delivered'` branch,
-- drop the guard_delivered_git_ref trigger and function, and regenerate the
-- database types.
--
-- Re-running this migration is a no-op: functions are replaced, drops use
-- IF EXISTS, the settlement update matches no row the second time, and the
-- status constraint is dropped and re-added with the same definition.

-- 1. Stubs with the exact signatures, defaults, owners and grants of the
-- released RPCs. Kept for one release only; see the follow-up above.
create or replace function public.claim_session_source_delivery()
returns uuid language sql set search_path = '' as $$
  -- Retired: the per-attempt source delivery queue never has work.
  select null::uuid;
$$;

create or replace function public.assert_session_source_delivery_claim(p_run_id uuid, p_claim_id uuid)
returns boolean language sql set search_path = '' as $$
  -- Retired: no per-attempt source delivery claim is ever valid.
  select false;
$$;

create or replace function public.finish_session_source_delivery(p_run_id uuid, p_claim_id uuid, p_delivered boolean)
returns boolean language sql set search_path = '' as $$
  -- Retired: nothing to finish, and nothing is written.
  select false;
$$;

create or replace function public.finish_session_source_delivery_with_ref(p_run_id uuid, p_claim_id uuid,
  p_delivered_ref text default null)
returns boolean language sql set search_path = '' as $$
  -- Retired: nothing to finish, and no delivered ref is recorded.
  select false;
$$;

comment on function public.claim_session_source_delivery() is
  'Retired legacy per-attempt source delivery queue. Always returns NULL. Kept for released workers; drop in the follow-up release.';
comment on function public.assert_session_source_delivery_claim(uuid, uuid) is
  'Retired legacy per-attempt source delivery queue. Always returns false. Kept for released workers; drop in the follow-up release.';
comment on function public.finish_session_source_delivery(uuid, uuid, boolean) is
  'Retired legacy per-attempt source delivery queue. Always returns false. Kept for released workers; drop in the follow-up release.';
comment on function public.finish_session_source_delivery_with_ref(uuid, uuid, text) is
  'Retired legacy per-attempt source delivery queue. Always returns false. Kept for released workers; drop in the follow-up release.';

-- 2. Queue-only helpers. Nothing else calls them once the stubs replace their
-- callers above.
drop function if exists internal.finish_session_source_delivery_with_ref(uuid, uuid, text);
drop function if exists internal.settle_superseded_source_deliveries(integer);
drop function if exists internal.source_delivery_is_eligible(public.session_source_deliveries);

-- 3. Dependents. Each body is the previous definition with only the queue
-- clauses removed. Signatures, volatility, SECURITY DEFINER, search_path,
-- owners and grants are unchanged.

-- Removed: the wait for a `claimed` source delivery with a live lease.
create or replace function public.finish_workspace_deletion(p_workspace_id uuid)
returns boolean language plpgsql set search_path to '' as $function$
declare target public.workspaces%rowtype;
begin
  select * into target from public.workspaces where id = p_workspace_id for update;
  if not found then return true; end if;
  if target.deletion_requested_at is null then return false; end if;
  if exists(select 1 from public.workspace_resource_operations where workspace_id = p_workspace_id)
    or exists(select 1 from public.workspace_sandbox_connection_mutations where workspace_id = p_workspace_id
      and expires_at > now())
    or exists(select 1 from public.agent_jobs where workspace_id = p_workspace_id
      and status in ('queued', 'started', 'running'))
    or exists(select 1 from public.agent_runs where workspace_id = p_workspace_id
      and status in ('queued', 'started', 'running'))
    or exists(select 1 from public.session_pr_operations where workspace_id = p_workspace_id
      and status = 'claimed' and lease_expires_at > clock_timestamp())
    or exists(select 1 from public.session_checkpoint_cleanup where workspace_id = p_workspace_id
      and status = 'claimed' and lease_expires_at > clock_timestamp())
    or exists(select 1 from storage.objects where bucket_id in (
      'workspace-avatars', 'session-attachments', 'session-source-checkpoints',
      'session-validation-evidence', 'workspace-run-exports', 'factory-workflow-usage-recovery', 'factory-workflow-join-conflicts'
    ) and split_part(name, '/', 1) = p_workspace_id::text) then
    return false;
  end if;
  delete from public.workspaces where id = p_workspace_id;
  return true;
end;
$function$;

-- Removed: the skip for a live source delivery lease, and the cutover marker
-- for an attempted but undelivered source delivery. The cutover marker for an
-- open legacy pull request link without a canonical epoch stays.
create or replace function internal.claim_session_pr_sync_before_release(p_session_id uuid default null::uuid)
returns uuid language plpgsql security definer set search_path to '' as $function$
declare candidate record; sync public.session_pr_sync; epoch public.session_pr_epochs; operation public.session_pr_operations;
  selected record; operation_id uuid; new_epoch_id uuid; claim uuid; body text; number integer;
begin
  perform internal.assert_checkpoint_publication_service();
  for candidate in select session_id,workspace_id from public.session_pr_sync
    where (p_session_id is null or session_id=p_session_id) and status in ('pending','error') and next_attempt_at<=clock_timestamp()
    order by next_attempt_at,session_id
  loop
    perform 1 from public.workspaces where id=candidate.workspace_id and deletion_requested_at is null for share skip locked;
    if not found then continue; end if;
    perform 1 from public.sessions where id=candidate.session_id for no key update skip locked;
    if not found then continue; end if;
    select * into sync from public.session_pr_sync where session_id=candidate.session_id for update skip locked;
    if not found or sync.status not in ('pending','error') or sync.next_attempt_at>clock_timestamp()
      or not internal.session_pr_is_eligible(sync.session_id,sync.workspace_id) then continue; end if;
    select * into selected from internal.checkpoint_execution_input(sync.desired_checkpoint_run_id,sync.session_id,sync.workspace_id);
    if selected.input_ref is null then
      if sync.current_epoch_id is null then
        update public.session_pr_sync set status='not_needed' where session_id=sync.session_id;
        perform internal.promote_session_pending_review(sync.session_id);
      end if;
      continue;
    end if;
    if not exists(select 1 from public.github_repositories r join public.github_installations i on i.id=r.github_installation_id
      where r.id=selected.repository_id and r.workspace_id=sync.workspace_id and not r.is_archived
        and r.full_name=selected.repository_full_name and i.workspace_id=sync.workspace_id and not i.suspended) then
      update public.session_pr_sync set status='error',last_error_code='repository_unavailable',next_attempt_at=clock_timestamp()+interval '1 minute'
        where session_id=sync.session_id;
      perform internal.promote_session_pending_review(sync.session_id);
      continue;
    end if;
    if sync.current_epoch_id is null then
      if exists(select 1 from public.session_pull_requests link where link.session_id=sync.session_id
        and link.workspace_id=sync.workspace_id and (link.pull_request_state is null or link.pull_request_state not in ('closed','merged'))
        and not exists(select 1 from public.session_pr_epochs known where known.session_id=sync.session_id and known.branch_name=link.branch_name)) then
        update public.session_pr_sync set status='error',last_error_code='legacy_pr_cutover_required',
          next_attempt_at=clock_timestamp()+interval '1 minute',updated_at=clock_timestamp() where session_id=sync.session_id;
        perform internal.promote_session_pending_review(sync.session_id);
        continue;
      end if;
      select coalesce(max(epoch_number),0)+1 into number from public.session_pr_epochs where session_id=sync.session_id;
      new_epoch_id:=pg_catalog.gen_random_uuid();
      insert into public.session_pr_epochs(id,session_id,workspace_id,epoch_number,repository_id,github_repository_id,repository_full_name,
        base_branch,branch_name,fence_branch)
      values(new_epoch_id,sync.session_id,sync.workspace_id,number,selected.repository_id,
        (select repo_id from public.github_repositories where id=selected.repository_id),selected.repository_full_name,
        selected.base_branch,'wallie/sessions/'||sync.session_id::text||'/'||new_epoch_id::text,
        'refs/wallie/fences/'||new_epoch_id::text) returning * into epoch;
      update public.session_pr_sync set current_epoch_id=epoch.id where session_id=sync.session_id;
    else
      select * into epoch from public.session_pr_epochs where id=sync.current_epoch_id for update;
    end if;
    if epoch.pr_state in ('closed','merged') then
      update public.session_pr_sync set status='successor_required' where session_id=sync.session_id;
      perform internal.promote_session_pending_review(sync.session_id);
      continue;
    end if;
    select * into operation from public.session_pr_operations where epoch_id=epoch.id and status in ('pending','claimed') for update;
    if found then
      if operation.next_attempt_at>clock_timestamp() or (operation.status='claimed' and operation.lease_expires_at>clock_timestamp()) then continue; end if;
    else
      operation_id:=pg_catalog.gen_random_uuid();
      body:='tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904'||chr(10)
        ||case when epoch.acknowledged_fence_sha is null then '' else 'parent '||epoch.acknowledged_fence_sha||chr(10) end
        ||'author Wallie <noreply@wallie.dev> 946684800 +0000'||chr(10)
        ||'committer Wallie <noreply@wallie.dev> 946684800 +0000'||chr(10)||chr(10)
        ||'Wallie canonical publication '||operation_id::text||chr(10);
      insert into public.session_pr_operations(id,session_id,workspace_id,epoch_id,checkpoint_run_id,target_generation,
        desired_sha,source_ref,expected_head_sha,expected_fence_sha,desired_fence_sha,fence_commit_body)
      values(operation_id,sync.session_id,sync.workspace_id,epoch.id,sync.desired_checkpoint_run_id,sync.target_generation,
        selected.input_sha,selected.input_ref,epoch.acknowledged_head_sha,epoch.acknowledged_fence_sha,
        encode(extensions.digest(convert_to('commit '||octet_length(convert_to(body,'UTF8'))::text,'UTF8')||decode('00','hex')||convert_to(body,'UTF8'),'sha1'),'hex'),body)
      returning * into operation;
    end if;
    claim:=pg_catalog.gen_random_uuid();
    update public.session_pr_operations set status='claimed',claim_id=claim,lease_expires_at=clock_timestamp()+interval '2 minutes',
      attempt_count=attempt_count+1,last_error_code=null where id=operation.id;
    return claim;
  end loop;
  return null;
end;
$function$;

-- Removed: protection of a ref because it equals a recorded delivered_ref.
create or replace function internal.checkpoint_cleanup_ref_is_protected(p_repository_id uuid, p_sha text, p_ref text, p_run_id uuid)
returns boolean language sql stable set search_path to '' as $function$
  select
    exists(select 1 from public.session_git_checkpoints c where c.repository_id=p_repository_id
      and (c.run_id=p_run_id or c.output_ref=p_ref))
    or exists(select 1 from public.session_job_git_inputs i where i.repository_id=p_repository_id
      and (i.input_ref=p_ref or (i.input_ref is null and i.input_sha=p_sha
        and not internal.checkpoint_cleanup_has_safe_ref(p_repository_id,p_sha,'refs/heads/'||i.base_branch,p_ref))))
    or exists(select 1 from public.session_git_roots r where r.repository_id=p_repository_id and r.initial_base_sha=p_sha
      and not internal.checkpoint_cleanup_has_safe_ref(p_repository_id,p_sha,'refs/heads/'||r.base_branch,p_ref))
    or exists(select 1 from public.session_pr_operations o join public.session_git_checkpoints c on c.run_id=o.checkpoint_run_id
      where c.repository_id=p_repository_id and o.source_ref=p_ref)
    or exists(select 1 from public.session_git_heads h join public.session_git_checkpoints c on c.run_id=h.checkpoint_run_id
      join public.session_job_git_inputs i on i.job_id=c.job_id
      where c.repository_id=p_repository_id and (c.output_ref=p_ref or i.input_ref=p_ref))
    or exists(select 1 from public.session_checkpoint_publications p
      join public.session_source_deliveries d on d.run_id=p.run_id
      join public.session_job_git_inputs i on i.job_id=p.job_id
      where i.repository_id=p_repository_id and p.run_id<>p_run_id and p.status in ('pending','claimed')
        and (p.deadline_at>clock_timestamp() or p.lease_expires_at>clock_timestamp())
        and (p.retained_ref=p_ref or d.base_sha=p_sha or d.head_sha=p_sha));
$function$;

-- Removed: the delivered_ref fallback. A code checkpoint is fetched only from
-- its adopted publication's verified remote ref.
create or replace function internal.checkpoint_execution_input(p_run_id uuid, p_session_id uuid, p_workspace_id uuid)
returns table(repository_id uuid, repository_full_name text, base_branch text, initial_base_sha text, input_sha text,
  input_ref text, source_checkpoint_run_id uuid)
language plpgsql set search_path to '' as $function$
declare c public.session_git_checkpoints%rowtype; producer public.session_job_git_inputs%rowtype; fetch_ref text;
begin
  select checkpoint.* into c from public.session_git_checkpoints checkpoint
    where checkpoint.run_id=p_run_id and checkpoint.session_id=p_session_id and checkpoint.workspace_id=p_workspace_id;
  if not found then raise exception 'Accepted Git checkpoint is unavailable. Start a new session with the intended source.' using errcode='55000'; end if;
  select * into producer from public.session_job_git_inputs where job_id=c.job_id;
  if not found or producer.pinned_run_id is null or producer.pinned_attempt_count is null
    or producer.workspace_id<>c.workspace_id or producer.session_id<>c.session_id
    or producer.repository_id<>c.repository_id or producer.repository_full_name<>c.repository_full_name
    or producer.initial_base_sha<>c.initial_base_sha or producer.input_sha<>c.input_sha then
    raise exception 'Accepted Git checkpoint does not match its producing input.' using errcode='23514';
  end if;
  if c.output_kind='code' then
    select publication.remote_verified_ref into fetch_ref from public.session_checkpoint_publications publication
      where publication.run_id=c.run_id and publication.status='adopted'
        and publication.remote_verified_ref=c.output_ref and publication.remote_verified_sha=c.output_sha
        and publication.remote_verified_at is not null;
    if fetch_ref is null then raise exception 'Accepted Git checkpoint has no verified remote ref.' using errcode='55000'; end if;
  else
    if c.input_sha<>c.output_sha then raise exception 'No-code checkpoint changed its input.' using errcode='23514'; end if;
    fetch_ref:=producer.input_ref;
    if fetch_ref is null and c.output_sha<>c.initial_base_sha then
      raise exception 'Accepted Git checkpoint has no verified remote ref.' using errcode='55000';
    end if;
  end if;
  return query select c.repository_id,c.repository_full_name,producer.base_branch,c.initial_base_sha,
    c.output_sha,fetch_ref,c.run_id;
end;
$function$;

-- Removed: a `delivered` status may no longer clear the fallback bytes of an
-- accepted source. Re-supplying bytes that match the recorded digest stays
-- allowed.
create or replace function internal.guard_accepted_git_delivery()
returns trigger language plpgsql set search_path to '' as $function$
begin
  if (exists(select 1 from public.session_git_checkpoints where run_id=old.run_id)
      or exists(select 1 from public.session_checkpoint_publications where run_id=old.run_id))
    and (new.run_id is distinct from old.run_id or new.workspace_id is distinct from old.workspace_id
      or new.session_id is distinct from old.session_id or new.job_id is distinct from old.job_id
      or new.attempt_count is distinct from old.attempt_count
      or (new.repository_id is distinct from old.repository_id and new.repository_id is not null)
      or new.repository_full_name is distinct from old.repository_full_name
      or new.installation_id is distinct from old.installation_id or new.branch_name is distinct from old.branch_name
      or new.base_branch is distinct from old.base_branch or new.base_sha is distinct from old.base_sha
      or new.head_sha is distinct from old.head_sha or new.checkpoint_path is distinct from old.checkpoint_path
      or new.bundle_sha256 is distinct from old.bundle_sha256
      or (new.bundle_base64 is distinct from old.bundle_base64 and not (
        new.bundle_base64 is not null and octet_length(decode(new.bundle_base64,'base64'))<=4194304
          and encode(extensions.digest(decode(new.bundle_base64,'base64'),'sha256'),'hex')=old.bundle_sha256
      ))) then
    raise exception 'Accepted Git source identity is immutable.' using errcode='23514';
  end if;
  return new;
end;
$function$;

-- 4. Inert queue columns. Settle any row still in a queue state (none in
-- production), then make the terminal states the only allowed ones.
update public.session_source_deliveries
set status = 'superseded', claim_id = null, lease_expires_at = null
where status in ('pending', 'claimed');

alter table public.session_source_deliveries alter column status set default 'superseded';

alter table public.session_source_deliveries drop constraint if exists session_source_deliveries_status_check;
alter table public.session_source_deliveries add constraint session_source_deliveries_status_check
  check (status in ('delivered', 'superseded')) not valid;
alter table public.session_source_deliveries validate constraint session_source_deliveries_status_check;

-- The admission trigger fired only when a row entered `pending` or `claimed`,
-- which the constraint above now forbids. Source preparation still asserts
-- workspace admission itself (prepare_session_source_delivery).
drop trigger if exists source_delivery_workspace_admission on public.session_source_deliveries;

drop index if exists public.session_source_deliveries_ready_idx;
drop index if exists public.session_source_deliveries_claim_idx;
drop index if exists public.session_source_deliveries_delivered_ref_idx;

comment on column public.session_source_deliveries.status is
  'Retired legacy per-attempt PR queue state: delivered (historical) or superseded. Read by nothing; pull requests are owned by session_pr_sync.';
comment on column public.session_source_deliveries.delivered_ref is
  'Retired legacy per-attempt PR queue receipt. Historical only and immutable; read by nothing.';
