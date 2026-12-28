-- Migration: record_emptied_approver_lists
--
-- Removing a member prunes them from the approver list of each stage. Once the
-- last listed approver has left, workspace owners and admins approve the stage.
-- The emptied list looked the same as one nobody was ever added to, so the
-- pipeline page could not say why owners and admins approve.
--
-- `pipeline_stages.approvers_left_at` now records when that happened. Removal
-- sets it. Saving the stage with an approver, or letting anyone approve it,
-- clears it. It explains the policy and never decides it: every approver check
-- still reads only `anyone_can_approve` and `approver_member_ids`. Stages whose
-- list was already empty stay null, because nothing recorded the cause.
--
-- Both functions keep their signatures, results, locks and grants.

set lock_timeout = '5s';

alter table public.pipeline_stages add column approvers_left_at timestamptz;

comment on column public.pipeline_stages.approvers_left_at is
  'When the last listed approver left the workspace. Null when the list was not emptied that way.';

create or replace function internal.remove_workspace_member(target_member_id uuid, expected_workspace_id uuid)
 RETURNS TABLE(id uuid, full_name text, email text, role member_role)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  removed_id uuid;
  removed_full_name text;
  removed_email text;
  removed_role public.member_role;
begin
  -- Removal needs the pipelines, the member and the member's factories. Session
  -- creation and factory settings hold a member or factory lock while they wait
  -- for a pipeline, so waiting here with the pipelines locked would deadlock.
  -- Take the whole set without waiting past the pipelines. The rolled-back block
  -- releases every lock of a failed try and lets the other transaction finish.
  for attempt in 1..20 loop
    begin
      perform pipeline.id from public.pipelines pipeline
      where pipeline.workspace_id = expected_workspace_id
      order by pipeline.id
      for update;
      perform 1 from public.workspace_members wm
      where wm.id = target_member_id and wm.workspace_id = expected_workspace_id
      for no key update nowait;
      -- The suspension audit trigger locks the same factories.
      perform 1 from public.factories factory
      where factory.workspace_id = expected_workspace_id
        and (factory.is_default or exists (
          select 1 from public.factory_members membership
          where membership.workspace_id = expected_workspace_id
            and membership.factory_id = factory.id
            and membership.member_id = target_member_id
            and membership.revoked_at is null
        ))
      order by factory.id
      for update nowait;
      exit;
    exception when lock_not_available then
      perform pg_catalog.pg_sleep(0.05);
    end;
  end loop;

  -- Serialize pruning with pipeline rewrites before changing membership. An
  -- editor that read an earlier member list must revalidate after this lock.
  -- After a second of lock contention this waits like any other writer.
  perform pipeline.id from public.pipelines pipeline
  where pipeline.workspace_id = expected_workspace_id
  order by pipeline.id
  for update;

  update public.workspace_members wm
  set is_active = false
  where wm.id = target_member_id
    and wm.workspace_id = expected_workspace_id
    and wm.kind = 'human'
    and wm.is_active = true
    and wm.role <> 'owner'
  returning wm.id, wm.full_name, wm.email, wm.role
  into removed_id, removed_full_name, removed_email, removed_role;

  if removed_id is null then
    return;
  end if;

  update public.pipeline_stages ps
  set approver_member_ids = array_remove(ps.approver_member_ids, target_member_id),
    approvers_left_at = case
      when not ps.anyone_can_approve
        and cardinality(array_remove(ps.approver_member_ids, target_member_id)) = 0
        then statement_timestamp()
    end
  where ps.workspace_id = expected_workspace_id
    and target_member_id = any(ps.approver_member_ids);

  return query
    select removed_id, removed_full_name, removed_email, removed_role;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rewrite_default_pipeline_with_approval_policy(target_workspace_id uuid, pipeline_name text, stage_payload jsonb, operating_rules_md text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  existing_stage_ids uuid[];
  rewrite_result jsonb;
begin
  -- Snapshot stage IDs before the legacy rewrite runs so an omitted policy can
  -- preserve existing stages without granting workspace-wide approval to a
  -- newly inserted stage (including one submitted with an unknown UUID).
  select coalesce(array_agg(ps.id), '{}'::uuid[])
  into existing_stage_ids
  from public.pipeline_stages ps
  join public.pipelines p on p.id = ps.pipeline_id
  where p.workspace_id = target_workspace_id
    and p.is_default = true;

  rewrite_result := public.rewrite_default_pipeline(
    target_workspace_id,
    pipeline_name,
    stage_payload,
    operating_rules_md
  );

  if not coalesce((rewrite_result ->> 'ok')::boolean, false) then
    return rewrite_result;
  end if;

  update public.pipeline_stages ps
  set anyone_can_approve = case
    when payload.stage ? 'anyoneCanApprove'
      then (payload.stage ->> 'anyoneCanApprove')::boolean
    when nullif(payload.stage ->> 'id', '')::uuid = any(existing_stage_ids)
      then ps.anyone_can_approve
    else false
  end
  from public.pipelines p,
       jsonb_array_elements(stage_payload) as payload(stage)
  where p.workspace_id = target_workspace_id
    and p.is_default = true
    and ps.pipeline_id = p.id
    and ps.slug = payload.stage ->> 'slug';

  -- A stage that has approvers again, or that anyone can approve, needs no reason
  -- for its owner and admin fallback.
  update public.pipeline_stages ps
  set approvers_left_at = null
  from public.pipelines p
  where p.workspace_id = target_workspace_id
    and p.is_default = true
    and ps.pipeline_id = p.id
    and ps.approvers_left_at is not null
    and (ps.anyone_can_approve or cardinality(ps.approver_member_ids) > 0);

  return rewrite_result;
end;
$$;
