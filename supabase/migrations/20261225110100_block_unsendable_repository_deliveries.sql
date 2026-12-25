-- Migration: block_unsendable_repository_deliveries
--
-- `claim_factory_workflow_repository_delivery` marks a secondary-repository
-- delivery blocked when its delivery fence refuses it, for example after the
-- execution grant was revoked. It wrote the reason from
-- `claim_factory_workflow_repository_delivery.blocker`, but a function name
-- qualifies parameters, not variables declared in its body, so the update raised
-- 42P01. The delivery stayed pending, was claimed again on every pass, and the
-- workflow never showed why it stopped.
--
-- The variable is now `blocked_by`, as in
-- `settle_factory_workflow_repository_delivery`. The body is otherwise unchanged.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.claim_factory_workflow_repository_delivery(p_root_session_id uuid, p_workspace_id uuid, p_factory_id uuid, p_generation bigint, p_owner uuid, p_join_id uuid, p_repository_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  execution internal.factory_workflow_executions;
  manifest internal.factory_workflow_joins;
  target internal.factory_workflow_repository_delivery_targets;
  intent internal.factory_workflow_repository_delivery_intents;
  progress internal.factory_workflow_repository_delivery_state;
  blocked_by text;
  validation internal.factory_workflow_repository_validation_attempts;
begin
  perform internal.assert_checkpoint_publication_service();
  execution := internal.lock_factory_workflow_owner(p_root_session_id,p_workspace_id,p_factory_id,p_generation,p_owner);
  if execution.lifecycle_status <> 'running' then return null; end if;
  select * into manifest from internal.factory_workflow_joins
  where (root_session_id,join_id,workspace_id,factory_id) = (p_root_session_id,p_join_id,p_workspace_id,p_factory_id);
  if not found then return null; end if;
  select * into target from internal.factory_workflow_repository_delivery_targets
  where (root_session_id,join_id,repository_id) = (p_root_session_id,p_join_id,p_repository_id);
  if not found then return null; end if;
  select * into progress from internal.factory_workflow_repository_delivery_state
  where (root_session_id,join_id,repository_id) = (p_root_session_id,p_join_id,p_repository_id);
  if progress.status not in ('claimed','pending') or progress.next_attempt_at > clock_timestamp()
    or (progress.status='claimed' and progress.claim_generation=execution.generation and progress.claim_until>clock_timestamp())
    then return null; end if;
  select * into intent from internal.factory_workflow_repository_delivery_intents
  where (root_session_id,join_id,repository_id) = (p_root_session_id,p_join_id,p_repository_id);
  blocked_by := internal.factory_workflow_repository_delivery_fence(execution,manifest,target,intent);
  if blocked_by is not null then
    if blocked_by <> 'join_unavailable' then
      update internal.factory_workflow_repository_delivery_state set status='blocked',blocker=blocked_by,
        claim_id=null,claim_generation=null,claim_until=null
      where (root_session_id,join_id,repository_id) = (p_root_session_id,p_join_id,p_repository_id);
    end if;
    return null;
  end if;
  update internal.factory_workflow_repository_delivery_state
  set status='claimed',blocker=null,claim_id=gen_random_uuid(),claim_generation=execution.generation,
    claim_until=least(clock_timestamp()+interval '2 minutes',target.deadline_at),attempts=attempts+1,
    prospective_remote_ref=prospective_remote_ref or intent.retained_ref is not null
  where (root_session_id,join_id,repository_id) = (p_root_session_id,p_join_id,p_repository_id)
  returning * into progress;
  select * into strict validation from internal.factory_workflow_repository_validation_attempts
  where (root_session_id,join_id,repository_id,validation_run_id) =
    (p_root_session_id,p_join_id,p_repository_id,intent.validation_run_id);
  return jsonb_build_object('target',to_jsonb(target),'intent',jsonb_build_object(
      'candidate_sha',intent.candidate_sha,'tree_sha',intent.tree_sha,
      'bundle_sha256',intent.bundle_sha256,'retained_ref',intent.retained_ref),
    'validation',to_jsonb(validation),
    'leaseId',progress.claim_id,'generation',progress.claim_generation,'expiresAt',progress.claim_until);
end;
$function$;
