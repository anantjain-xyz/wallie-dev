create function public.repair_empty_default_pipeline(
  p_workspace_id uuid,
  p_factory_id uuid,
  p_actor_user_id uuid,
  p_expected_activation_number bigint,
  p_pipeline_id uuid,
  p_expected_draft_id uuid default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  pipeline public.pipelines;
  stages jsonb;
  rewrite_result jsonb;
begin
  perform internal.lock_factory_definition_head(
    p_workspace_id, p_factory_id, p_actor_user_id, p_expected_activation_number);
  if internal.latest_factory_draft_id(p_workspace_id, p_factory_id, p_expected_activation_number)
    is distinct from p_expected_draft_id then
    raise exception 'The factory draft changed. Reload before repairing the pipeline.' using errcode = 'PT409';
  end if;

  select p.* into pipeline
  from public.pipelines p
  join public.factories f on (f.workspace_id, f.id) = (p.workspace_id, p.factory_id)
  where (p.workspace_id, p.factory_id, p.id) = (p_workspace_id, p_factory_id, p_pipeline_id)
    and p.is_default and f.is_default
  for update of p;
  if not found then
    raise exception 'The workspace default pipeline is unavailable.' using errcode = 'P0002';
  end if;
  perform 1 from public.workspace_members m where m.workspace_id = p_workspace_id
    and m.user_id = p_actor_user_id and m.kind = 'human' and m.is_active and m.role in ('owner','admin')
    for share;
  if not found then
    raise exception 'Active workspace manager required.' using errcode = '42501';
  end if;
  if exists (select 1 from public.pipeline_stages s where s.pipeline_id = pipeline.id and s.archived_at is null) then
    raise exception 'The default pipeline already has stages. Reload before continuing.' using errcode = 'PT409';
  end if;

  select jsonb_agg(jsonb_build_object(
    'id', s.id, 'slug', seed.slug, 'name', coalesce(s.name, seed.name),
    'description', coalesce(s.description, seed.description),
    'promptTemplateMd', coalesce(s.prompt_template_md, seed.prompt_template_md),
    'anyoneCanApprove', coalesce(s.anyone_can_approve, true),
    'approverMemberIds', coalesce(s.approver_member_ids, '{}'::uuid[])
  ) order by seed.stage_position)
  into stages
  from internal.default_pipeline_stages() seed
  left join public.pipeline_stages s on s.pipeline_id = pipeline.id and s.slug = seed.slug;

  rewrite_result := public.rewrite_default_pipeline_with_approval_policy(
    p_workspace_id, pipeline.name, stages);
  if not coalesce((rewrite_result->>'ok')::boolean, false) then
    raise exception 'The starter stages could not be restored. Contact Wallie support.' using errcode = 'PT422';
  end if;
  return pipeline.id;
end;
$$;
revoke all on function public.repair_empty_default_pipeline(uuid, uuid, uuid, bigint, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.repair_empty_default_pipeline(uuid, uuid, uuid, bigint, uuid, uuid)
  to service_role;
