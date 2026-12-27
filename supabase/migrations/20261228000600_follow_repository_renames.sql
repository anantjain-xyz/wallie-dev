-- Migration: follow_repository_renames
--
-- A session saved the name of its GitHub repository when it started, and every
-- later step compared that copy with the connected repository's current name.
-- After a rename, the next job failed, a running agent's output was refused,
-- checkpoints and pull requests were not published, checks never became current
-- and unused checkpoints were never deleted, although the row and GitHub's
-- numeric ID had not changed.
--
-- - A repository is identified by its row and GitHub's numeric ID. The name saved
--   in roots, inputs, deliveries, checkpoints, epochs and workflow bases is
--   history: it is still copied unchanged from one to the next, and is no longer
--   compared with the current name.
-- - Work that calls GitHub is handed the current name, so another repository that
--   takes the old name is never used.
-- - A pull request keeps its number. Its URL can change only to the one GitHub
--   gives it under the repository's current name, so the saved links follow a rename.
--
-- Signatures, grants, locks and locking order are unchanged, and existing sessions
-- continue at their next attempt.

set lock_timeout = '5s';

-- The connected repository's name now, or the pinned name once it is gone.
create function internal.session_pr_url_is_canonical(p_epoch public.session_pr_epochs, p_pr_number integer, p_pr_url text)
returns boolean
language sql
stable
set search_path to ''
as $function$
  select coalesce(lower(p_pr_url) = lower('https://github.com/' || coalesce(
    (select repository.full_name from public.github_repositories repository
      where (repository.id, repository.workspace_id, repository.repo_id) =
        (p_epoch.repository_id, p_epoch.workspace_id, p_epoch.github_repository_id)),
    p_epoch.repository_full_name) || '/pull/' || p_pr_number::text), false);
$function$;
comment on function internal.session_pr_url_is_canonical(public.session_pr_epochs, integer, text) is
  'Whether a URL is that pull request of the epoch''s repository, under the repository''s current name.';
revoke all on function internal.session_pr_url_is_canonical(public.session_pr_epochs, integer, text)
  from public, anon, authenticated, service_role;

-- Execution: Git input, saved output and checkpoint publication.

create or replace function internal.pin_session_job_git_input(p_job_id uuid, p_attempt_count integer, p_run_id uuid, p_repository_id uuid, p_base_branch text, p_observed_sha text)
 RETURNS SETOF session_job_git_inputs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s public.sessions%rowtype; j public.agent_jobs%rowtype; r public.agent_runs%rowtype;
  root public.session_git_roots%rowtype; pinned public.session_job_git_inputs%rowtype;
  repository public.github_repositories%rowtype; selected record;
begin
  perform internal.assert_checkpoint_publication_service();
  select owner.* into s from public.sessions owner
    join public.agent_jobs candidate on candidate.session_id=owner.id
    where candidate.id=p_job_id for no key update of owner;
  if not found then return; end if;
  select * into j from public.agent_jobs where id=p_job_id for update;
  if not found or p_attempt_count is null or p_attempt_count<=0 or j.attempt_count<>p_attempt_count
    or j.status not in ('started','running') or j.workspace_id<>s.workspace_id
    or s.archived_at is not null or s.phase_status<>'in_progress'
    or j.stage_id is distinct from s.current_stage_id then return; end if;
  select * into r from public.agent_runs where id=p_run_id for update;
  if not found or r.agent_job_id is distinct from j.id or r.attempt_count is distinct from p_attempt_count
    or r.workspace_id<>s.workspace_id or r.session_id<>s.id or r.stage_id is distinct from j.stage_id
    or r.status<>'running' then return; end if;
  perform internal.assert_workspace_accepts_work(s.workspace_id);
  select candidate.* into repository from public.github_repositories candidate
    join public.github_installations installation
      on (installation.id, installation.workspace_id) = (candidate.github_installation_id, candidate.workspace_id)
    where candidate.id=p_repository_id and candidate.workspace_id=s.workspace_id
      and candidate.factory_id=s.factory_id and not candidate.is_archived and not installation.suspended;
  if not found or (
    (s.execute_pinned_definition or s.github_repository_id is not null)
    and internal.session_writable_repository_id(s) is distinct from p_repository_id
  ) then
    raise exception 'Git lineage repository does not match the session.' using errcode='23514';
  end if;
  if p_observed_sha is null or p_observed_sha !~ '^[a-f0-9]{40}$' or nullif(btrim(p_base_branch),'') is null then
    raise exception 'Invalid Git execution input.' using errcode='23514';
  end if;
  select * into root from public.session_git_roots where session_id=s.id;
  if not found then
    insert into public.session_git_roots(session_id,workspace_id,repository_id,repository_full_name,base_branch,initial_base_sha)
    values(s.id,s.workspace_id,repository.id,repository.full_name,p_base_branch,p_observed_sha) returning * into root;
  elsif root.repository_id<>repository.id then
    raise exception 'Git execution repository is already pinned.' using errcode='23514';
  end if;
  select * into pinned from public.session_job_git_inputs where job_id=j.id;
  if found then
    if pinned.repository_id<>repository.id or pinned.base_branch<>p_base_branch then
      raise exception 'Git execution input is already pinned.' using errcode='23514';
    end if;
    if pinned.input_sha is distinct from p_observed_sha then
      raise exception 'Observed Git input does not match the selected checkpoint.' using errcode='23514';
    end if;
    if pinned.pinned_run_id is null then
      update public.session_job_git_inputs set pinned_run_id=r.id,pinned_attempt_count=p_attempt_count
        where job_id=j.id returning * into pinned;
    end if;
    return next pinned;
    return;
  end if;
  select * into selected from internal.session_execution_input(s.id,s.workspace_id);
  if not found then raise exception 'Git execution input is unavailable.' using errcode='55000'; end if;
  if selected.input_sha is distinct from p_observed_sha then
    raise exception 'Observed Git input does not match the selected checkpoint.' using errcode='23514';
  end if;
  insert into public.session_job_git_inputs(job_id,workspace_id,session_id,repository_id,repository_full_name,
    base_branch,initial_base_sha,input_sha,input_ref,source_checkpoint_run_id,pinned_run_id,pinned_attempt_count)
  values(j.id,s.workspace_id,s.id,selected.repository_id,selected.repository_full_name,selected.base_branch,
    selected.initial_base_sha,selected.input_sha,selected.input_ref,selected.source_checkpoint_run_id,r.id,p_attempt_count) returning * into pinned;
  return next pinned;
end;
$function$;

create or replace function internal.guard_git_lineage()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  s public.sessions%rowtype;
  j public.agent_jobs%rowtype;
  r public.agent_runs%rowtype;
  root public.session_git_roots%rowtype;
  pinned public.session_job_git_inputs%rowtype;
  d public.session_source_deliveries%rowtype;
  repository public.github_repositories%rowtype;
  selected record;
  delegated record;
begin
  if tg_op = 'UPDATE' then
    if tg_table_name<>'session_job_git_inputs' then
      raise exception 'Git lineage is immutable.' using errcode='23514';
    end if;
    if old.pinned_run_id is not null or old.pinned_attempt_count is not null
      or new.pinned_run_id is null or new.pinned_attempt_count is null
      or new.job_id is distinct from old.job_id or new.workspace_id is distinct from old.workspace_id
      or new.session_id is distinct from old.session_id or new.repository_id is distinct from old.repository_id
      or new.repository_full_name is distinct from old.repository_full_name or new.base_branch is distinct from old.base_branch
      or new.initial_base_sha is distinct from old.initial_base_sha or new.input_sha is distinct from old.input_sha
      or new.input_ref is distinct from old.input_ref or new.source_checkpoint_run_id is distinct from old.source_checkpoint_run_id
      or new.created_at is distinct from old.created_at then
      raise exception 'Git lineage is immutable.' using errcode='23514';
    end if;
  end if;
  if tg_op = 'DELETE' then
    if not exists(select 1 from public.workspaces where id=old.workspace_id)
      or not exists(select 1 from public.sessions where id=old.session_id) then return old; end if;
    raise exception 'Git lineage is immutable.' using errcode = '23514';
  end if;
  perform internal.assert_workspace_accepts_work(new.workspace_id);
  select * into s from public.sessions where id=new.session_id and workspace_id=new.workspace_id for no key update;
  if not found then raise exception 'Git lineage session is not in the workspace.' using errcode='23514'; end if;
  select * into delegated from internal.delegated_workflow_git_input(s.id, s.workspace_id);
  if tg_table_name='session_git_roots' then
    if delegated.source_checkpoint_run_id is not null and
      (new.repository_id, new.repository_full_name, new.base_branch, new.initial_base_sha) is distinct from
      (delegated.repository_id, delegated.repository_full_name, delegated.base_branch, delegated.initial_base_sha)
    then
      raise exception 'Delegated Git root does not match the frozen source.' using errcode='23514';
    end if;
    select * into repository from public.github_repositories
      where id=new.repository_id and workspace_id=new.workspace_id and not is_archived;
    -- The name is not compared: a delegated root carries its source's saved name.
    if not found
      or (s.github_repository_id is not null and s.github_repository_id<>new.repository_id) then
      raise exception 'Git lineage repository does not match the session.' using errcode='23514';
    end if;
  elsif tg_table_name='session_job_git_inputs' then
    select * into root from public.session_git_roots where session_id=s.id;
    select * into j from public.agent_jobs where id=new.job_id for update;
    if root.workspace_id is distinct from new.workspace_id or root.repository_id is distinct from new.repository_id
      or root.repository_full_name is distinct from new.repository_full_name
      or root.initial_base_sha is distinct from new.initial_base_sha or root.base_branch is distinct from new.base_branch
      or (s.github_repository_id is not null and s.github_repository_id<>new.repository_id)
      or j.session_id is distinct from s.id or j.workspace_id is distinct from s.workspace_id
      or j.stage_id is distinct from s.current_stage_id or s.archived_at is not null then
      raise exception 'Git input does not match the current execution.' using errcode='23514';
    end if;
    if new.source_checkpoint_run_id is null then
      if delegated.source_checkpoint_run_id is not null
        or new.input_sha is distinct from root.initial_base_sha or new.input_ref is not null
        or (tg_op='INSERT' and exists(select 1 from public.session_git_heads where session_id=s.id)) then
        raise exception 'Git input does not match the current execution.' using errcode='23514';
      end if;
    else
      if new.source_checkpoint_run_id = delegated.source_checkpoint_run_id then
        selected := delegated;
        if tg_op='INSERT' and exists (select 1 from public.session_git_heads
          where session_id=s.id and workspace_id=s.workspace_id) then
          raise exception 'Git input does not match the current execution.' using errcode='23514';
        end if;
      else
        select * into selected from internal.checkpoint_execution_input(new.source_checkpoint_run_id,s.id,s.workspace_id);
        if tg_op='INSERT' and not exists(select 1 from public.session_git_heads
          where session_id=s.id and workspace_id=s.workspace_id and checkpoint_run_id=new.source_checkpoint_run_id) then
          raise exception 'Git input does not match the current execution.' using errcode='23514';
        end if;
      end if;
      if selected.repository_id is distinct from new.repository_id
        or selected.repository_full_name is distinct from new.repository_full_name
        or selected.base_branch is distinct from new.base_branch or selected.initial_base_sha is distinct from new.initial_base_sha
        or selected.input_sha is distinct from new.input_sha or selected.input_ref is distinct from new.input_ref then
        raise exception 'Git input does not match the current execution.' using errcode='23514';
      end if;
    end if;
    if new.pinned_run_id is null and new.pinned_attempt_count is null then
      if tg_op<>'INSERT' or j.status<>'queued' or s.phase_status not in ('in_progress','rejected','awaiting_review') then
        raise exception 'Git input does not match the current execution.' using errcode='23514';
      end if;
    else
      select * into r from public.agent_runs where id=new.pinned_run_id for update;
      if j.status not in ('started','running') or j.attempt_count is distinct from new.pinned_attempt_count
        or r.agent_job_id is distinct from j.id or r.workspace_id is distinct from s.workspace_id
        or r.session_id is distinct from s.id or r.stage_id is distinct from j.stage_id
        or r.attempt_count is distinct from j.attempt_count or r.status is distinct from 'running'
        or s.phase_status is distinct from 'in_progress' then
        raise exception 'Git input does not match the current execution.' using errcode='23514';
      end if;
    end if;
  else
    select * into pinned from public.session_job_git_inputs where job_id=new.job_id;
    select * into j from public.agent_jobs where id=new.job_id for update;
    select * into r from public.agent_runs where id=new.run_id for update;
    select * into d from public.session_source_deliveries where run_id=new.run_id;
    if pinned.pinned_run_id is null or pinned.pinned_attempt_count is null
      or pinned.session_id is distinct from s.id or pinned.workspace_id is distinct from s.workspace_id
      or pinned.repository_id is distinct from new.repository_id
      or pinned.repository_full_name is distinct from new.repository_full_name
      or pinned.initial_base_sha is distinct from new.initial_base_sha or pinned.input_sha is distinct from new.input_sha
      or (s.github_repository_id is not null and s.github_repository_id<>new.repository_id)
      or j.session_id is distinct from s.id or j.workspace_id is distinct from s.workspace_id
      or j.attempt_count is distinct from new.attempt_count or j.status not in ('started','running')
      or r.agent_job_id is distinct from j.id or r.workspace_id is distinct from s.workspace_id
      or r.session_id is distinct from s.id or r.stage_id is distinct from j.stage_id
      or r.attempt_count is distinct from j.attempt_count or r.status is distinct from 'success'
      or s.current_artifact_id is distinct from new.artifact_id
      or not exists(select 1 from public.session_artifacts a where a.id=new.artifact_id
        and a.workspace_id=s.workspace_id and a.session_id=s.id and a.stage_id=r.stage_id)
      or d.job_id is distinct from j.id or d.attempt_count is distinct from new.attempt_count
      or d.workspace_id is distinct from s.workspace_id or d.session_id is distinct from s.id
      or d.repository_id is distinct from new.repository_id or d.repository_full_name is distinct from new.repository_full_name
      or d.base_sha is distinct from new.input_sha or d.head_sha is distinct from new.output_sha
      or d.branch_name is distinct from r.branch_name
      or (d.base_sha=d.head_sha and new.output_ref is not null)
      or (d.base_sha<>d.head_sha and not exists(select 1 from public.session_checkpoint_publications p
        where p.run_id=r.id and p.status='claimed' and p.claim_id is not null
          and p.workspace_id=s.workspace_id and p.session_id=s.id and p.job_id=j.id and p.attempt_count=r.attempt_count
          and p.remote_verified_sha=d.head_sha and p.remote_verified_ref=p.retained_ref
          and p.retained_ref=new.output_ref and p.remote_verified_at is not null
          and p.lease_expires_at>clock_timestamp() and p.deadline_at>clock_timestamp()))
      or d.checkpoint_path is distinct from new.checkpoint_path or d.bundle_sha256 is distinct from new.bundle_sha256 then
      raise exception 'Git checkpoint does not match the accepted execution and artifact.' using errcode='23514';
    end if;
  end if;
  return new;
end;
$function$;

create or replace function internal.prepare_session_source_delivery(p_run_id uuid, p_repository_id uuid, p_base_branch text, p_base_sha text, p_head_sha text, p_checkpoint_path text, p_bundle_sha256 text, p_bundle_base64 text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
  if not found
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
  values(r.id,r.workspace_id,r.session_id,j.id,r.attempt_count,repository.id,installation,pinned.repository_full_name,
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

create or replace function internal.checkpoint_publication_is_current(p session_checkpoint_publications)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select exists(
    select 1 from public.sessions s
    join public.workspaces w on w.id=s.workspace_id
    join public.agent_jobs j on j.id=p.job_id and j.session_id=s.id and j.workspace_id=w.id
    join public.agent_runs r on r.id=p.run_id and r.agent_job_id=j.id and r.session_id=s.id and r.workspace_id=w.id
    join public.session_source_deliveries d on d.run_id=r.id and d.job_id=j.id and d.session_id=s.id and d.workspace_id=w.id
    join public.session_job_git_inputs i on i.job_id=j.id and i.session_id=s.id and i.workspace_id=w.id
    join public.github_repositories repo on repo.id=d.repository_id and repo.workspace_id=w.id and not repo.is_archived
    join public.github_installations installation on installation.id=repo.github_installation_id
      and installation.workspace_id=repo.workspace_id and not installation.suspended and installation.installation_id=d.installation_id
    where s.id=p.session_id and w.id=p.workspace_id and w.deletion_requested_at is null
      and s.archived_at is null and s.execution_exhausted_at is null and s.phase_status='in_progress'
      and s.current_stage_id=j.stage_id and s.current_artifact_version=p.expected_artifact_version
      and j.status in ('started','running') and j.attempt_count=p.attempt_count
      and r.status='running' and r.attempt_count=p.attempt_count and r.stage_id=j.stage_id
      and d.attempt_count=p.attempt_count and d.branch_name=r.branch_name
      and i.repository_id=d.repository_id and i.repository_full_name=d.repository_full_name
      and i.base_branch=d.base_branch and i.input_sha=d.base_sha
      and (s.github_repository_id is null or s.github_repository_id=d.repository_id)
      and (d.base_sha=d.head_sha or (d.bundle_sha256 is not null and (d.checkpoint_path is not null or d.bundle_base64 is not null)))
      and case when d.base_sha<>d.head_sha
        then internal.retained_checkpoint_ref_matches(p.retained_ref,r.id,d.head_sha)
        else p.retained_ref is null end
      and internal.factory_workflow_join_publication_is_current(p)
      and internal.factory_workflow_repair_publication_is_current(p,d)
  );
$function$;

-- Retained checkpoint cleanup.

create or replace function internal.claim_session_checkpoint_cleanup(p_run_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare candidate record; p public.session_checkpoint_publications; j public.agent_jobs; r public.agent_runs;
  d public.session_source_deliveries; pinned public.session_job_git_inputs; cleanup public.session_checkpoint_cleanup;
  repository public.github_repositories; claim uuid; blocked text;
begin
  perform internal.assert_checkpoint_publication_service();
  for candidate in select publication.run_id,publication.workspace_id,publication.session_id,publication.job_id
    from public.session_checkpoint_publications publication left join public.session_checkpoint_cleanup prior on prior.run_id=publication.run_id
    where (p_run_id is null or publication.run_id=p_run_id) and publication.status<>'adopted' and publication.retained_ref is not null
      and publication.deadline_at+interval '7 days'<=clock_timestamp()
      and (prior.run_id is null or (prior.status<>'deleted' and prior.next_attempt_at<=clock_timestamp()
        and (prior.status<>'claimed' or prior.lease_expires_at<=clock_timestamp())))
    order by publication.deadline_at,publication.run_id limit 100
  loop
    perform 1 from public.workspaces where id=candidate.workspace_id and deletion_requested_at is null for share skip locked;
    if not found then continue; end if;
    perform 1 from public.sessions where id=candidate.session_id for no key update skip locked;
    if not found then continue; end if;
    select * into j from public.agent_jobs where id=candidate.job_id for update skip locked;
    if not found then continue; end if;
    select * into r from public.agent_runs where id=candidate.run_id for update skip locked;
    if not found then continue; end if;
    select * into p from public.session_checkpoint_publications where run_id=candidate.run_id for update skip locked;
    if not found or p.status='adopted' or p.artifact_id is not null or p.deadline_at+interval '7 days'>clock_timestamp()
      or r.status='success' or exists(select 1 from public.session_git_checkpoints where run_id=p.run_id) then continue; end if;
    select * into d from public.session_source_deliveries where run_id=p.run_id;
    select * into pinned from public.session_job_git_inputs where job_id=p.job_id;
    if not found or p.workspace_id<>j.workspace_id or p.session_id<>j.session_id or r.agent_job_id is distinct from j.id
      or r.workspace_id<>p.workspace_id or r.session_id<>p.session_id or r.attempt_count is distinct from p.attempt_count
      or d.workspace_id<>p.workspace_id or d.session_id<>p.session_id or d.job_id<>p.job_id
      or d.attempt_count<>p.attempt_count or d.base_sha=d.head_sha
      or not internal.retained_checkpoint_ref_matches(p.retained_ref,p.run_id,d.head_sha) then continue; end if;
    perform pg_catalog.pg_advisory_xact_lock(internal.checkpoint_cleanup_lock_key(pinned.repository_id,d.head_sha));
    select * into cleanup from public.session_checkpoint_cleanup where run_id=p.run_id for update;
    if found and (cleanup.status='deleted' or cleanup.next_attempt_at>clock_timestamp()
      or (cleanup.status='claimed' and cleanup.lease_expires_at>clock_timestamp())) then continue; end if;
    blocked:=null;
    if p.lease_expires_at>clock_timestamp() then blocked:='live_publication_lease'; end if;
    if blocked is null and j.attempt_count=p.attempt_count and j.status in ('started','running') and r.status in ('queued','started','running') then
      perform public.fail_session_job_attempt(j.id,p.attempt_count,'Checkpoint candidate expired before adoption.',false,0,p.run_id);
      select * into j from public.agent_jobs where id=j.id;
      select * into r from public.agent_runs where id=p.run_id;
    end if;
    if blocked is null and j.attempt_count=p.attempt_count and r.status in ('queued','started','running') then blocked:='live_execution'; end if;
    if blocked is null then
      update public.session_checkpoint_publications set status='stale',claim_id=null,lease_expires_at=null,last_error_code='publication_deadline_exceeded'
        where run_id=p.run_id;
      p.status:='stale';
    end if;
    select repo.* into repository from public.github_repositories repo
      join public.github_installations installation on installation.id=repo.github_installation_id
      where repo.id=pinned.repository_id and repo.workspace_id=p.workspace_id and not repo.is_archived
        and installation.workspace_id=p.workspace_id and not installation.suspended
        and repo.repo_id between 1 and 9007199254740991;
    if not found and blocked is null then blocked:='repository_unavailable'; end if;
    if cleanup.run_id is null then
      insert into public.session_checkpoint_cleanup(run_id,workspace_id,session_id,job_id,attempt_count,repository_id,
        repository_full_name,github_repository_id,retained_ref,expected_sha,eligible_after)
      values(p.run_id,p.workspace_id,p.session_id,p.job_id,p.attempt_count,pinned.repository_id,pinned.repository_full_name,
        repository.repo_id,p.retained_ref,d.head_sha,p.deadline_at+interval '7 days') returning * into cleanup;
    end if;
    if cleanup.github_repository_id is null or (repository.id is not null and cleanup.github_repository_id<>repository.repo_id) then
      blocked:=coalesce(blocked,'repository_identity_unknown');
    end if;
    if blocked is null and internal.checkpoint_cleanup_ref_is_protected(cleanup.repository_id,cleanup.expected_sha,cleanup.retained_ref,cleanup.run_id) then
      blocked:='referenced';
    end if;
    if blocked is not null then
      update public.session_checkpoint_cleanup set status='blocked',claim_id=null,lease_expires_at=null,last_error_code=blocked,
        next_attempt_at=clock_timestamp()+interval '1 hour' where run_id=p.run_id;
      continue;
    end if;
    claim:=pg_catalog.gen_random_uuid();
    update public.session_checkpoint_cleanup set status='claimed',claim_id=claim,lease_expires_at=clock_timestamp()+interval '2 minutes',
      cleanup_attempt_count=cleanup_attempt_count+1,last_error_code=null where run_id=p.run_id;
    return claim;
  end loop;
  return null;
end;
$function$;

create or replace function internal.assert_session_checkpoint_cleanup_claim(p_run_id uuid, p_claim_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform internal.assert_checkpoint_publication_service();
  return exists(select 1 from public.session_checkpoint_cleanup c
    join public.session_checkpoint_publications p on p.run_id=c.run_id
    join public.agent_runs r on r.id=c.run_id join public.agent_jobs j on j.id=c.job_id
    join public.workspaces w on w.id=c.workspace_id
    join public.github_repositories repo on repo.id=c.repository_id and repo.workspace_id=c.workspace_id
    join public.github_installations installation on installation.id=repo.github_installation_id and installation.workspace_id=c.workspace_id
    where c.run_id=p_run_id and c.claim_id=p_claim_id and p_claim_id is not null and c.status='claimed'
      and c.lease_expires_at>clock_timestamp() and c.eligible_after<=clock_timestamp()
      and w.deletion_requested_at is null and not repo.is_archived and not installation.suspended
      and repo.repo_id=c.github_repository_id
      and p.status='stale' and p.artifact_id is null and p.retained_ref=c.retained_ref
      and p.deadline_at+interval '7 days'<=clock_timestamp() and r.status<>'success'
      and not (j.attempt_count=c.attempt_count and r.status in ('queued','started','running'))
      and not internal.checkpoint_cleanup_ref_is_protected(c.repository_id,c.expected_sha,c.retained_ref,c.run_id));
end;
$function$;

-- Canonical pull requests.

create or replace function internal.claim_session_pr_sync_before_release(p_session_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        and i.workspace_id=sync.workspace_id and not i.suspended) then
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

create or replace function internal.begin_session_pr_sync_observation(p_operation_id uuid, p_claim_id uuid, p_pr_number integer, p_pr_url text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare operation public.session_pr_operations; epoch public.session_pr_epochs; observation uuid;
begin
  operation:=internal.lock_session_pr_operation(p_operation_id);
  if operation.id is null or not internal.assert_session_pr_sync_claim(p_operation_id,p_claim_id) then return null; end if;
  select * into epoch from public.session_pr_epochs where id=operation.epoch_id;
  if p_pr_number is null or p_pr_number<=0
    or not internal.session_pr_url_is_canonical(epoch,p_pr_number,p_pr_url) then
    raise exception 'Invalid canonical PR snapshot.' using errcode='22023';
  end if;
  if epoch.pr_number is not null and epoch.pr_number<>p_pr_number then
    raise exception 'Canonical PR identity does not match the pinned epoch.' using errcode='23514';
  end if;
  observation:=pg_catalog.gen_random_uuid();
  update public.session_pr_epochs set pr_number=p_pr_number,pr_url=p_pr_url,observation_id=observation where id=epoch.id;
  update public.session_pr_sync set status='pending',updated_at=clock_timestamp() where session_id=operation.session_id;
  return observation;
end;
$function$;

create or replace function internal.finish_session_pr_sync_before_release(p_operation_id uuid, p_claim_id uuid, p_observed_head_sha text, p_observed_fence_sha text, p_pr_number integer, p_pr_url text, p_pr_state text, p_is_draft boolean, p_pr_head_sha text, p_pr_updated_at timestamp with time zone, p_observation_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare operation public.session_pr_operations; epoch public.session_pr_epochs; sync public.session_pr_sync; terminal boolean;
begin
  operation:=internal.lock_session_pr_operation(p_operation_id);
  if operation.id is null then return false; end if;
  if operation.receipted_at is not null then
    return operation.claim_id is not distinct from p_claim_id and p_claim_id is not null
      and operation.receipt_head_sha is not distinct from p_observed_head_sha
      and operation.receipt_fence_sha is not distinct from p_observed_fence_sha
      and operation.receipt_pr_number is not distinct from p_pr_number
      and operation.receipt_pr_state is not distinct from p_pr_state
      and operation.receipt_pr_head_sha is not distinct from p_pr_head_sha
      and p_observation_id is not null and operation.receipt_observation_id=p_observation_id;
  end if;
  select * into sync from public.session_pr_sync where session_id=operation.session_id;
  select * into epoch from public.session_pr_epochs where id=operation.epoch_id;
  if operation.status<>'claimed' or operation.claim_id is distinct from p_claim_id or p_claim_id is null
    or operation.lease_expires_at<=clock_timestamp() or sync.current_epoch_id is distinct from epoch.id
    or not internal.session_pr_is_eligible(operation.session_id,operation.workspace_id) then return false; end if;
  if p_pr_number is null or p_pr_number<=0
    or not internal.session_pr_url_is_canonical(epoch,p_pr_number,p_pr_url)
    or p_pr_state is null or p_pr_state not in ('open','closed','merged') or p_is_draft is null
    or p_pr_updated_at is null or not isfinite(p_pr_updated_at)
    or (p_pr_head_sha is not null and p_pr_head_sha !~ '^[a-f0-9]{40}$') then
    raise exception 'Invalid canonical PR snapshot.' using errcode='22023';
  end if;
  if epoch.pr_number is not null and epoch.pr_number<>p_pr_number then
    raise exception 'Canonical PR identity does not match the pinned epoch.' using errcode='23514';
  end if;
  if epoch.pr_state='merged' and p_pr_state<>'merged' then return false; end if;
  if epoch.pr_state='closed' and p_pr_state='open' then return false; end if;
  if p_observation_id is null or epoch.observation_id is distinct from p_observation_id
    or p_pr_updated_at<epoch.pr_updated_at then return false; end if;
  terminal:=p_pr_state in ('closed','merged');
  if not terminal and (p_observed_head_sha is distinct from operation.desired_sha
    or p_observed_fence_sha is distinct from operation.desired_fence_sha) then
    raise exception 'Exact canonical head and operation fence proof are required.' using errcode='23514';
  end if;
  if not terminal and p_pr_head_sha is null then
    raise exception 'Exact canonical PR head observation is required.' using errcode='23514';
  end if;
  update public.session_pr_epochs set pr_number=p_pr_number,pr_url=p_pr_url,pr_state=p_pr_state,is_draft=p_is_draft,
    pr_updated_at=greatest(pr_updated_at,p_pr_updated_at),pr_head_sha=p_pr_head_sha,observation_id=null,
    acknowledged_head_sha=case when terminal then acknowledged_head_sha else p_observed_head_sha end,
    acknowledged_fence_sha=case when terminal then acknowledged_fence_sha else p_observed_fence_sha end
    where id=epoch.id;
  insert into public.session_pull_requests(session_id,workspace_id,github_repository_id,branch_name,pull_request_number,
    pull_request_url,pull_request_state,is_draft,github_updated_at)
  values(operation.session_id,operation.workspace_id,epoch.repository_id,epoch.branch_name,p_pr_number,p_pr_url,p_pr_state,p_is_draft,p_pr_updated_at)
  on conflict(workspace_id,branch_name) do update set pull_request_number=excluded.pull_request_number,
    pull_request_url=excluded.pull_request_url,pull_request_state=excluded.pull_request_state,is_draft=excluded.is_draft,
    github_updated_at=greatest(session_pull_requests.github_updated_at,excluded.github_updated_at)
    where session_pull_requests.session_id=excluded.session_id
      and session_pull_requests.github_repository_id is not distinct from excluded.github_repository_id;
  if not found then raise exception 'Canonical PR metadata belongs to another session.' using errcode='23514'; end if;
  update public.session_pr_operations set status=case when terminal then 'terminal' else 'succeeded' end,
    receipt_head_sha=p_observed_head_sha,receipt_fence_sha=p_observed_fence_sha,receipt_pr_number=p_pr_number,
    receipt_pr_head_sha=p_pr_head_sha,receipt_pr_state=p_pr_state,receipt_observation_id=p_observation_id,receipted_at=clock_timestamp()
    where id=operation.id;
  update public.session_pr_sync set observed_head_sha=p_observed_head_sha,observed_fence_sha=p_observed_fence_sha,
    observed_pr_head_sha=p_pr_head_sha,
    status=case when terminal then 'successor_required'
      when p_pr_head_sha<>operation.desired_sha then 'conflict'
      when target_generation=operation.target_generation and desired_checkpoint_run_id=operation.checkpoint_run_id then 'synced'
      else 'pending' end,
    last_error_code=case when terminal then 'successor_required' when p_pr_head_sha<>operation.desired_sha then 'pr_head_mismatch' else null end,
    next_attempt_at=clock_timestamp(),updated_at=clock_timestamp() where session_id=operation.session_id;
  if clock_timestamp()>=operation.lease_expires_at then
    raise exception 'Canonical PR operation lease expired before receipt.' using errcode='57014';
  end if;
  if terminal or p_pr_head_sha<>operation.desired_sha
    or (sync.target_generation=operation.target_generation and sync.desired_checkpoint_run_id=operation.checkpoint_run_id) then
    perform internal.promote_session_pending_review(operation.session_id);
  end if;
  return true;
end;
$function$;

create or replace function internal.finish_session_pr_observation(p_observation_id uuid, p_pr_url text, p_pr_state text, p_is_draft boolean, p_pr_head_sha text, p_pr_updated_at timestamp with time zone)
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
  -- The saved URL, or the one GitHub gives the pull request after a rename.
  if (p_pr_url is distinct from epoch.pr_url
      and not internal.session_pr_url_is_canonical(epoch,epoch.pr_number,p_pr_url))
    or p_pr_state is null or p_pr_state not in ('open','closed','merged')
    or p_is_draft is null or p_pr_updated_at is null or not isfinite(p_pr_updated_at)
    or (p_pr_head_sha is not null and p_pr_head_sha !~ '^[a-f0-9]{40}$')
    or (p_pr_state='open' and p_pr_head_sha is null) then
    raise exception 'Invalid canonical PR snapshot.' using errcode='22023';
  end if;
  if p_pr_updated_at<epoch.pr_updated_at or (epoch.pr_state='merged' and p_pr_state<>'merged')
    or (epoch.pr_state='closed' and p_pr_state='open') then return false; end if;
  update public.session_pr_epochs set pr_url=p_pr_url,pr_state=p_pr_state,is_draft=p_is_draft,pr_updated_at=p_pr_updated_at,
    pr_head_sha=p_pr_head_sha,observation_id=null where id=epoch.id;
  update public.session_pull_requests set pull_request_url=p_pr_url,pull_request_state=p_pr_state,is_draft=p_is_draft,
    github_updated_at=p_pr_updated_at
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

create or replace function internal.guard_session_pr_protocol()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if tg_op='DELETE' then
    if not exists(select 1 from public.sessions where id=old.session_id)
      or not exists(select 1 from public.workspaces where id=old.workspace_id) then return old; end if;
    raise exception 'Canonical PR history is retained until session cleanup.' using errcode='23514';
  end if;
  if tg_op='UPDATE' and (not exists(select 1 from public.sessions where id=old.session_id)
    or not exists(select 1 from public.workspaces where id=old.workspace_id)) then return new; end if;
  if not exists(select 1 from public.sessions where id=new.session_id and workspace_id=new.workspace_id) then
    raise exception 'Canonical PR scope does not match its session.' using errcode='23514';
  end if;
  if tg_op='UPDATE' then
    if new.session_id is distinct from old.session_id or new.workspace_id is distinct from old.workspace_id then
      raise exception 'Canonical PR identity is immutable.' using errcode='23514';
    end if;
    if tg_table_name='session_pr_epochs' then
      if new.id is distinct from old.id or new.epoch_number is distinct from old.epoch_number
        or (new.repository_id is distinct from old.repository_id and new.repository_id is not null)
        or new.repository_full_name is distinct from old.repository_full_name
        or new.github_repository_id is distinct from old.github_repository_id
        or new.base_branch is distinct from old.base_branch or new.branch_name is distinct from old.branch_name
        or new.fence_branch is distinct from old.fence_branch or new.created_at is distinct from old.created_at
        or (old.pr_number is not null and (new.pr_number is distinct from old.pr_number
          -- The URL may only follow a rename of the same repository.
          or (new.pr_url is distinct from old.pr_url
            and not internal.session_pr_url_is_canonical(new,new.pr_number,new.pr_url))))
        or (old.pr_state='merged' and new.pr_state is distinct from 'merged')
        or (old.pr_state='closed' and new.pr_state is distinct from 'closed' and new.pr_state is distinct from 'merged') then
        raise exception 'Canonical PR epoch identity and terminal state are immutable.' using errcode='23514';
      end if;
    elsif tg_table_name='session_pr_operations' then
      if new.id is distinct from old.id or new.epoch_id is distinct from old.epoch_id
        or new.checkpoint_run_id is distinct from old.checkpoint_run_id or new.target_generation is distinct from old.target_generation
        or new.desired_sha is distinct from old.desired_sha or new.source_ref is distinct from old.source_ref
        or new.expected_head_sha is distinct from old.expected_head_sha or new.expected_fence_sha is distinct from old.expected_fence_sha
        or new.desired_fence_sha is distinct from old.desired_fence_sha or new.fence_commit_body is distinct from old.fence_commit_body
        or new.created_at is distinct from old.created_at
        or (old.receipted_at is not null and (new.receipted_at is distinct from old.receipted_at
          or new.receipt_head_sha is distinct from old.receipt_head_sha or new.receipt_fence_sha is distinct from old.receipt_fence_sha
          or new.receipt_pr_number is distinct from old.receipt_pr_number or new.receipt_pr_head_sha is distinct from old.receipt_pr_head_sha
          or new.receipt_pr_state is distinct from old.receipt_pr_state
          or new.receipt_observation_id is distinct from old.receipt_observation_id or new.status is distinct from old.status)) then
        raise exception 'Canonical PR operation and accepted receipt are immutable.' using errcode='23514';
      end if;
    end if;
  end if;
  if tg_table_name='session_pr_sync' then
    if not exists(select 1 from public.session_git_heads h where h.session_id=new.session_id and h.workspace_id=new.workspace_id
      and h.checkpoint_run_id=new.desired_checkpoint_run_id) then
      raise exception 'Canonical PR target is not the accepted session checkpoint.' using errcode='23514';
    end if;
    if new.current_epoch_id is not null and not exists(select 1 from public.session_pr_epochs e
      where e.id=new.current_epoch_id and e.session_id=new.session_id and e.workspace_id=new.workspace_id) then
      raise exception 'Canonical PR epoch belongs to another session.' using errcode='23514';
    end if;
  elsif tg_table_name='session_pr_epochs' then
    if not exists(select 1 from public.session_git_roots r where r.session_id=new.session_id and r.workspace_id=new.workspace_id
      and r.repository_full_name=new.repository_full_name and r.base_branch=new.base_branch
      and (new.repository_id is null or r.repository_id=new.repository_id))
      or new.branch_name<>'wallie/sessions/'||new.session_id::text||'/'||new.id::text
      or (tg_op='INSERT' and new.fence_branch<>'refs/wallie/fences/'||new.id::text) then
      raise exception 'Canonical PR epoch does not match its session repository.' using errcode='23514';
    end if;
  elsif tg_table_name='session_pr_operations' then
    if not exists(select 1 from public.session_pr_epochs e join public.session_git_checkpoints c on c.run_id=new.checkpoint_run_id
      where e.id=new.epoch_id and e.session_id=new.session_id and e.workspace_id=new.workspace_id
        and c.session_id=new.session_id and c.workspace_id=new.workspace_id
        and (e.repository_id is null or c.repository_id=e.repository_id) and c.repository_full_name=e.repository_full_name
        and c.output_sha=new.desired_sha) then
      raise exception 'Canonical PR operation does not match its checkpoint and epoch.' using errcode='23514';
    end if;
  end if;
  return new;
end;
$function$;

-- Readiness, merge and review replies: GitHub is read under the current name, and
-- an observation is recorded under the epoch's saved one.

create or replace function internal.github_pr_refresh_context(p_session_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'session_id',s.id,'workspace_id',s.workspace_id,'policy_revision_id',revision.id,
    'requirements',revision.requirements,'artifact_review_revision',s.artifact_review_revision,
    'checkpoint_run_id',h.checkpoint_run_id,'repository_id',e.repository_id,
    'repository_full_name',repo.full_name,'github_repository_id',e.github_repository_id,
    'installation_id',installation.installation_id,'installation_suspended',installation.suspended,
    'repository_archived',repo.is_archived,'pr_epoch_id',e.id,'pr_number',e.pr_number,
    'branch_name',e.branch_name,'base_branch',e.base_branch,
    'sync_generation',sync.target_generation,'github_event_revision',coalesce(watermark.revision,0))
  from public.sessions s
  join public.workspaces workspace on workspace.id=s.workspace_id and workspace.deletion_requested_at is null
  left join public.delivery_policies p on p.pipeline_id=s.pipeline_id and p.workspace_id=s.workspace_id
    and not s.execute_pinned_definition
  join public.delivery_policy_revisions revision on revision.id=case when s.execute_pinned_definition then s.pinned_delivery_policy_revision_id else p.current_revision_id end
    and revision.workspace_id=s.workspace_id and revision.pipeline_id=s.pipeline_id
  join public.session_pr_sync sync on sync.session_id=s.id and sync.workspace_id=s.workspace_id
  join public.session_pr_epochs e on e.id=sync.current_epoch_id and e.session_id=s.id and e.workspace_id=s.workspace_id
  join public.session_git_heads h on h.session_id=s.id and h.workspace_id=s.workspace_id
  join public.session_git_checkpoints c on c.run_id=h.checkpoint_run_id and c.workspace_id=s.workspace_id
    and c.session_id=s.id and c.repository_id=e.repository_id and c.repository_full_name=e.repository_full_name
  join public.github_repositories repo on repo.id=e.repository_id and repo.workspace_id=s.workspace_id
    and repo.repo_id=e.github_repository_id
  join public.github_installations installation on installation.id=repo.github_installation_id
    and installation.workspace_id=s.workspace_id
  left join public.github_pr_refresh_watermarks watermark on watermark.repository_id=repo.id and watermark.workspace_id=s.workspace_id
  where s.id=p_session_id and s.archived_at is null and e.pr_number is not null
    and revision.requirements->>'deliveryMode'='code';
$function$;

create or replace function public.finish_github_pr_refresh(p_session_id uuid, p_claim_token uuid, p_head_sha text DEFAULT NULL::text, p_base_sha text DEFAULT NULL::text, p_payload jsonb DEFAULT NULL::jsonb, p_error_code text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare q public.session_pr_refresh_queue; snapshot jsonb; observation public.session_pr_verification_observations; workspace uuid;
begin
  select workspace_id into workspace from public.sessions where id=p_session_id;
  perform 1 from public.workspaces where id=workspace and deletion_requested_at is null for share;
  if not found then return false; end if;
  perform 1 from public.sessions where id=p_session_id and archived_at is null for no key update;
  if not found then return false; end if;
  select * into q from public.session_pr_refresh_queue where session_id=p_session_id for update;
  if not found or q.claim_token is distinct from p_claim_token or p_claim_token is null
    or q.lease_expires_at<=clock_timestamp() then return false; end if;
  snapshot:=internal.github_pr_refresh_context(p_session_id);
  if q.claim_generation is distinct from q.requested_generation or snapshot is distinct from q.context then
    update public.session_pr_refresh_queue set status='pending',claim_token=null,claim_generation=null,
      lease_expires_at=null,last_error_code=null,next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
      where session_id=p_session_id;
    return false;
  end if;
  if p_error_code is not null then
    if p_error_code !~ '^[a-z][a-z0-9_]{0,63}$' then raise exception 'Invalid GitHub refresh error.' using errcode='22023'; end if;
    update public.session_pr_refresh_queue set status='error',claim_token=null,claim_generation=null,lease_expires_at=null,
      last_error_code=p_error_code,next_attempt_at=clock_timestamp()+make_interval(secs=>least(900,30*power(2,least(greatest(attempt_count-1,0),5)))::integer),
      updated_at=clock_timestamp() where session_id=p_session_id;
    return true;
  end if;
  if p_head_sha is null or p_head_sha !~ '^[a-f0-9]{40}$' or p_base_sha is null or p_base_sha !~ '^[a-f0-9]{40}$'
    or p_payload is null or jsonb_typeof(p_payload)<>'object' or pg_column_size(p_payload)>262144
    or (snapshot->>'installation_suspended')::boolean or (snapshot->>'repository_archived')::boolean then
    raise exception 'Invalid GitHub refresh receipt.' using errcode='22023'; end if;
  observation:=public.record_pr_verification_observation(q.workspace_id,p_session_id,
    (snapshot->>'policy_revision_id')::uuid,(snapshot->>'repository_id')::uuid,
    (select repository_full_name from public.session_pr_epochs where id=(snapshot->>'pr_epoch_id')::uuid),
    (snapshot->>'pr_epoch_id')::uuid,(snapshot->>'pr_number')::integer,p_head_sha,p_base_sha,
    (snapshot->>'checkpoint_run_id')::uuid,(snapshot->>'artifact_review_revision')::bigint,'github',p_payload,clock_timestamp());
  update public.session_pr_refresh_queue set status='current',claim_token=null,claim_generation=null,lease_expires_at=null,
    last_error_code=null,last_observation_id=observation.id,attempt_count=0,
    next_attempt_at=clock_timestamp()+make_interval(secs=>least(300,greatest(30,(snapshot->'requirements'->>'freshnessSeconds')::integer/2))),
    updated_at=clock_timestamp() where session_id=p_session_id;
  return true;
end;
$function$;

create or replace view public.session_pr_verification_currentness with (security_invoker = true) as
 SELECT r.id,
    r.workspace_id,
    r.session_id,
    r.observation_id,
    r.state,
    r.blockers,
    r.created_at,
    COALESCE(((s.archived_at IS NULL) AND (workspace.deletion_requested_at IS NULL) AND (
        CASE
            WHEN s.execute_pinned_definition THEN s.pinned_delivery_policy_revision_id
            ELSE p.current_revision_id
        END = o.policy_revision_id) AND (s.artifact_review_revision = o.artifact_review_revision) AND (o.observed_at <= (statement_timestamp() + '00:00:05'::interval)) AND (o.observed_at > (statement_timestamp() - make_interval(secs => (((revision.requirements ->> 'freshnessSeconds'::text))::integer)::double precision))) AND
        CASE
            WHEN ((revision.requirements ->> 'deliveryMode'::text) = 'analysis'::text) THEN (o.pr_epoch_id IS NULL)
            ELSE ((repo.id = o.repository_id) AND (repo.workspace_id = o.workspace_id) AND (repo.repo_id = e.github_repository_id) AND (NOT repo.is_archived) AND (installation.id = repo.github_installation_id) AND (installation.workspace_id = o.workspace_id) AND (NOT installation.suspended) AND (sync.current_epoch_id = o.pr_epoch_id) AND (sync.status = 'synced'::text) AND (sync.desired_checkpoint_run_id = o.checkpoint_run_id) AND (h.checkpoint_run_id = o.checkpoint_run_id) AND (e.pr_number = o.pr_number) AND (e.pr_head_sha = o.head_sha) AND (e.repository_id = o.repository_id) AND (e.repository_full_name = o.repository_full_name) AND (c.repository_id = o.repository_id) AND (c.repository_full_name = o.repository_full_name) AND (c.output_sha = o.head_sha) AND (q.status = 'current'::text) AND (github.head_sha = o.head_sha) AND (github.base_sha = o.base_sha) AND (github.observed_at <= (statement_timestamp() + '00:00:05'::interval)) AND (github.observed_at > (statement_timestamp() - make_interval(secs => (((revision.requirements ->> 'freshnessSeconds'::text))::integer)::double precision))) AND (github.policy_revision_id = o.policy_revision_id) AND (github.pr_epoch_id = o.pr_epoch_id) AND (github.checkpoint_run_id = o.checkpoint_run_id) AND (github.artifact_review_revision = o.artifact_review_revision) AND (github.created_at <= o.created_at) AND (((q.context ->> 'sync_generation'::text))::bigint = sync.target_generation) AND (COALESCE(((q.context ->> 'github_event_revision'::text))::bigint, (0)::bigint) = COALESCE(watermark.revision, (0)::bigint)))
        END), false) AS is_current
   FROM ((((((((((((((public.session_pr_verification_results r
     JOIN public.session_pr_verification_observations o ON ((o.id = r.observation_id)))
     JOIN public.sessions s ON ((s.id = r.session_id)))
     JOIN public.workspaces workspace ON ((workspace.id = s.workspace_id)))
     JOIN public.delivery_policy_revisions revision ON ((revision.id = o.policy_revision_id)))
     LEFT JOIN public.delivery_policies p ON (((p.pipeline_id = s.pipeline_id) AND (p.workspace_id = s.workspace_id) AND (NOT s.execute_pinned_definition))))
     LEFT JOIN public.session_pr_sync sync ON ((sync.session_id = s.id)))
     LEFT JOIN public.session_pr_epochs e ON ((e.id = sync.current_epoch_id)))
     LEFT JOIN public.session_git_heads h ON ((h.session_id = s.id)))
     LEFT JOIN public.session_git_checkpoints c ON ((c.run_id = o.checkpoint_run_id)))
     LEFT JOIN public.github_repositories repo ON ((repo.id = o.repository_id)))
     LEFT JOIN public.github_installations installation ON ((installation.id = repo.github_installation_id)))
     LEFT JOIN public.session_pr_refresh_queue q ON ((q.session_id = s.id)))
     LEFT JOIN public.github_pr_refresh_watermarks watermark ON (((watermark.repository_id = repo.id) AND (watermark.workspace_id = s.workspace_id))))
     LEFT JOIN public.session_pr_verification_observations github ON ((github.id = q.last_observation_id)));

create or replace function public.claim_session_pr_merge_requests(p_limit integer DEFAULT 5, p_session_id uuid DEFAULT NULL::uuid)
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
      'epochId', epoch.id, 'repositoryId', repository.id, 'repositoryFullName', repository.full_name,
      'githubRepositoryId', epoch.github_repository_id, 'branchName', epoch.branch_name,
      'baseBranch', epoch.base_branch, 'prNumber', target.pr_number, 'prUrl', epoch.pr_url,
      'expectedHeadSha', target.expected_head_sha, 'mergeMethod', target.merge_method,
      'attempt', target.attempt_count + 1, 'deadlineAt', target.deadline_at));
  end loop;
  return claims;
end;
$function$;

create or replace function public.claim_session_review_thread_write_backs(p_limit integer DEFAULT 10)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare candidate record; target public.session_review_thread_dispositions; repair public.session_review_repairs;
  owner public.sessions; sync public.session_pr_sync; epoch public.session_pr_epochs;
  produced public.session_git_checkpoints; head_run uuid; repository public.github_repositories;
  installation public.github_installations; token uuid; claims jsonb := '[]'::jsonb;
  batch integer := least(greatest(coalesce(p_limit,10),1),50);
begin
  perform internal.assert_checkpoint_publication_service();
  for candidate in
    select d.id, d.session_id from public.session_review_thread_dispositions d
    join public.session_review_repairs r on r.id=d.repair_id
    where d.write_back_status='pending' and r.outcome <> 'started'
      and (d.write_back_claimed_until is null or d.write_back_claimed_until <= clock_timestamp())
      and (d.write_back_next_at is null or d.write_back_next_at <= clock_timestamp())
    order by d.updated_at, d.id limit batch*4
  loop
    exit when jsonb_array_length(claims) >= batch;
    perform 1 from public.sessions where id=candidate.session_id for no key update skip locked;
    if not found then continue; end if;
    select * into target from public.session_review_thread_dispositions where id=candidate.id for update skip locked;
    if not found or target.write_back_status is distinct from 'pending'
      or (target.write_back_claimed_until is not null and target.write_back_claimed_until > clock_timestamp()) then
      continue;
    end if;
    -- Every claim spends an attempt, including one whose lease expired
    -- without being settled (a worker that died or timed out mid-write), so
    -- an abandoned write-back is never leased again past the limit.
    if target.write_back_attempts >= internal.review_thread_write_back_attempt_limit() then
      update public.session_review_thread_dispositions set write_back_status='failed',
        write_back_error='write_back_attempts_exhausted',write_back_claim_token=null,write_back_claimed_until=null,
        updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    select * into repair from public.session_review_repairs where id=target.repair_id;
    select * into owner from public.sessions where id=target.session_id;
    if repair.outcome <> 'completed' then
      update public.session_review_thread_dispositions set write_back_status='skipped',
        write_back_error='repair_not_published',updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    select * into produced from public.session_git_checkpoints c where c.job_id=repair.job_id;
    select heads.checkpoint_run_id into head_run from public.session_git_heads heads where heads.session_id=owner.id;
    if produced.run_id is null or owner.archived_at is not null or head_run is distinct from produced.run_id then
      update public.session_review_thread_dispositions set write_back_status='skipped',
        write_back_error='head_superseded',updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    -- A report recorded before the publishing attempt started came from an
    -- earlier attempt of the job whose work was discarded. It says nothing
    -- about the published commit, so the thread is unaddressed again and is
    -- never replied to or resolved.
    if target.recorded_at < (select r.started_at from public.agent_runs r where r.id=produced.run_id) then
      update public.session_review_thread_dispositions set disposition=null,reason=null,recorded_at=null,
        write_back_status=null,write_back_claim_token=null,write_back_claimed_until=null,write_back_next_at=null,
        updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    select * into sync from public.session_pr_sync where session_id=owner.id;
    select * into epoch from public.session_pr_epochs where id=sync.current_epoch_id and session_id=owner.id;
    if epoch.id is null or epoch.pr_state in ('closed','merged') or epoch.pr_number is distinct from repair.pr_number then
      update public.session_review_thread_dispositions set write_back_status='skipped',
        write_back_error='pull_request_unavailable',updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    -- Not yet synchronized to the repaired commit: wait, out of the way.
    if sync.status is distinct from 'synced' or epoch.pr_head_sha is distinct from produced.output_sha then
      update public.session_review_thread_dispositions set updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    select * into repository from public.github_repositories where id=epoch.repository_id;
    select * into installation from public.github_installations where id=repository.github_installation_id;
    if repository.id is null or installation.id is null or repository.repo_id is distinct from epoch.github_repository_id then
      update public.session_review_thread_dispositions set write_back_status='failed',
        write_back_error='github_repository_unavailable',updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    token := gen_random_uuid();
    update public.session_review_thread_dispositions set write_back_claim_token=token,
      write_back_claimed_until=clock_timestamp()+interval '3 minutes',
      write_back_attempts=write_back_attempts+1,addressed_sha=produced.output_sha,updated_at=clock_timestamp()
    where id=target.id;
    claims := claims || jsonb_build_array(jsonb_build_object(
      'id',target.id,'claimToken',token,'sessionId',owner.id,'workspaceId',owner.workspace_id,
      'threadId',target.thread_id,'rootCommentId',target.root_comment_id,
      'disposition',target.disposition,'reason',target.reason,'commitSha',produced.output_sha,
      'prNumber',epoch.pr_number,'repositoryFullName',repository.full_name,
      'githubRepositoryId',epoch.github_repository_id,'installationId',installation.installation_id,
      'installationSuspended',installation.suspended,'repositoryArchived',coalesce(repository.is_archived,false),
      'replyCommentId',target.reply_comment_id,'lastCommentId',target.last_comment_id,
      'attempt',target.write_back_attempts+1));
  end loop;
  return claims;
end;
$function$;

-- Secondary repositories of a workflow.

create or replace function public.pin_factory_workflow_branch_repository_base(p_root_session_id uuid, p_workspace_id uuid, p_factory_id uuid, p_group_id uuid, p_expected_generation bigint, p_repository_id uuid, p_installation_id uuid, p_installation_numeric_id bigint, p_repository_numeric_id bigint, p_base_branch text, p_observed_sha text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  execution internal.factory_workflow_executions;
  manifest internal.factory_workflow_branch_groups;
  head internal.factory_workflow_secondary_repository_heads;
  connection record;
  prior internal.factory_workflow_branch_repository_bases;
begin
  perform internal.assert_checkpoint_publication_service();
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  perform internal.assert_factory_accepts_work(p_workspace_id, p_factory_id);
  perform 1 from public.sessions owner
  where (owner.id, owner.workspace_id, owner.factory_id) = (p_root_session_id, p_workspace_id, p_factory_id)
  for no key update;
  select state.* into execution from internal.factory_workflow_executions state
  where (state.root_session_id, state.workspace_id, state.factory_id, state.generation, state.lifecycle_status) =
    (p_root_session_id, p_workspace_id, p_factory_id, p_expected_generation, 'running') for no key update;
  if not found then return false; end if;
  select groups.* into manifest from internal.factory_workflow_branch_groups groups
  where (groups.root_session_id, groups.group_id) = (p_root_session_id, p_group_id);
  if not found or (internal.lock_factory_workflow_branch_repository_writer(execution, manifest, p_repository_id)).grant_id
      is null then return false; end if;
  select * into connection from internal.read_factory_workflow_repository_installation(p_workspace_id, p_factory_id, p_repository_id);
  if not found or (connection.installation_id, connection.installation_numeric_id, connection.repository_numeric_id)
    is distinct from (p_installation_id, p_installation_numeric_id, p_repository_numeric_id) then return false; end if;

  select * into prior from internal.factory_workflow_branch_repository_bases
  where (root_session_id, group_id, repository_id) = (p_root_session_id, p_group_id, p_repository_id);
  if found then
    return (prior.installation_id, prior.installation_numeric_id, prior.repository_numeric_id, prior.base_branch)
      is not distinct from (p_installation_id, p_installation_numeric_id, p_repository_numeric_id, p_base_branch)
      and (p_observed_sha is null or prior.input_sha = p_observed_sha);
  end if;

  select * into head from internal.factory_workflow_secondary_repository_heads
  where (root_session_id, parent_session_id, repository_id) = (p_root_session_id, manifest.parent_session_id, p_repository_id)
  for update;
  if not found then
    if p_observed_sha is null or p_observed_sha collate "C" !~ '^[a-f0-9]{40}$'
      or not exists (select 1 from public.github_repositories repo where repo.id = p_repository_id
        and repo.default_branch = p_base_branch) then return false; end if;
    insert into internal.factory_workflow_secondary_repository_heads
      (root_session_id, parent_session_id, workspace_id, factory_id, repository_id, base_branch, initial_base_sha, accepted_sha)
    values (p_root_session_id, manifest.parent_session_id, p_workspace_id, p_factory_id, p_repository_id,
      p_base_branch, p_observed_sha, p_observed_sha) returning * into head;
  elsif head.base_branch is distinct from p_base_branch
    or (p_observed_sha is not null and head.accepted_sha <> p_observed_sha) then return false;
  end if;

  insert into internal.factory_workflow_branch_repository_bases
    (root_session_id, group_id, repository_id, installation_id, installation_numeric_id, repository_numeric_id,
      repository_full_name, head_receipt_id, base_branch, initial_base_sha, input_sha, input_ref)
  values (p_root_session_id, p_group_id, p_repository_id, p_installation_id, p_installation_numeric_id,
    p_repository_numeric_id, connection.repository_full_name, head.receipt_id, head.base_branch, head.initial_base_sha,
    head.accepted_sha, head.fetch_ref);
  return true;
end;
$function$;

create or replace function public.admit_factory_workflow_branch_slot(p_root_session_id uuid, p_workspace_id uuid, p_factory_id uuid, p_expected_generation bigint, p_ownership_token uuid, p_group_id uuid, p_branch_edge_id text)
 RETURNS TABLE(target_occurrence_id uuid, child_session_id uuid, job_id uuid, run_id uuid, created boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  execution internal.factory_workflow_executions;
  manifest internal.factory_workflow_branch_groups;
  slot internal.factory_workflow_branch_slots;
  prior internal.factory_workflow_delegations;
  transition internal.factory_workflow_transition_receipts;
  predecessor_result_id uuid;
  occurrence_id uuid;
  decision_edge jsonb;
  target jsonb;
  branch_repository_id uuid;
  base internal.factory_workflow_branch_repository_bases;
  connection record;
  parent_input public.session_factory_admission_inputs;
  terminal_blocker text;
  title text;
  prompt text;
begin
  execution := internal.lock_factory_workflow_owner(p_root_session_id, p_workspace_id, p_factory_id,
    p_expected_generation, p_ownership_token);
  select groups.* into manifest from internal.factory_workflow_branch_groups groups
  where (groups.root_session_id, groups.workspace_id, groups.factory_id, groups.group_id) =
    (p_root_session_id, p_workspace_id, p_factory_id, p_group_id);
  if not found then raise exception 'The workflow branch group is unavailable.' using errcode = 'PT404'; end if;
  select slots.* into slot from internal.factory_workflow_branch_slots slots
  where (slots.root_session_id, slots.group_id, slots.branch_edge_id) =
    (p_root_session_id, p_group_id, p_branch_edge_id);
  if not found then raise exception 'The workflow branch slot is unavailable.' using errcode = 'PT404'; end if;
  select marker.* into prior from internal.factory_workflow_delegations marker
  where (marker.root_session_id, marker.workspace_id, marker.factory_id, marker.source_branch_slot_id) =
    (p_root_session_id, p_workspace_id, p_factory_id, slot.slot_id);
  if found then
    return query select prior.target_occurrence_id, prior.child_session_id, prior.child_job_id, prior.child_run_id, false;
    return;
  end if;
  select state.terminal_blocker into terminal_blocker
  from internal.factory_workflow_branch_slot_dispatches state
  where (state.root_session_id, state.slot_id) = (p_root_session_id, slot.slot_id);
  if terminal_blocker is not null then
    raise exception 'The workflow branch slot has reached its lifetime limit.'
      using errcode = 'PT409', detail = terminal_blocker;
  end if;

  -- Ready mandatory work takes the next capacity within this group.
  if not slot.required and exists (
    select 1 from internal.factory_workflow_branch_slots pending
    where (pending.root_session_id, pending.group_id) = (p_root_session_id, p_group_id)
      and pending.required and not exists (
        select 1 from internal.factory_workflow_delegations marker
        where (marker.root_session_id, marker.source_branch_slot_id) = (p_root_session_id, pending.slot_id)
      )
  ) then return; end if;

  if not internal.recheck_factory_workflow_delegation_lineage(p_root_session_id, p_workspace_id, p_factory_id, manifest.parent_session_id) then
    raise exception 'The branch parent is unavailable.' using errcode = 'PT409';
  end if;
  select writer.repository_id into branch_repository_id
  from internal.factory_workflow_repository_writers writer
  where (writer.graph_revision_id, writer.join_node_id) = (execution.graph_revision_id, manifest.join_node_id)
    and slot.branch_edge_id = any(writer.branch_edge_ids);
  if branch_repository_id is not null then
    select pinned.* into base from internal.factory_workflow_branch_repository_bases pinned
    where (pinned.root_session_id, pinned.group_id, pinned.repository_id) =
      (p_root_session_id, p_group_id, branch_repository_id);
    if not found then return; end if;
    if (internal.lock_factory_workflow_branch_repository_writer(execution, manifest, branch_repository_id)).grant_id
      is null then
      raise exception 'The branch repository authority is unavailable.' using errcode = '42501';
    end if;
    select * into connection from internal.read_factory_workflow_repository_installation(
      p_workspace_id, p_factory_id, branch_repository_id);
    if not found or (connection.installation_id, connection.installation_numeric_id, connection.repository_numeric_id)
      is distinct from (base.installation_id, base.installation_numeric_id, base.repository_numeric_id)
      or not exists (select 1 from internal.factory_workflow_secondary_repository_heads head
        where (head.root_session_id, head.parent_session_id, head.repository_id, head.receipt_id) =
          (p_root_session_id, manifest.parent_session_id, branch_repository_id, base.head_receipt_id)) then
      raise exception 'The frozen branch repository base is unavailable.' using errcode = 'PT409';
    end if;
  else
    branch_repository_id := manifest.repository_id;
  end if;
  select edge into strict decision_edge from jsonb_array_elements(execution.workflow_json::jsonb->'edges') edge
  where edge->>'id' = slot.branch_edge_id and edge->>'kind' = 'branch' and edge->>'to' = slot.target_node_id;
  target := execution.workflow_json::jsonb#>array['delegationPolicy', 'targets', slot.target_node_id];
  if (target->>'definitionRevisionId', target->>'definitionDigest') is distinct from
    (slot.child_definition_revision_id::text, slot.child_definition_digest) then
    raise exception 'The frozen branch target profile is unavailable.' using errcode = 'PT409';
  end if;
  select result.result_id into strict predecessor_result_id from internal.factory_workflow_node_results result
  where (result.root_session_id, result.occurrence_id, result.evidence_ref) =
    (p_root_session_id, manifest.branch_occurrence_id, 'branch-manifest:' || manifest.group_id)
    and result.outcome = 'succeeded';
  perform internal.assert_factory_workflow_route_capacity(execution, decision_edge);

  select pin.* into strict parent_input from public.session_factory_admission_inputs pin
  where (pin.session_id, pin.workspace_id, pin.factory_id) = (manifest.parent_session_id, p_workspace_id, p_factory_id);
  title := left('Branch ' || slot.target_node_id || ': ' || parent_input.original_title, 200);
  prompt := left(btrim(parent_input.original_prompt_md), 20000);

  -- The root's initial intake may contradict the clarified scope. Its branch
  -- task comes from the exact approved scope. Nested branches retain the
  -- narrower task already assigned to their immediate parent.
  if manifest.parent_session_id = p_root_session_id and exists (
    select 1 from internal.factory_workflow_triage_bindings binding
    where (binding.session_id, binding.workspace_id, binding.factory_id) =
      (p_root_session_id, p_workspace_id, p_factory_id)
  ) then
    title := 'Branch ' || slot.target_node_id;
    select saved.scope->>'scope' into prompt from internal.factory_workflow_accepted_scopes saved
    where (saved.session_id, saved.workspace_id, saved.factory_id, saved.graph_revision_id, saved.workflow_digest, saved.run_id) =
      (p_root_session_id, p_workspace_id, p_factory_id, execution.graph_revision_id, execution.workflow_digest,
        execution.graph_input_run_id);
    if not found or prompt is null then
      raise exception 'The branch task requires its exact approved scope.' using errcode = 'PT409';
    end if;
  end if;

  insert into internal.factory_workflow_node_occurrences(root_session_id, node_id, node_kind, admitted_generation)
  values (p_root_session_id, slot.target_node_id, 'agent', execution.generation)
  returning factory_workflow_node_occurrences.occurrence_id into occurrence_id;
  insert into internal.factory_workflow_transition_receipts(
    root_session_id, source_occurrence_id, edge_id, source_result_id, edge_kind, target_occurrence_id, recorded_generation
  ) values (
    p_root_session_id, manifest.branch_occurrence_id, slot.branch_edge_id, predecessor_result_id, 'branch', occurrence_id,
    execution.generation
  ) returning * into transition;

  return query select occurrence_id, child.* from internal.create_factory_workflow_child(
    execution, manifest.parent_session_id, occurrence_id, slot.target_node_id, manifest.source_checkpoint_run_id,
    branch_repository_id, transition.transition_id, null, null, slot.slot_id, title, prompt,
    encode(sha256(convert_to(btrim(title), 'UTF8')), 'hex'),
    encode(sha256(convert_to(btrim(prompt), 'UTF8')), 'hex')
  ) child;
end;
$function$;

create or replace function internal.factory_workflow_repository_authority_blocker(p_execution internal.factory_workflow_executions, p_manifest internal.factory_workflow_joins, p_target internal.factory_workflow_repository_delivery_targets)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  writer internal.factory_workflow_repository_writers;
  connection record;
  head internal.factory_workflow_secondary_repository_heads;
begin
  if p_target.deadline_at <= clock_timestamp() then return 'deadline_expired'; end if;
  if not exists (select 1 from internal.factory_workflow_join_outcomes terminal
    where (terminal.root_session_id, terminal.join_id, terminal.outcome) = (p_manifest.root_session_id, p_manifest.join_id, 'adopted'))
    then return 'join_unavailable'; end if;
  writer := internal.resolve_factory_workflow_repository_writer(p_execution, p_manifest, p_target.repository_id);
  if (writer.grant_id, writer.grant_version) is distinct from (p_target.grant_id, p_target.grant_version)
    then return 'authority_unavailable'; end if;
  select * into connection from internal.read_factory_workflow_repository_installation(
    p_target.workspace_id, p_target.factory_id, p_target.repository_id);
  if not found or (connection.installation_id, connection.installation_numeric_id, connection.repository_numeric_id)
    is distinct from (p_target.installation_id, p_target.installation_numeric_id, p_target.repository_numeric_id)
    then return 'authority_unavailable'; end if;
  select * into head from internal.factory_workflow_secondary_repository_heads
  where (root_session_id, parent_session_id, repository_id) =
    (p_target.root_session_id, p_target.parent_session_id, p_target.repository_id) for update;
  if not found or (head.receipt_id, head.accepted_sha, head.fetch_ref) is distinct from
    (p_target.expected_head_receipt_id, p_target.base_sha, p_target.base_fetch_ref) then return 'stale_repository_head'; end if;
  if p_target.deadline_at <= clock_timestamp() then return 'deadline_expired'; end if;
  return null;
end;
$function$;
