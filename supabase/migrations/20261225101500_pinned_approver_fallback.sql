-- Migration: pinned_approver_fallback
--
-- Removing a member prunes them from the live `pipeline_stages` approver lists,
-- so a stage whose only approver left falls back to owners and admins. A
-- published factory definition is immutable and keeps listing them. When every
-- approver a pinned stage listed had left, nobody could approve its sessions,
-- not even the workspace owner.
--
-- `internal.session_execution_stages` now leaves out listed approvers who are no
-- longer active human members of the workspace, which is what removal does to
-- live stages. Every approver check of a pinned session reads its stage here
-- (`approve_session_stage`, `can_review_session_stage`,
-- `release_session_review_hold`, plan auto-approval and their callers), so they
-- stay in step. A list with an active member left still excludes everyone else,
-- and a member who is invited back is an approver again. Live stages are
-- returned as before. The rest of the body is unchanged.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION internal.session_execution_stages(p_session public.sessions)
 RETURNS SETOF public.pipeline_stages
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if not p_session.execute_pinned_definition then
    return query select stage.* from public.pipeline_stages stage
    where (stage.workspace_id, stage.pipeline_id) = (p_session.workspace_id, p_session.pipeline_id);
    return;
  end if;

  return query
  select stage.* from jsonb_array_elements(internal.pinned_session_execution_definition(p_session)->'stages')
    with ordinality as compiled(value, position)
  cross join lateral jsonb_populate_record(null::public.pipeline_stages, jsonb_build_object(
    'id', compiled.value->>'id',
    'pipeline_id', p_session.pipeline_id,
    'workspace_id', p_session.workspace_id,
    'position', compiled.position,
    'slug', compiled.value->>'slug',
    'name', compiled.value->>'name',
    'description', compiled.value->>'description',
    'prompt_template_md', compiled.value->>'promptTemplateMd',
    'approver_member_ids', (
      -- The stored policy never changes, but membership does.
      select coalesce(jsonb_agg(listed.id order by listed.position), '[]'::jsonb)
      from jsonb_array_elements_text(compiled.value->'approverMemberIds')
        with ordinality listed(id, position)
      join public.workspace_members member
        on member.id = listed.id::uuid and member.workspace_id = p_session.workspace_id
      where member.kind = 'human' and member.is_active
    ),
    'anyone_can_approve', compiled.value->'anyoneCanApprove'
  )) stage;
end;
$function$;
