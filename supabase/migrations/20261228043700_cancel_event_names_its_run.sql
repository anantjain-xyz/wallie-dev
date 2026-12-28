-- Migration: cancel_event_names_its_run
--
-- A cancellation is recorded in `internal.session_cancellation_requests` when
-- the session has no execution grant, and in
-- `internal.session_mutation_receipts` when it has one. The outbound
-- `session.canceled` event took its run only from the first table, so receivers
-- got no `runId` for a session admitted with a grant, whether a person or a
-- machine client canceled it.
--
-- The receipt has no column for the requested run, and its `runIds` can list
-- other runs too. `internal.factory_outcome_canceled_run_id` already finds the
-- requested one for the outcome log, so the event now uses the same function.
-- Everything else in this trigger function is unchanged. Events already
-- recorded keep their payload: one event id always has the same content, also
-- when it is sent again.

set lock_timeout = '5s';

create or replace function internal.capture_factory_outbound_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  stage_id uuid;
  artifact_version integer;
  session_created_at timestamptz;
  started_run public.agent_runs;
  review_ready boolean:=false;
begin
  case tg_table_name
    when 'sessions' then
      perform internal.emit_factory_outbound_event(new.workspace_id,new.id,'session.created',new.id::text);
    when 'session_git_roots' then
      -- Legacy sessions become eligible only after an immutable writer is known.
      select session.created_at into session_created_at from public.sessions session
      where (session.workspace_id,session.id,session.github_repository_id)=(new.workspace_id,new.session_id,new.repository_id)
        and not session.execute_pinned_definition;
      if found then
        perform internal.emit_factory_outbound_event(new.workspace_id,new.session_id,'session.created',new.session_id::text,
          p_occurred_at=>session_created_at);
      end if;
    when 'session_job_git_inputs' then
      -- The lineage guard locks the session, job and exact running attempt before
      -- binding the input. Starts after the root already use the normal trigger.
      select run.* into started_run from public.agent_runs run
      join public.session_git_roots root on (root.workspace_id,root.session_id,root.repository_id)=
        (run.workspace_id,run.session_id,new.repository_id)
      join public.sessions session on (session.workspace_id,session.id,session.github_repository_id)=
        (root.workspace_id,root.session_id,root.repository_id)
      where (run.workspace_id,run.session_id,run.agent_job_id,run.id,run.attempt_count)=
        (new.workspace_id,new.session_id,new.job_id,new.pinned_run_id,new.pinned_attempt_count)
        and not session.execute_pinned_definition and run.status='running' and run.started_at<=root.created_at;
      if found then
        perform internal.emit_factory_outbound_event(new.workspace_id,new.session_id,'run.started',
          started_run.id::text || ':' || started_run.attempt_count::text,started_run.id,started_run.attempt_count,
          started_run.stage_id,p_run_status=>started_run.status,p_occurred_at=>started_run.started_at);
      end if;
    when 'session_mutation_receipts' then
      if new.operation='cancel' then
        perform internal.emit_factory_outbound_event(new.workspace_id,new.session_id,'session.canceled',new.id::text,
          p_run_id=>internal.factory_outcome_canceled_run_id(new));
      end if;
    when 'session_cancellation_requests' then
      perform internal.emit_factory_outbound_event(new.workspace_id,new.session_id,'session.canceled',
        new.session_id::text || ':' || new.expected_run_id::text,p_run_id=>new.expected_run_id);
    when 'agent_runs' then
      if tg_op='UPDATE' and (old.status,old.attempt_count) is not distinct from (new.status,new.attempt_count) then return new; end if;
      if new.status='running' and new.attempt_count>0 then
        perform internal.emit_factory_outbound_event(new.workspace_id,new.session_id,'run.started',
          new.id::text || ':' || new.attempt_count::text,new.id,new.attempt_count,new.stage_id,p_run_status=>new.status);
      elsif new.status in ('success','error','canceled') then
        perform internal.emit_factory_outbound_event(new.workspace_id,new.session_id,'run.completed',
          new.id::text || ':' || coalesce(new.attempt_count,0)::text,new.id,new.attempt_count,new.stage_id,p_run_status=>new.status);
      end if;
    when 'session_conversation_messages' then
      perform internal.emit_factory_outbound_event(new.workspace_id,new.session_id,'conversation.message_added',
        new.session_id::text || ':' || new.sequence::text,new.run_id,new.attempt_count,p_artifact_id=>new.artifact_id,
        p_message_sequence=>new.sequence);
      review_ready:=new.kind='review_ready';
    when 'session_git_checkpoints' then
      review_ready:=true;
    when 'session_stage_approval_receipts' then
      perform internal.emit_factory_outbound_event(new.workspace_id,new.session_id,'review.approved',new.id::text,
        p_stage_id=>new.stage_id,p_artifact_id=>new.artifact_id,p_artifact_version=>new.artifact_version);
    when 'artifact_feedback_batches' then
      perform internal.emit_factory_outbound_event(new.workspace_id,new.session_id,'review.changes_requested',new.id::text,
        p_stage_id=>new.stage_id,p_artifact_id=>new.artifact_id,p_artifact_version=>new.artifact_version);
    when 'session_specification_clarifications' then
      if tg_op='INSERT' and new.status='pending' then
        perform internal.emit_factory_outbound_event(new.workspace_id,new.session_id,'review.clarification_requested',
          new.id::text,new.run_id,new.attempt_count,new.stage_id,new.artifact_id,new.artifact_version,p_clarification_id=>new.id);
      elsif tg_op='UPDATE' and old.status='pending' and new.status='answered' then
        perform internal.emit_factory_outbound_event(new.workspace_id,new.session_id,'review.clarification_answered',
          new.id::text,new.run_id,new.attempt_count,new.stage_id,new.artifact_id,new.artifact_version,p_clarification_id=>new.id);
      end if;
  end case;
  -- Both publication paths identify the same immutable artifact. A checkpoint
  -- and its canonical conversation marker collapse to one ready event.
  if review_ready then
    select artifact.stage_id,artifact.version into stage_id,artifact_version from public.session_artifacts artifact
    where (artifact.id,artifact.workspace_id,artifact.session_id)=(new.artifact_id,new.workspace_id,new.session_id);
    if found then
      perform internal.emit_factory_outbound_event(new.workspace_id,new.session_id,'review.ready',
        new.artifact_id::text,new.run_id,new.attempt_count,stage_id,new.artifact_id,artifact_version);
    end if;
  end if;
  return new;
end;
$function$;
