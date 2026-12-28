-- Migration: keep_repository_identity
--
-- Which factory uses a repository was stored only on the repository's row.
-- Disconnecting GitHub or taking the repository off the installation deletes
-- that row, so a repository that came back got a new ID in the default factory,
-- and the definition, grants and history of its own factory named a repository
-- that no longer existed. Assigning a repository to a factory also gave it a new
-- ID, which broke the source recorded for skills imported from it.
--
-- `internal.github_repository_identities` now remembers, per workspace and
-- GitHub's own repository ID, the row's ID and factory. Losing access still
-- deletes the repository row, so nothing can read or use the repository until
-- GitHub lists it again. The remembered row grants nothing and names no
-- repository.
--
-- Repositories that already came back under a new ID keep the new one.
-- Both functions keep their signatures, results and grants.

set lock_timeout = '5s';

create table internal.github_repository_identities (
  workspace_id uuid not null,
  repo_id bigint not null,
  repository_id uuid not null,
  factory_id uuid not null,
  primary key (workspace_id, repo_id),
  foreign key (workspace_id, factory_id) references public.factories (workspace_id, id) on delete cascade
);
create index github_repository_identities_factory_idx
  on internal.github_repository_identities (workspace_id, factory_id);
comment on table internal.github_repository_identities is
  'The ID and factory a GitHub repository last had in a workspace. Outlives its github_repositories row, so a repository that returns keeps both.';
alter table internal.github_repository_identities enable row level security;
revoke all on table internal.github_repository_identities from public, anon, authenticated, service_role;

create function internal.remember_github_repository_identity() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  insert into internal.github_repository_identities (workspace_id, repo_id, repository_id, factory_id)
  values (new.workspace_id, new.repo_id, new.id, new.factory_id)
  on conflict (workspace_id, repo_id) do update
  set repository_id = excluded.repository_id, factory_id = excluded.factory_id
  where (github_repository_identities.repository_id, github_repository_identities.factory_id)
    is distinct from (excluded.repository_id, excluded.factory_id);
  return null;
end;
$$;
revoke all on function internal.remember_github_repository_identity() from public, anon, authenticated, service_role;

-- The trigger's table lock keeps new repositories out until the copy below commits.
create trigger github_repositories_remember_identity
  after insert on public.github_repositories
  for each row execute function internal.remember_github_repository_identity();

insert into internal.github_repository_identities (workspace_id, repo_id, repository_id, factory_id)
select repository.workspace_id, repository.repo_id, repository.id, repository.factory_id
from public.github_repositories repository
on conflict (workspace_id, repo_id) do nothing;

CREATE OR REPLACE FUNCTION internal.assign_resource_factory() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  already_stored boolean;
  remembered internal.github_repository_identities;
begin
  -- Take the workspace fence before the factory lock so admission (and the
  -- existing session workspace trigger) always use workspace -> factory order.
  perform internal.assert_workspace_accepts_work(new.workspace_id);
  if tg_table_name = 'github_repositories' then
    already_stored := exists (
      select 1 from public.github_repositories existing
      where existing.github_installation_id = (to_jsonb(new) ->> 'github_installation_id')::uuid
        and existing.repo_id = (to_jsonb(new) ->> 'repo_id')::bigint
    );
    -- GitHub sync names no factory. A repository this workspace had before gets
    -- its former ID and factory back.
    if new.factory_id is null then
      -- Two syncs can bring one repository back. The second waits here, then
      -- finds the row and updates it. A stored row needs no wait, and waiting
      -- for it here could deadlock with its assignment to a factory.
      if not already_stored then
        perform 1 from internal.github_repository_identities identity
        where identity.workspace_id = new.workspace_id
          and identity.repo_id = (to_jsonb(new) ->> 'repo_id')::bigint
        for update;
      end if;
      select identity.* into remembered from internal.github_repository_identities identity
      where identity.workspace_id = new.workspace_id
        and identity.repo_id = (to_jsonb(new) ->> 'repo_id')::bigint;
      if found then
        new.id := remembered.repository_id;
        new.factory_id := remembered.factory_id;
        -- It returns to an archived factory too: it is not a new resource there.
        return new;
      end if;
    end if;
  end if;
  if new.factory_id is null then
    select factory.id into new.factory_id
    from public.factories factory
    where factory.workspace_id = new.workspace_id and factory.is_default;
  end if;
  if new.factory_id is null then
    raise exception 'Workspace has no default factory.' using errcode = 'P0002';
  end if;
  -- GitHub installation sync uses an upsert keyed by installation/repo. The
  -- conflict update never writes factory_id, so an existing repository keeps
  -- its scope and may still be refreshed while its factory is archived.
  if already_stored then
    return new;
  end if;
  perform internal.assert_factory_accepts_work(new.workspace_id, new.factory_id);
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION public.provision_factory_serial_setup(p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_expected_activation_number bigint, p_expected_draft_id uuid DEFAULT NULL::uuid, p_repository_id uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  actor_id uuid;
  repository public.github_repositories;
  resource_id uuid;
  event_action text;
  event_detail jsonb;
begin
  perform internal.lock_factory_definition_head(p_workspace_id, p_factory_id, p_actor_user_id, p_expected_activation_number);
  select member.id into actor_id from public.workspace_members member
  where member.workspace_id = p_workspace_id and member.user_id = p_actor_user_id
    and member.is_active and member.kind = 'human' and member.role in ('owner', 'admin')
  for share;
  if not found then
    raise exception 'Active workspace manager required.' using errcode = '42501';
  end if;
  if exists (select 1 from public.factories where (workspace_id, id) = (p_workspace_id, p_factory_id) and is_default) then
    raise exception 'This setup command is for non-default factories.' using errcode = 'PT422';
  end if;
  if internal.latest_factory_draft_id(p_workspace_id, p_factory_id, p_expected_activation_number)
    is distinct from p_expected_draft_id then
    raise exception 'The factory draft changed. Reload before continuing setup.' using errcode = 'PT409';
  end if;

  if p_repository_id is null then
    if exists (select 1 from public.pipelines where (workspace_id, factory_id) = (p_workspace_id, p_factory_id)) then
      raise exception 'This factory already has a pipeline. Reload to edit it.' using errcode = 'PT409';
    end if;
    perform repo.id from public.github_repositories repo join public.github_installations installation
      on (installation.workspace_id, installation.id) = (repo.workspace_id, repo.github_installation_id)
    where (repo.workspace_id, repo.factory_id) = (p_workspace_id, p_factory_id)
      and not repo.is_archived and not installation.suspended
    order by repo.id limit 1 for share of repo, installation nowait;
    if not found then
      raise exception 'Assign a connected repository before creating a pipeline.' using errcode = 'PT422';
    end if;
    insert into public.pipelines(workspace_id, factory_id, name, operating_rules_md)
    values (p_workspace_id, p_factory_id, 'Serial pipeline', '') returning id into resource_id;
    event_action := 'factory.pipeline_created';
    event_detail := jsonb_build_object('pipelineId', resource_id);
  else
    select repo.* into repository
    from public.github_repositories repo
    join public.github_installations installation
      on (installation.workspace_id, installation.id) = (repo.workspace_id, repo.github_installation_id)
    join public.factories source on (source.workspace_id, source.id) = (repo.workspace_id, repo.factory_id)
    where (repo.workspace_id, repo.id) = (p_workspace_id, p_repository_id) and source.is_default
      and not repo.is_archived and not installation.suspended
    for share of installation nowait for update of repo nowait;
    if not found then
      raise exception 'This repository is no longer available to assign. Choose a connected repository.' using errcode = 'P0002';
    end if;
    if not internal.factory_setup_repository_is_unused(p_workspace_id, repository.id) then
      raise exception 'This repository is already used by the default factory. Choose an unused repository.' using errcode = 'PT409';
    end if;

    -- A row's factory never changes in place, so the row is replaced. It keeps
    -- its ID, which skill revisions and other records name.
    delete from public.github_repositories where id = repository.id;
    insert into public.github_repositories(
      id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name, private, html_url,
      description, default_programming_language, default_branch, is_archived, created_at
    ) values (
      repository.id, p_workspace_id, p_factory_id, repository.github_installation_id, repository.repo_id,
      repository.name, repository.full_name, repository.private, repository.html_url,
      repository.description, repository.default_programming_language, repository.default_branch,
      repository.is_archived, repository.created_at
    ) returning id into resource_id;
    event_action := 'factory.repository_assigned';
    -- The editor finds this event by `previousRepositoryId`.
    event_detail := jsonb_build_object('repositoryId', resource_id, 'previousRepositoryId', repository.id);
  end if;

  insert into public.factory_audit_events(workspace_id, factory_id, action, actor_member_id, detail)
  values (p_workspace_id, p_factory_id, event_action, actor_id, event_detail);
  return resource_id;
exception when lock_not_available then
  raise exception 'Repository access is changing. Reload the factory before retrying.' using errcode = 'PT409';
end;
$$;
