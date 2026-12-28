-- Migration: name_stopped_workflow_refusals
--
-- Pausing or canceling a workflow retires its active jobs, but a member session
-- that waits for review keeps its open review. Approving it or asking for changes
-- queues a job, which this trigger refuses with PT409. That code also means open
-- blocking requests and changed factory access, and the review route could not
-- tell them apart, so it told reviewers to retry or to resolve requests that do
-- not exist.
--
-- The refusal now carries `workflow_paused` or `workflow_canceled` as its detail.
-- The code, the sentence, the locks and the condition are unchanged.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION internal.guard_factory_workflow_job_lifecycle() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  workflow_root_id uuid;
  stopped_status text;
begin
  workflow_root_id := internal.find_factory_workflow_lifecycle_root(new.session_id);
  if workflow_root_id is null then return new; end if;
  perform 1 from public.sessions session where (session.id, session.workspace_id) = (new.session_id, new.workspace_id)
  for no key update;
  select execution.lifecycle_status into stopped_status from internal.factory_workflow_executions execution
  where (execution.root_session_id, execution.workspace_id) = (workflow_root_id, new.workspace_id)
    and execution.lifecycle_status <> 'running';
  if found then
    raise exception 'Workflow execution is paused or canceled.'
      using errcode = 'PT409', detail = 'workflow_' || stopped_status;
  end if;
  return new;
end;
$$;
