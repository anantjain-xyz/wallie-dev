drop function public.save_workspace_run_retention(uuid,uuid,integer,integer,integer);

create function public.save_workspace_run_retention(
  p_workspace_id uuid,
  p_actor_user_id uuid,
  p_expected_limits jsonb,
  p_confirm_shortening boolean,
  p_transcript_days integer default null,
  p_evidence_days integer default null,
  p_context_days integer default null
) returns public.workspace_run_retention language plpgsql security invoker set search_path = '' as $$
declare
  saved public.workspace_run_retention;
begin
  perform 1 from public.workspaces w
    where w.id = p_workspace_id and w.deletion_requested_at is null for no key update;
  if not found then raise exception 'Workspace is unavailable.' using errcode = 'P0002'; end if;
  perform 1 from public.workspace_members m
    where m.workspace_id = p_workspace_id and m.user_id = p_actor_user_id and m.kind = 'human'
      and m.is_active and m.role in ('owner', 'admin') for share;
  if not found then raise exception 'Workspace administrator access is required.' using errcode = '42501'; end if;

  select * into saved from public.workspace_run_retention where workspace_id = p_workspace_id;
  if p_expected_limits is distinct from jsonb_build_object(
    'transcriptDays', saved.transcript_days,
    'evidenceDays', saved.evidence_days,
    'contextDays', saved.context_days
  ) then
    raise exception 'Retention limits changed.' using errcode = 'PT409';
  end if;
  if p_confirm_shortening is not true and (
    (p_transcript_days is not null and (saved.transcript_days is null or p_transcript_days < saved.transcript_days))
    or (p_evidence_days is not null and (saved.evidence_days is null or p_evidence_days < saved.evidence_days))
    or (p_context_days is not null and (saved.context_days is null or p_context_days < saved.context_days))
  ) then
    raise exception 'Shorter retention limits require confirmation.' using errcode = 'PT422';
  end if;

  if saved.workspace_id is not null and
    (saved.transcript_days, saved.evidence_days, saved.context_days)
      is not distinct from (p_transcript_days, p_evidence_days, p_context_days) then
    return saved;
  end if;

  insert into public.workspace_run_retention (workspace_id, transcript_days, evidence_days, context_days)
  values (p_workspace_id, p_transcript_days, p_evidence_days, p_context_days)
  on conflict (workspace_id) do update
  set transcript_days = excluded.transcript_days, evidence_days = excluded.evidence_days,
    context_days = excluded.context_days,
    updated_at = clock_timestamp(), last_swept_at = null
  returning * into strict saved;
  return saved;
end;
$$;

revoke all on function public.save_workspace_run_retention(uuid,uuid,jsonb,boolean,integer,integer,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.save_workspace_run_retention(uuid,uuid,jsonb,boolean,integer,integer,integer)
  to service_role;
