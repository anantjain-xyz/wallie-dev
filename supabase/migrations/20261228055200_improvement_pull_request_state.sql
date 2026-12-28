-- Migration: improvement_pull_request_state
--
-- An improvement publication stored the state of its pull request once, when
-- Wallie recorded it. GitHub events matched no setup or session pull request,
-- and the history trigger refused every later change. The improvement page kept
-- waiting for a merge that had happened and never offered adoption.
--
-- The GitHub event functions now also match a published improvement by
-- workspace, repository, branch and number. They use the ordering rules of the
-- other pull requests: older reports change nothing, a merge is final, and equal
-- times are settled by a read of GitHub. The trigger still keeps the published
-- identity immutable: only the state, its time and the read token may change.
--
-- `pull_updated_at` stays null until the first report. Wallie reads GitHub once
-- for such a record, which also corrects publications saved before this change.
-- The projection also leaves the time out while a read is still to settle equal
-- times, so a read that failed is tried again.
--
-- All five functions keep their signatures, results, checks and grants.

set lock_timeout = '5s';

alter table internal.factory_improvement_publications
  add column pull_updated_at timestamptz,
  add column pull_observation_token uuid;

comment on column internal.factory_improvement_publications.pull_updated_at is
  'GitHub update time of the recorded pull request state. Null until a GitHub report arrives after publication.';
comment on column internal.factory_improvement_publications.pull_observation_token is
  'The read of GitHub that may settle reports with the same update time.';

CREATE OR REPLACE FUNCTION internal.preserve_factory_improvement_publication()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.factories f
      where (f.workspace_id, f.id) = (old.workspace_id, old.factory_id)) then return old; end if;
    raise exception 'Factory improvement publication history is immutable.' using errcode = '23514';
  end if;
  if old.pull_number is not null then
    -- GitHub reports move only the state and its time. Every other field is the
    -- published identity, and a merge is final.
    if to_jsonb(new) - array['pull_state','pull_updated_at','pull_observation_token']
        is distinct from to_jsonb(old) - array['pull_state','pull_updated_at','pull_observation_token']
      or new.pull_updated_at is null or new.pull_updated_at < old.pull_updated_at
      or (old.pull_state = 'merged' and new.pull_state is distinct from 'merged') then
      raise exception 'Factory improvement publication history is immutable.' using errcode = '23514';
    end if;
    return new;
  end if;
  if (to_jsonb(new) - array['claim_id','lease_until','base_commit_sha','base_tree_sha',
      'head_commit_sha','head_tree_sha','creation_armed','creation_claim_id','pull_number','pull_url','pull_state'])
      is distinct from
      (to_jsonb(old) - array['claim_id','lease_until','base_commit_sha','base_tree_sha',
      'head_commit_sha','head_tree_sha','creation_armed','creation_claim_id','pull_number','pull_url','pull_state'])
    or (old.base_commit_sha is not null and
      (new.base_commit_sha,new.base_tree_sha) is distinct from (old.base_commit_sha,old.base_tree_sha))
    or (old.head_commit_sha is not null and
      (new.head_commit_sha,new.head_tree_sha) is distinct from (old.head_commit_sha,old.head_tree_sha)) then
    raise exception 'Factory improvement publication history is immutable.' using errcode = '23514';
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION internal.project_factory_improvement_publication(publication internal.factory_improvement_publications)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select jsonb_build_object('id', publication.id, 'proposalId', publication.proposal_id,
    'proposalRevisionId', publication.proposal_revision_id, 'validationId', publication.validation_id,
    'createdAt', publication.created_at, 'base', publication.base, 'candidate', publication.candidate,
    'target', publication.target, 'cohort', publication.cohort, 'comparisons', publication.comparisons,
    'baseCommitSha', publication.base_commit_sha, 'baseTreeSha', publication.base_tree_sha,
    'headCommitSha', publication.head_commit_sha, 'headTreeSha', publication.head_tree_sha,
    'creationArmed', publication.creation_armed,
    'pullRequest', case when publication.pull_number is not null then jsonb_build_object(
      'number', publication.pull_number, 'url', publication.pull_url, 'state', publication.pull_state,
      -- Null while two reports from one second wait for a read of GitHub.
      'updatedAt', case when publication.pull_observation_token is null then publication.pull_updated_at end) end,
    'current', coalesce(internal.factory_improvement_publication_scope_current(publication), false));
$function$;

-- Locks the improvement publication that owns one pull request. The numeric
-- repository ID survives a repository rename and a reconnected installation.
create function internal.lock_factory_improvement_pull_request(p_workspace_id uuid, p_repository_id uuid,
  p_branch_name text, p_pull_number integer) returns internal.factory_improvement_publications
language sql
set search_path to ''
as $function$
  select publication.* from internal.factory_improvement_publications publication
  where publication.workspace_id = p_workspace_id
    and publication.target->>'repositoryNumericId' = (select repository.repo_id::text
      from public.github_repositories repository
      where (repository.workspace_id, repository.id) = (p_workspace_id, p_repository_id))
    and publication.pull_number = p_pull_number
    and publication.target->>'headBranch' = p_branch_name
  for no key update;
$function$;
revoke all on function internal.lock_factory_improvement_pull_request(uuid, uuid, text, integer) from public;

CREATE OR REPLACE FUNCTION public.apply_github_pull_request_event(target_workspace_id uuid, target_repository_id uuid, target_branch_name text, source_pull_request_number integer, source_pull_request_url text, source_pull_request_state text, source_is_draft boolean, source_updated_at timestamp with time zone, source_head_repository_matches boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  onboarding public.repository_onboarding_status%rowtype;
  publication internal.factory_improvement_publications;
  publication_state text;
  affected integer;
  has_conflicts boolean;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  if source_updated_at is null or not isfinite(source_updated_at)
    or source_pull_request_number is null or source_pull_request_number <= 0
    or source_pull_request_state is null or source_pull_request_state not in ('open', 'closed', 'merged')
    or source_is_draft is null or nullif(source_pull_request_url, '') is null
    or nullif(target_branch_name, '') is null then
    raise exception 'Invalid GitHub pull request snapshot' using errcode = '22023';
  end if;
  if not exists (select 1 from public.github_repositories
    where id = target_repository_id and workspace_id = target_workspace_id) then
    return false;
  end if;

  select * into onboarding from public.repository_onboarding_status
  where workspace_id = target_workspace_id and github_repository_id = target_repository_id
    and setup_branch_name = target_branch_name and setup_pr_number = source_pull_request_number
  for update;
  if found then
    if internal.github_pull_request_is_fresh(onboarding.setup_pr_state,
      onboarding.setup_pr_updated_at, source_pull_request_state, source_updated_at) then
      has_conflicts := onboarding.status = 'conflict'
        or case when jsonb_typeof(onboarding.conflict_report) = 'array'
          then jsonb_array_length(onboarding.conflict_report) > 0 else false end;
      update public.repository_onboarding_status set
        setup_pr_url = source_pull_request_url,
        setup_pr_updated_at = source_updated_at,
        setup_pr_state = source_pull_request_state,
        conflict_report = case when source_pull_request_state = 'merged' and not has_conflicts
          then '[]'::jsonb else onboarding.conflict_report end,
        status = case
          when source_pull_request_state = 'closed' then 'error'
          when has_conflicts then 'conflict'
          when source_pull_request_state = 'merged' then 'ready'
          else 'pr_open' end,
        last_error = case when source_pull_request_state = 'closed'
          then 'Setup PR was closed without merging.' else null end
      where id = onboarding.id;
    end if;
    return true;
  end if;

  publication := internal.lock_factory_improvement_pull_request(target_workspace_id, target_repository_id,
    target_branch_name, source_pull_request_number);
  if publication.id is not null then
    publication_state := case when source_pull_request_state = 'open' and source_is_draft
      then 'draft' else source_pull_request_state end;
    if internal.github_pull_request_is_fresh(publication.pull_state,
      publication.pull_updated_at, source_pull_request_state, source_updated_at) then
      update internal.factory_improvement_publications set
        pull_state = publication_state,
        pull_updated_at = source_updated_at,
        pull_observation_token = null
      where id = publication.id;
    end if;
    return true;
  end if;

  if exists(select 1 from public.session_pr_epochs e where e.workspace_id=target_workspace_id
    and e.repository_id=target_repository_id and (e.branch_name=target_branch_name or e.pr_number=source_pull_request_number)) then
    return false;
  end if;
  -- Existing identities match by repository/number. A not-yet-linked branch is
  -- eligible only with positive repository evidence from the link or its session.
  update public.session_pull_requests link set
    github_repository_id = target_repository_id,
    pull_request_number = source_pull_request_number,
    pull_request_url = source_pull_request_url,
    pull_request_state = source_pull_request_state,
    is_draft = source_is_draft,
    github_updated_at = source_updated_at
  where link.workspace_id = target_workspace_id
    and (link.github_repository_id = target_repository_id
      or (link.github_repository_id is null and link.pull_request_number is null and exists (
        select 1 from public.sessions session where session.id = link.session_id
          and session.workspace_id = target_workspace_id
          and session.github_repository_id = target_repository_id)))
    and (link.pull_request_number = source_pull_request_number
      or (link.pull_request_number is null and source_head_repository_matches
        and link.branch_name = target_branch_name))
    and internal.github_pull_request_is_fresh(link.pull_request_state,
      link.github_updated_at, source_pull_request_state, source_updated_at);
  get diagnostics affected = row_count;
  return affected > 0;
end;
$function$;

CREATE OR REPLACE FUNCTION public.begin_github_pull_request_observation(target_workspace_id uuid, target_repository_id uuid, target_branch_name text, source_pull_request_number integer, source_pull_request_state text, source_is_draft boolean, source_updated_at timestamp with time zone)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  onboarding public.repository_onboarding_status%rowtype;
  publication internal.factory_improvement_publications;
  publication_state text;
  observation uuid := gen_random_uuid();
  affected integer;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  if source_updated_at is null or not isfinite(source_updated_at)
    or source_pull_request_number is null or source_pull_request_number <= 0
    or source_pull_request_state is null or source_pull_request_state not in ('open', 'closed', 'merged')
    or source_is_draft is null or nullif(target_branch_name, '') is null then
    raise exception 'Invalid GitHub pull request snapshot' using errcode = '22023';
  end if;

  select * into onboarding from public.repository_onboarding_status
  where workspace_id = target_workspace_id and github_repository_id = target_repository_id
    and setup_branch_name = target_branch_name and setup_pr_number = source_pull_request_number
  for update;
  if found then
    if onboarding.setup_pr_state is distinct from 'merged'
      and onboarding.setup_pr_updated_at = source_updated_at
      and (onboarding.setup_pr_state is distinct from source_pull_request_state
        or onboarding.setup_pr_observation_token is not null) then
      update public.repository_onboarding_status set setup_pr_observation_token = observation
      where id = onboarding.id;
      return observation;
    end if;
    return null;
  end if;

  publication := internal.lock_factory_improvement_pull_request(target_workspace_id, target_repository_id,
    target_branch_name, source_pull_request_number);
  if publication.id is not null then
    publication_state := case when source_pull_request_state = 'open' and source_is_draft
      then 'draft' else source_pull_request_state end;
    if publication.pull_state is distinct from 'merged'
      and publication.pull_updated_at = source_updated_at
      and (publication.pull_state is distinct from publication_state
        or publication.pull_observation_token is not null) then
      update internal.factory_improvement_publications set pull_observation_token = observation
      where id = publication.id;
      return observation;
    end if;
    return null;
  end if;

  if exists(select 1 from public.session_pr_epochs e where e.workspace_id=target_workspace_id
    and e.repository_id=target_repository_id and (e.branch_name=target_branch_name or e.pr_number=source_pull_request_number)) then
    return null;
  end if;
  update public.session_pull_requests set github_observation_token = observation
  where workspace_id = target_workspace_id and github_repository_id = target_repository_id
    and pull_request_number = source_pull_request_number
    and pull_request_state is distinct from 'merged' and github_updated_at = source_updated_at
    and (pull_request_state is distinct from source_pull_request_state
      or is_draft is distinct from source_is_draft or github_observation_token is not null);
  get diagnostics affected = row_count;
  return case when affected > 0 then observation else null end;
end;
$function$;

CREATE OR REPLACE FUNCTION public.finish_github_pull_request_observation(target_workspace_id uuid, target_repository_id uuid, target_branch_name text, source_pull_request_number integer, source_pull_request_url text, source_pull_request_state text, source_is_draft boolean, source_updated_at timestamp with time zone, observation_token uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  onboarding public.repository_onboarding_status%rowtype;
  publication internal.factory_improvement_publications;
  publication_state text;
  has_conflicts boolean;
  affected integer;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  if source_updated_at is null or not isfinite(source_updated_at)
    or source_pull_request_number is null or source_pull_request_number <= 0
    or source_pull_request_state is null or source_pull_request_state not in ('open', 'closed', 'merged')
    or source_is_draft is null or nullif(source_pull_request_url, '') is null
    or nullif(target_branch_name, '') is null or observation_token is null then
    raise exception 'Invalid GitHub pull request observation' using errcode = '22023';
  end if;

  select * into onboarding from public.repository_onboarding_status
  where workspace_id = target_workspace_id and github_repository_id = target_repository_id
    and setup_branch_name = target_branch_name and setup_pr_number = source_pull_request_number
  for update;
  if found then
    if onboarding.setup_pr_observation_token is distinct from observation_token
      or source_updated_at < onboarding.setup_pr_updated_at
      or (onboarding.setup_pr_state = 'merged' and source_pull_request_state <> 'merged') then
      return false;
    end if;
    has_conflicts := onboarding.status = 'conflict'
      or case when jsonb_typeof(onboarding.conflict_report) = 'array'
        then jsonb_array_length(onboarding.conflict_report) > 0 else false end;
    update public.repository_onboarding_status set
      setup_pr_url = source_pull_request_url,
      setup_pr_updated_at = source_updated_at,
      setup_pr_state = source_pull_request_state,
      setup_pr_observation_token = null,
      conflict_report = case when source_pull_request_state = 'merged' and not has_conflicts
        then '[]'::jsonb else onboarding.conflict_report end,
      status = case
        when source_pull_request_state = 'closed' then 'error'
        when has_conflicts then 'conflict'
        when source_pull_request_state = 'merged' then 'ready'
        else 'pr_open' end,
      last_error = case when source_pull_request_state = 'closed'
        then 'Setup PR was closed without merging.' else null end
    where id = onboarding.id;
    return true;
  end if;

  publication := internal.lock_factory_improvement_pull_request(target_workspace_id, target_repository_id,
    target_branch_name, source_pull_request_number);
  if publication.id is not null then
    publication_state := case when source_pull_request_state = 'open' and source_is_draft
      then 'draft' else source_pull_request_state end;
    if publication.pull_observation_token is distinct from observation_token
      or source_updated_at < publication.pull_updated_at
      or (publication.pull_state = 'merged' and source_pull_request_state <> 'merged') then
      return false;
    end if;
    update internal.factory_improvement_publications set
      pull_state = publication_state,
      pull_updated_at = source_updated_at,
      pull_observation_token = null
    where id = publication.id;
    return true;
  end if;

  if exists(select 1 from public.session_pr_epochs e where e.workspace_id=target_workspace_id
    and e.repository_id=target_repository_id and (e.branch_name=target_branch_name or e.pr_number=source_pull_request_number)) then
    return false;
  end if;
  update public.session_pull_requests set
    pull_request_url = source_pull_request_url,
    pull_request_state = source_pull_request_state,
    is_draft = source_is_draft,
    github_updated_at = source_updated_at,
    github_observation_token = null
  where workspace_id = target_workspace_id and github_repository_id = target_repository_id
    and pull_request_number = source_pull_request_number
    and github_observation_token = observation_token
    and source_updated_at >= github_updated_at
    and (pull_request_state is distinct from 'merged' or source_pull_request_state = 'merged');
  get diagnostics affected = row_count;
  return affected > 0;
end;
$function$;
