-- Migration: stale_review_conflicts_answer_412
--
-- Three review writes raised SQLSTATE 40001 when the caller's review was out of
-- date. PostgREST treats 40001 as a serialization failure and replays the
-- transaction, but a stale revision stays stale: the caller waited until its own
-- timeout and never received the conflict, while each replay held a connection.
--
-- They now raise PT412, as `approve_session_stage` already does for the same
-- condition, so PostgREST answers HTTP 412 at once:
--
-- * `internal.apply_artifact_feedback_batch` (feedback from the dashboard, the
--   factory API and specification answers)
-- * `public.write_artifact_review_comment`
-- * `public.transition_artifact_review_thread`
--
-- The bodies are otherwise unchanged. Raise 40001 only for a conflict that a
-- replay of the same request can win.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION internal.apply_artifact_feedback_batch(p_session_id uuid, p_workspace_id uuid, p_artifact_version integer, p_expected_stage_id uuid, p_expected_artifact_id uuid, p_expected_review_revision bigint, p_request_id uuid, p_selected_thread_ids uuid[], p_feedback_text text, p_agent_model_provider text, p_agent_model_name text, p_run_type text, p_requested_by_member_id uuid, p_requested_by_service_principal_id uuid)
 RETURNS TABLE(session_id uuid, workspace_id uuid, current_stage_id uuid, current_artifact_version integer, phase_status pipeline_phase_status, rejection_count integer, archived_at timestamp with time zone, job_id uuid, run_id uuid, job_created boolean, feedback_batch_id uuid)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  reviewed_session public.sessions;
  label text;
  prior public.artifact_feedback_batches;
  new_batch public.artifact_feedback_batches;
  thread public.artifact_review_threads;
  snapshots jsonb := '[]'::jsonb;
  snapshot jsonb;
  selected_ids uuid[];
  whole_feedback text := btrim(coalesce(p_feedback_text, ''));
  rendered_feedback text;
  checkpoint_run uuid;
  successor record;
  comment_count bigint;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_request_id is null or p_expected_review_revision is null or p_expected_review_revision < 0
    or p_artifact_version is null or p_artifact_version <= 0
    or p_expected_stage_id is null or p_expected_artifact_id is null then
    raise exception 'A request id and expected artifact, stage, version and review revision are required.' using errcode = '22023';
  end if;
  if cardinality(coalesce(p_selected_thread_ids, '{}'::uuid[])) > 20 then
    raise exception 'Select no more than 20 inline threads per feedback batch.' using errcode = '22001';
  end if;
  if exists (select 1 from unnest(p_selected_thread_ids) id where id is null)
    or (select count(*) from unnest(p_selected_thread_ids)) <>
      (select count(distinct id) from unnest(p_selected_thread_ids) id) then
    raise exception 'Selected inline thread ids must be unique and non-null.' using errcode = '22023';
  end if;
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into selected_ids
    from unnest(p_selected_thread_ids) id;
  if char_length(whole_feedback) > 4000 then
    raise exception 'Whole-stage feedback is limited to 4000 characters.' using errcode = '22001';
  end if;
  if cardinality(selected_ids) = 0 and nullif(btrim(whole_feedback, E' \t\r\n\f'), '') is null then
    raise exception 'Add whole-stage feedback or select at least one inline thread.' using errcode = '22023';
  end if;

  -- Match comment writers and lifecycle mutations: session is the shared
  -- serialization point, followed by actor, jobs and runs. No comment write
  -- can change the selected snapshot while this transaction holds the session.
  select s.* into reviewed_session from public.sessions s
    where s.id = p_session_id and s.workspace_id = p_workspace_id for no key update;
  if not found then raise exception 'Session not found.' using errcode = 'P0002'; end if;
  label := internal.artifact_feedback_actor_label(
    reviewed_session, p_requested_by_member_id, p_requested_by_service_principal_id);
  if label is null then
    if p_requested_by_service_principal_id is null then
      raise exception 'Active human workspace membership is required.' using errcode = '42501';
    end if;
    raise exception 'Service review actor is unavailable.' using errcode = '42501';
  end if;
  if p_requested_by_service_principal_id is not null and cardinality(selected_ids) <> 0 then
    raise exception 'Service feedback cannot select human review threads.' using errcode = '42501';
  end if;
  select b.* into prior from public.artifact_feedback_batches b
    where b.workspace_id = p_workspace_id and b.request_id = p_request_id and (
      b.requested_by_member_id = p_requested_by_member_id
      or b.requested_by_service_principal_id = p_requested_by_service_principal_id
    ) for share;
  if found then
    if prior.session_id is distinct from p_session_id or prior.artifact_id is distinct from p_expected_artifact_id
      or prior.stage_id is distinct from p_expected_stage_id or prior.artifact_version is distinct from p_artifact_version
      or prior.review_revision is distinct from p_expected_review_revision
      or prior.selected_thread_ids is distinct from selected_ids
      or prior.whole_stage_feedback is distinct from whole_feedback then
      raise exception 'Feedback request id was already used with different content.' using errcode = '23505';
    end if;
    return query select prior.session_id, prior.workspace_id, prior.stage_id, prior.artifact_version,
      'rejected'::public.pipeline_phase_status, prior.rejection_count, null::timestamptz,
      prior.job_id, prior.run_id, prior.job_created, prior.id;
    return;
  end if;

  if reviewed_session.archived_at is not null or reviewed_session.phase_status <> 'awaiting_review'
    or reviewed_session.current_stage_id is distinct from p_expected_stage_id
    or reviewed_session.current_artifact_id is distinct from p_expected_artifact_id
    or reviewed_session.current_artifact_version is distinct from p_artifact_version
    or reviewed_session.artifact_review_revision is distinct from p_expected_review_revision then
    raise exception 'Artifact or inline review changed. Refresh the review before submitting feedback.' using errcode = 'PT412';
  end if;
  if (select count(*) from public.artifact_review_threads t
    where t.id = any(selected_ids) and t.workspace_id = p_workspace_id and t.session_id = p_session_id
      and t.stage_id = p_expected_stage_id
      and (t.artifact_id = p_expected_artifact_id or t.artifact_version < p_artifact_version) and t.status = 'open') <> cardinality(selected_ids) then
    raise exception 'Selected inline threads must be open comments on this artifact or an earlier version of the same stage.' using errcode = '22023';
  end if;
  select count(*) into comment_count from public.artifact_review_comments c
    where c.workspace_id = p_workspace_id and c.thread_id = any(selected_ids);
  if comment_count > 100 then
    raise exception 'Selected threads contain more than 100 comments. Submit fewer threads.' using errcode = '22001';
  end if;
  for thread in select t.* from public.artifact_review_threads t
    where t.id = any(selected_ids) order by t.id loop
    snapshot := jsonb_build_object('thread_id', thread.id, 'thread_revision', thread.revision,
      'kind', thread.kind, 'anchor', thread.anchor,
      'source_artifact_id', thread.artifact_id, 'source_version', thread.artifact_version,
      'comments', internal.artifact_feedback_comment_snapshot(thread.id, p_workspace_id));
    snapshots := snapshots || jsonb_build_array(snapshot);
  end loop;
  rendered_feedback := internal.render_artifact_feedback_batch(whole_feedback, snapshots);
  if char_length(rendered_feedback) > 40000 then
    raise exception 'Combined feedback is limited to 40000 characters. Submit fewer threads or shorter notes.' using errcode = '22001';
  end if;
  checkpoint_run := internal.assert_reviewed_git_checkpoint(p_session_id, p_workspace_id, p_expected_artifact_id);
  select * into strict successor from public.reject_session_stage(
    p_session_id, p_workspace_id, p_artifact_version, rendered_feedback,
    p_agent_model_provider, p_agent_model_name, p_expected_stage_id, p_expected_artifact_id,
    p_run_type, p_requested_by_member_id
  );
  insert into public.artifact_feedback_batches (
    workspace_id, session_id, requested_by_member_id, requested_by_service_principal_id, actor_label, request_id,
    artifact_id, stage_id, artifact_version, review_revision, selected_thread_ids,
    whole_stage_feedback, rendered_feedback_text, checkpoint_run_id,
    job_id, run_id, rejection_count, job_created
  ) values (
    p_workspace_id, p_session_id, p_requested_by_member_id, p_requested_by_service_principal_id, label, p_request_id,
    p_expected_artifact_id, p_expected_stage_id, p_artifact_version, p_expected_review_revision, selected_ids,
    whole_feedback, rendered_feedback, checkpoint_run,
    successor.job_id, successor.run_id, successor.rejection_count, successor.job_created
  ) returning * into new_batch;
  for snapshot in select value from jsonb_array_elements(snapshots) loop
    insert into public.artifact_feedback_batch_threads (
      batch_id, workspace_id, session_id, artifact_id, thread_id, thread_revision, kind, anchor, comments
    ) values (
      new_batch.id, p_workspace_id, p_session_id, (snapshot->>'source_artifact_id')::uuid,
      (snapshot->>'thread_id')::uuid, (snapshot->>'thread_revision')::integer,
      snapshot->>'kind', snapshot->'anchor', snapshot->'comments'
    );
  end loop;
  return query select successor.session_id, successor.workspace_id, successor.current_stage_id,
    successor.current_artifact_version, successor.phase_status, successor.rejection_count,
    successor.archived_at, successor.job_id, successor.run_id, successor.job_created, new_batch.id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.write_artifact_review_comment(p_workspace_id uuid, p_thread_id uuid, p_body text, p_comment_id uuid DEFAULT NULL::uuid, p_expected_revision integer DEFAULT NULL::integer)
 RETURNS artifact_review_comments
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.workspace_members; thread public.artifact_review_threads; comment public.artifact_review_comments;
  token bigint; old_body text; event_kind text;
begin
  select * into thread from public.artifact_review_threads where id=p_thread_id and workspace_id=p_workspace_id;
  actor := internal.artifact_review_actor(p_workspace_id,thread.session_id);
  if p_comment_id is null then
    insert into public.artifact_review_comments(workspace_id,thread_id,author_member_id,author_label,body)
      values(p_workspace_id,p_thread_id,actor.id,internal.artifact_review_author_label(actor),p_body) returning * into comment;
    event_kind := 'commented';
  else
    select * into comment from public.artifact_review_comments where id=p_comment_id and thread_id=p_thread_id
      and workspace_id=p_workspace_id for update;
    if not found or comment.author_member_id <> actor.id then
      raise exception 'Only the comment author may edit it.' using errcode='42501';
    end if;
    if comment.revision is distinct from p_expected_revision then
      raise exception 'Review comment revision is stale.' using errcode='PT412';
    end if;
    old_body := comment.body;
    update public.artifact_review_comments set body=p_body, revision=revision+1,updated_at=clock_timestamp()
      where id=p_comment_id returning * into comment;
    event_kind := 'edited';
  end if;
  update public.artifact_review_threads set revision=revision+1,updated_at=clock_timestamp() where id=p_thread_id;
  update public.sessions set artifact_review_revision=artifact_review_revision+1 where id=thread.session_id
    returning artifact_review_revision into token;
  insert into public.artifact_review_events(workspace_id,thread_id,actor_member_id,actor_label,event_type,detail,review_revision)
    values(p_workspace_id,p_thread_id,actor.id,internal.artifact_review_author_label(actor),event_kind,
      jsonb_build_object('commentId',comment.id,'body',comment.body,'previousBody',old_body,'commentRevision',comment.revision),token);
  return comment;
end;
$function$;

CREATE OR REPLACE FUNCTION public.transition_artifact_review_thread(p_workspace_id uuid, p_thread_id uuid, p_expected_revision integer, p_status text, p_reason text)
 RETURNS artifact_review_threads
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.workspace_members; thread public.artifact_review_threads; can_review boolean; token bigint; old_status text;
begin
  select * into thread from public.artifact_review_threads where id=p_thread_id and workspace_id=p_workspace_id;
  actor := internal.artifact_review_actor(p_workspace_id,thread.session_id);
  select * into thread from public.artifact_review_threads where id=p_thread_id and workspace_id=p_workspace_id for update;
  if thread.revision is distinct from p_expected_revision then
    raise exception 'Review thread revision is stale.' using errcode='PT412';
  end if;
  can_review := internal.can_review_session_stage(thread.session_id, p_workspace_id, thread.stage_id, actor);
  if not coalesce(can_review,false) and (thread.kind='blocking' or actor.id <> thread.author_member_id) then
    raise exception 'Authorized human reviewer required.' using errcode='42501';
  end if;
  if p_status not in ('open','resolved','superseded') or p_status is null or p_status=thread.status
    or (thread.status <> 'open' and p_status <> 'open')
    or char_length(btrim(coalesce(p_reason,'')))=0 or char_length(p_reason)>10000 then
    raise exception 'Invalid review lifecycle transition.' using errcode='23514';
  end if;
  old_status := thread.status;
  update public.artifact_review_threads set status=p_status,revision=revision+1,updated_at=clock_timestamp()
    where id=p_thread_id returning * into thread;
  update public.sessions set artifact_review_revision=artifact_review_revision+1 where id=thread.session_id
    returning artifact_review_revision into token;
  insert into public.artifact_review_events(workspace_id,thread_id,actor_member_id,actor_label,event_type,detail,review_revision)
    values(p_workspace_id,p_thread_id,actor.id,internal.artifact_review_author_label(actor),
      case when p_status='open' then 'reopened' else p_status end,
      jsonb_build_object('previousStatus',old_status,'status',p_status,'reason',p_reason),token);
  return thread;
end;
$function$;
