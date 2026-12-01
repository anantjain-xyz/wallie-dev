-- Saved authoring drafts are immutable, so an unpublished workflow is removed
-- by hiding its identity. Published activations and the sessions pinned to them
-- stay readable.
alter table internal.factory_workflow_authoring_workflows
  add column discarded_at timestamptz,
  add column discarded_by_member_id uuid,
  add column discard_request_id uuid,
  add column discard_request_fingerprint text,
  add constraint factory_workflow_authoring_discard_complete check (
    num_nonnulls(discarded_at, discarded_by_member_id, discard_request_id, discard_request_fingerprint) in (0, 4)
  ),
  add constraint factory_workflow_authoring_discard_fingerprint check (
    discard_request_fingerprint is null
    or discard_request_fingerprint collate "C" ~ '^[a-f0-9]{64}$'
  );

create function internal.preserve_factory_workflow_discard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.discarded_at is not null and (
    new.discarded_at is distinct from old.discarded_at
    or new.discarded_by_member_id is distinct from old.discarded_by_member_id
    or new.discard_request_id is distinct from old.discard_request_id
    or new.discard_request_fingerprint is distinct from old.discard_request_fingerprint
  ) then
    raise exception 'A deleted workflow stays deleted.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function internal.preserve_factory_workflow_discard() from public, anon, authenticated, service_role;
create trigger preserve_factory_workflow_discard
  before update of discarded_at, discarded_by_member_id, discard_request_id, discard_request_fingerprint
  on internal.factory_workflow_authoring_workflows
  for each row execute function internal.preserve_factory_workflow_discard();

create function internal.reject_discarded_factory_workflow_write()
returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (
    select 1 from internal.factory_workflow_authoring_workflows workflow
    where workflow.id = new.workflow_id and workflow.discarded_at is not null
  ) then
    raise exception 'Workflow is unavailable.' using errcode = 'P0002';
  end if;
  return new;
end;
$$;
revoke all on function internal.reject_discarded_factory_workflow_write()
  from public, anon, authenticated, service_role;
create trigger reject_discarded_factory_workflow_draft
  before insert on internal.factory_workflow_authoring_drafts
  for each row execute function internal.reject_discarded_factory_workflow_write();
create trigger reject_discarded_factory_workflow_activation
  before insert on internal.factory_workflow_authoring_activations
  for each row execute function internal.reject_discarded_factory_workflow_write();

create or replace function public.create_factory_workflow_authoring(
  p_workspace_id uuid,p_factory_id uuid,p_actor_user_id uuid,p_workflow_id uuid,p_display_name text,
  p_template_id text default null,p_template_version integer default null
) returns uuid language plpgsql security definer set search_path='' as $$
declare actor uuid;
begin
  perform internal.assert_checkpoint_publication_service();
  actor:=internal.assert_factory_manager(p_workspace_id,p_factory_id,p_actor_user_id);
  perform internal.assert_factory_accepts_work(p_workspace_id,p_factory_id);
  insert into internal.factory_workflow_authoring_workflows(id,workspace_id,factory_id,display_name,created_by_member_id,template_id,template_version)
  values(p_workflow_id,p_workspace_id,p_factory_id,btrim(p_display_name),actor,p_template_id,p_template_version) on conflict(id) do nothing;
  if exists(select 1 from internal.factory_workflow_authoring_workflows
    where (id,workspace_id,factory_id,display_name,created_by_member_id) =
      (p_workflow_id,p_workspace_id,p_factory_id,btrim(p_display_name),actor)
      and (template_id,template_version) is not distinct from (p_template_id,p_template_version)
      and discarded_at is null)
    then return p_workflow_id; end if;
  raise exception 'Workflow identity is unavailable.' using errcode='PT409';
end;
$$;

create function public.discard_factory_workflow_authoring(
  p_workspace_id uuid,
  p_factory_id uuid,
  p_actor_user_id uuid,
  p_workflow_id uuid,
  p_request_id uuid,
  p_request_fingerprint text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid;
  workflow internal.factory_workflow_authoring_workflows;
begin
  actor := internal.lock_factory_workflow_authoring_head(
    p_workspace_id, p_factory_id, p_actor_user_id, p_workflow_id
  );
  if p_request_id is null or p_request_fingerprint is null
    or p_request_fingerprint collate "C" !~ '^[a-f0-9]{64}$' then
    raise exception 'An exact workflow delete request is required.' using errcode = '22023';
  end if;
  select * into strict workflow from internal.factory_workflow_authoring_workflows
  where (workspace_id, factory_id, id) = (p_workspace_id, p_factory_id, p_workflow_id);
  if workflow.discarded_at is not null then
    if (workflow.discarded_by_member_id, workflow.discard_request_id, workflow.discard_request_fingerprint)
      is not distinct from (actor, p_request_id, p_request_fingerprint) then
      return jsonb_build_object('workflowId', workflow.id, 'discarded', false);
    end if;
    raise exception 'Workflow is unavailable.' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from internal.factory_workflow_authoring_activations activation
    where activation.workflow_id = workflow.id
  ) or exists (
    select 1 from internal.factory_workflow_authoring_session_pins pin
    where pin.workflow_id = workflow.id
  ) then
    raise exception 'A published workflow cannot be deleted.' using errcode = 'PT409';
  end if;
  update internal.factory_workflow_authoring_workflows
  set discarded_at = clock_timestamp(),
      discarded_by_member_id = actor,
      discard_request_id = p_request_id,
      discard_request_fingerprint = p_request_fingerprint
  where id = workflow.id and discarded_at is null;
  return jsonb_build_object('workflowId', workflow.id, 'discarded', true);
end;
$$;
revoke all on function public.discard_factory_workflow_authoring(uuid, uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.discard_factory_workflow_authoring(uuid, uuid, uuid, uuid, uuid, text)
  to service_role;

create or replace function public.read_factory_workflow_authoring(
  p_workspace_id uuid,p_factory_id uuid,p_workflow_id uuid,p_selected_draft_id uuid default null
) returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('workflowId',workflow.id,'displayName',workflow.display_name,
    'template',case when workflow.template_id is not null then jsonb_build_object(
      'id',workflow.template_id,'version',workflow.template_version) end,
    'baseDefinition',jsonb_build_object('activationId',base.id,'revisionId',base.revision_id,'digest',base.digest),
    'draftId',draft.id,'activationId',published.id,'draftDigest',draft.workflow_digest,'publishedDraftId',published.draft_id,
    'draftBaseDefinition',case when draft.id is not null then jsonb_build_object('activationId',draft.base_activation_id,
      'revisionId',draft.base_definition_revision_id,'digest',draft.base_definition_digest) end,
    'graph',draft.workflow_json::jsonb,'selectedDraftId',selected.id,
    'selectedDraftGraph',selected.workflow_json::jsonb,'selectedDraftDigest',selected.workflow_digest,
    'selectedDraftBaseDefinition',case when selected.id is not null then jsonb_build_object('activationId',selected.base_activation_id,
      'revisionId',selected.base_definition_revision_id,'digest',selected.base_definition_digest) end,
    'publishedGraphRevisionId',published.graph_revision_id,'recentDrafts',history.drafts)
  from internal.factory_workflow_authoring_workflows workflow
  join public.factories factory on (factory.workspace_id,factory.id)=(workflow.workspace_id,workflow.factory_id)
  left join lateral internal.factory_workflow_authoring_base(workflow.workspace_id,workflow.factory_id) base on true
  left join lateral (select * from internal.factory_workflow_authoring_drafts candidate
    where candidate.workflow_id=workflow.id order by revision_number desc limit 1) draft on true
  left join lateral (select * from internal.factory_workflow_authoring_activations candidate
    where candidate.workflow_id=workflow.id order by activation_number desc limit 1) published on true
  left join internal.factory_workflow_authoring_drafts selected on (selected.workflow_id,selected.id)=(workflow.id,p_selected_draft_id)
  left join internal.factory_workflow_authoring_drafts live on (live.workflow_id,live.id)=(workflow.id,published.draft_id)
  cross join lateral (
    select coalesce(jsonb_agg(jsonb_build_object('id',candidate.id,'revision',candidate.revision_number)
      order by candidate.revision_number desc),'[]'::jsonb) as drafts
    from (
      select candidates.id,candidates.revision_number
      from (
        (select recent.id,recent.revision_number from internal.factory_workflow_authoring_drafts recent
          where recent.workflow_id=workflow.id order by recent.revision_number desc limit 20)
        union select selected.id,selected.revision_number where selected.id is not null
        union select live.id,live.revision_number where live.id is not null
      ) candidates
      order by (candidates.id in (live.id,selected.id)) desc nulls last,candidates.revision_number desc
      limit 20
    ) candidate
  ) history
  where (workflow.workspace_id,workflow.factory_id,workflow.id)=(p_workspace_id,p_factory_id,p_workflow_id)
    and workflow.discarded_at is null
    and factory.status='active' and auth.uid() is not null and internal.can_manage_factory(p_workspace_id,p_factory_id)
    and (p_selected_draft_id is null or selected.id is not null)
$$;

create or replace function public.list_factory_workflow_authoring(
  p_workspace_id uuid, p_factory_id uuid, p_after_id uuid default null
) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('workflows', coalesce((
    select jsonb_agg(jsonb_build_object(
      'workflowId', workflow.id, 'displayName', workflow.display_name,
      'draftId', draft.id, 'publishedDraftId', published.draft_id,
      'activationId', published.id
    ) order by workflow.id)
    from (
      select * from internal.factory_workflow_authoring_workflows candidate
      where (candidate.workspace_id, candidate.factory_id) = (p_workspace_id, p_factory_id)
        and candidate.discarded_at is null
        and (p_after_id is null or candidate.id > p_after_id)
      order by candidate.id limit 51
    ) workflow
    left join lateral (select revision.id from internal.factory_workflow_authoring_drafts revision
      where revision.workflow_id = workflow.id order by revision.revision_number desc limit 1) draft on true
    left join lateral (select activation.id, activation.draft_id from internal.factory_workflow_authoring_activations activation
      where activation.workflow_id = workflow.id order by activation.activation_number desc limit 1) published on true
  ), '[]'::jsonb))
  from public.factories factory
  where (factory.workspace_id, factory.id, factory.status) = (p_workspace_id, p_factory_id, 'active')
    and auth.uid() is not null and internal.can_manage_factory(p_workspace_id, p_factory_id)
$$;

create or replace function public.list_factory_workflow_directory(
  p_workspace_id uuid, p_factory_id uuid, p_after_id uuid default null, p_search text default null
) returns jsonb language sql stable security definer set search_path = '' as $$
  with scope as materialized (
    select factory.workspace_id, factory.id, lower(btrim(coalesce(p_search, ''))) as search
    from public.factories factory
    where (factory.workspace_id, factory.id, factory.status) = (p_workspace_id, p_factory_id, 'active')
      and auth.uid() is not null and internal.can_manage_factory(p_workspace_id, p_factory_id)
      and length(coalesce(p_search, '')) <= 120
  ), cursor_workflow as materialized (
    select lower(workflow.display_name) as sort_name, workflow.id
    from scope
    join internal.factory_workflow_authoring_workflows workflow
      on (workflow.workspace_id, workflow.factory_id) = (scope.workspace_id, scope.id)
    where workflow.id = p_after_id and workflow.discarded_at is null
      and strpos(lower(workflow.display_name), scope.search) > 0
  ), workflow_page as materialized (
    select workflow.*, lower(workflow.display_name) as sort_name
    from scope
    join internal.factory_workflow_authoring_workflows workflow
      on (workflow.workspace_id, workflow.factory_id) = (scope.workspace_id, scope.id)
    left join cursor_workflow page_cursor on true
    where workflow.discarded_at is null
      and strpos(lower(workflow.display_name), scope.search) > 0
      and (p_after_id is null or (lower(workflow.display_name), workflow.id) > (page_cursor.sort_name, page_cursor.id))
    order by lower(workflow.display_name), workflow.id
    limit 51
  ), intake as materialized (
    select option.workflow_id, option.activation_id
    from scope
    cross join lateral public.list_factory_workflow_intake_options(scope.workspace_id, scope.id) option
    where exists (select 1 from workflow_page)
  )
  select jsonb_build_object(
    'cursorUnavailable', p_after_id is not null and not exists (select 1 from cursor_workflow),
    'baseDefinition', case when base.id is not null then jsonb_build_object(
      'activationId', base.id, 'revisionId', base.revision_id, 'digest', base.digest
    ) end,
    'workflows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'workflowId', workflow.id, 'displayName', workflow.display_name,
        'createdAt', workflow.created_at,
        'template', case when workflow.template_id is not null then jsonb_build_object(
          'id', workflow.template_id, 'version', workflow.template_version
        ) end,
        'draftRevision', draft.revision_number,
        'publication', case when published.id is not null then jsonb_build_object(
          'activationId', published.id, 'draftId', published.draft_id,
          'draftRevision', published_draft.revision_number, 'number', published.activation_number,
          'intake', case when intake.activation_id is not null then 'eligible'
            when published.base_activation_id is distinct from base.id then 'definition_changed'
            else 'unavailable' end
        ) end
      ) order by workflow.sort_name, workflow.id)
      from workflow_page workflow
      left join lateral (
        select revision.revision_number from internal.factory_workflow_authoring_drafts revision
        where revision.workflow_id = workflow.id order by revision.revision_number desc limit 1
      ) draft on true
      left join lateral (
        select activation.id, activation.draft_id, activation.activation_number, activation.base_activation_id
        from internal.factory_workflow_authoring_activations activation
        where activation.workflow_id = workflow.id order by activation.activation_number desc limit 1
      ) published on true
      left join internal.factory_workflow_authoring_drafts published_draft
        on (published_draft.workflow_id, published_draft.id) = (workflow.id, published.draft_id)
      left join intake on (intake.workflow_id, intake.activation_id) = (workflow.id, published.id)
    ), '[]'::jsonb)
  )
  from scope
  left join lateral internal.factory_workflow_authoring_base(scope.workspace_id, scope.id) base on true
$$;
