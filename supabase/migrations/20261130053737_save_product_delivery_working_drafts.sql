alter table internal.factory_workflow_authoring_drafts
  alter column base_activation_id drop not null,
  alter column base_activation_number drop not null,
  alter column base_definition_revision_id drop not null,
  alter column base_definition_digest drop not null,
  add constraint factory_workflow_authoring_draft_complete_base check (
    num_nonnulls(base_activation_id,base_activation_number,base_definition_revision_id,base_definition_digest) in (0,4)
  );

create or replace function public.save_factory_workflow_authoring_draft(
  p_workspace_id uuid,p_factory_id uuid,p_actor_user_id uuid,p_workflow_id uuid,p_request_id uuid,
  p_expected_base_activation_id uuid default null,p_expected_base_revision_id uuid default null,p_expected_base_digest text default null,
  p_workflow_json text default null,p_workflow_digest text default null,p_expected_draft_id uuid default null,
  p_expected_activation_id uuid default null,p_rebase boolean default false,p_request_fingerprint text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid;
  previous internal.factory_workflow_authoring_drafts;
  prior_activation internal.factory_workflow_authoring_activations;
  saved internal.factory_workflow_authoring_drafts;
  base record;
  plan jsonb;
  product_delivery boolean;
begin
  actor:=internal.lock_factory_workflow_authoring_head(p_workspace_id,p_factory_id,p_actor_user_id,p_workflow_id);
  select (template_id,template_version) is not distinct from ('product-delivery',1) into strict product_delivery
    from internal.factory_workflow_authoring_workflows
    where (id,workspace_id,factory_id)=(p_workflow_id,p_workspace_id,p_factory_id);
  if p_request_id is null or p_rebase is null then raise exception 'A workflow save request is required.' using errcode='22023'; end if;
  plan:=internal.validate_factory_workflow_authoring_payload(p_workflow_json,p_workflow_digest);
  select * into saved from internal.factory_workflow_authoring_drafts where workflow_id=p_workflow_id and request_id=p_request_id;
  if found then
    if (saved.created_by_member_id,saved.previous_draft_id,saved.prior_activation_id,saved.base_activation_id,
      saved.base_definition_revision_id,saved.base_definition_digest,saved.workflow_digest,saved.workflow_json,saved.explicitly_rebased,
      saved.request_fingerprint)
      is distinct from (actor,p_expected_draft_id,p_expected_activation_id,p_expected_base_activation_id,p_expected_base_revision_id,
        p_expected_base_digest,p_workflow_digest,p_workflow_json,p_rebase,p_request_fingerprint)
      then raise exception 'Workflow save request already identifies a different change.' using errcode='PT409'; end if;
    return jsonb_build_object('draftId',saved.id,'digest',saved.workflow_digest,'created',false);
  end if;

  select * into base from internal.factory_workflow_authoring_base(p_workspace_id,p_factory_id);
  if (not found and not product_delivery) or (base.id,base.revision_id,base.digest) is distinct from
    (p_expected_base_activation_id,p_expected_base_revision_id,p_expected_base_digest)
    then raise exception 'The active base definition changed.' using errcode='PT409'; end if;
  select * into previous from internal.factory_workflow_authoring_drafts
  where workflow_id=p_workflow_id order by revision_number desc limit 1;
  select * into prior_activation from internal.factory_workflow_authoring_activations
  where workflow_id=p_workflow_id order by activation_number desc limit 1;
  if (previous.id,prior_activation.id) is distinct from (p_expected_draft_id,p_expected_activation_id)
    then raise exception 'The workflow draft or published activation changed.' using errcode='PT409'; end if;
  if (previous.id is not null and previous.base_activation_id is distinct from base.id) is distinct from p_rebase
    then raise exception 'An explicit rebase is required for the changed base definition.' using errcode='PT409'; end if;

  -- Product delivery's working graph can contain references that have not been configured yet.
  -- Publish checks the scoped references and runtime capabilities before registering the exact draft.
  if not product_delivery then
    perform internal.assert_factory_workflow_authoring_references(p_workspace_id,p_factory_id,base.definition,plan);
  end if;
  insert into internal.factory_workflow_authoring_drafts(workspace_id,factory_id,workflow_id,revision_number,
    previous_draft_id,prior_activation_id,request_id,base_activation_id,base_activation_number,base_definition_revision_id,
    base_definition_digest,workflow_json,workflow_digest,created_by_member_id,explicitly_rebased,request_fingerprint)
  values(p_workspace_id,p_factory_id,p_workflow_id,coalesce(previous.revision_number,0)+1,previous.id,prior_activation.id,
    p_request_id,base.id,base.activation_number,base.revision_id,base.digest,p_workflow_json,p_workflow_digest,actor,p_rebase,p_request_fingerprint)
  returning * into saved;
  return jsonb_build_object('draftId',saved.id,'digest',saved.workflow_digest,'created',true);
end;
$$;
