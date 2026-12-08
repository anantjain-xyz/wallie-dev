-- Lightweight pending-Inbox counts for workspace-wide realtime badges.
--
-- Reuses the exact authorization rules of `get_factory_inbox` while excluding
-- archived factories so a single call can aggregate every active factory the
-- signed-in human member can access without building item pages.

create function public.get_factory_inbox_counts(
  p_workspace_id uuid,
  p_factory_id uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  return (
    with actor as materialized (
      select member
      from public.workspace_members member
      join public.workspaces workspace on workspace.id = member.workspace_id
      where workspace.id = p_workspace_id and workspace.deletion_requested_at is null
        and member.user_id = auth.uid() and member.kind = 'human' and member.is_active
    ), factories as materialized (
      select factory.id
      from public.factories factory
      where factory.workspace_id = p_workspace_id
        and factory.status = 'active'
        and (p_factory_id is null or factory.id = p_factory_id)
        and internal.can_access_factory(p_workspace_id, factory.id)
    ), current_targets as materialized (
      select question.id as clarification_id
      from factories factory
      join public.sessions session on (session.workspace_id, session.factory_id) = (p_workspace_id, factory.id)
      join public.session_selected_stages selected_stage
        on (selected_stage.workspace_id, selected_stage.session_id, selected_stage.stage_id) =
          (session.workspace_id, session.id, session.current_stage_id)
      join public.session_artifacts artifact
        on (artifact.workspace_id, artifact.session_id, artifact.id, artifact.stage_id, artifact.version) =
          (session.workspace_id, session.id, session.current_artifact_id, session.current_stage_id, session.current_artifact_version)
      left join public.session_specification_clarifications question
        on (question.workspace_id, question.factory_id, question.session_id, question.stage_id, question.artifact_id, question.artifact_version) =
          (session.workspace_id, session.factory_id, session.id, session.specification_stage_id, artifact.id, artifact.version)
        and question.stage_id = session.current_stage_id and question.status = 'pending'
      cross join actor
      where session.archived_at is null and session.phase_status = 'awaiting_review'
        and session.current_artifact_id is not null
        and case when question.id is not null then true
          else internal.can_review_session_stage(session.id, p_workspace_id, session.current_stage_id, actor.member) end
    ), counts as (
      select count(*) filter (where clarification_id is null) as review,
        count(*) filter (where clarification_id is not null) as clarification
      from current_targets
    )
    select jsonb_build_object('review', counts.review, 'clarification', counts.clarification)
    from actor cross join counts
    where p_factory_id is null or exists (select 1 from factories)
  );
end;
$$;

revoke all on function public.get_factory_inbox_counts(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_factory_inbox_counts(uuid,uuid) to authenticated;