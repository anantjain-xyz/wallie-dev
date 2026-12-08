-- Automatic repair of automated-reviewer comments while a session is held.
--
-- Extends automatic CI repair (20261217120000). A pipeline that holds review
-- can also opt in to `auto_repair_review_comments`: when the held head's
-- latest GitHub observation shows unresolved inline review threads opened by
-- a GitHub Bot account (an automated reviewer) that Wallie has not addressed
-- yet, and no check is still running, the worker collects the threads'
-- comments on the trusted side and starts the same once-per-head, capped,
-- budgeted same-stage repair as for failed CI. When CI failed on the same
-- head and both opt-ins are on, one repair carries both kinds of evidence.
--
-- The agent never writes to GitHub. It reports a disposition per thread
-- (`fixed`, or `declined` with a reason) in a file outside the checkout; the
-- worker validates and records it here before the repaired version is
-- published, and a trusted drain replies on (and, for `fixed`, resolves)
-- each thread once the pull request head is the repaired commit.
--
-- A thread counts as addressed while a recorded disposition's comment
-- watermark (`last_comment_id`, the newest non-Wallie comment the repair
-- saw) is at least the thread's newest non-Wallie comment now. A new bot
-- comment after Wallie's reply raises the thread's newest id above the
-- watermark and makes it unaddressed again. With the flag off nothing here
-- changes behavior.

alter table public.pipeline_review_ready_settings
  add column auto_repair_review_comments boolean not null default false,
  add constraint pipeline_review_ready_settings_auto_repair_comments_requires_hold
    check (not auto_repair_review_comments or hold_until_review_ready);

-- `reason` names the repair's primary evidence: `ci_failure` whenever failed
-- checks are included (with or without threads), `review_comments` for a
-- repair of review threads alone. `review_threads` lists the threads a repair
-- received (identities and locations only; comment text stays in `evidence`).
alter table public.session_review_repairs
  drop constraint session_review_repairs_reason_check,
  add constraint session_review_repairs_reason_check check (reason in ('ci_failure','review_comments')),
  drop constraint session_review_repairs_failed_checks_check,
  add constraint session_review_repairs_failed_checks_check check (jsonb_typeof(failed_checks) = 'array'
    and jsonb_array_length(failed_checks) between 0 and 100 and pg_column_size(failed_checks) <= 32768),
  add column review_threads jsonb not null default '[]'::jsonb,
  add constraint session_review_repairs_review_threads_check check (jsonb_typeof(review_threads) = 'array'
    and jsonb_array_length(review_threads) <= 20 and pg_column_size(review_threads) <= 16384),
  add constraint session_review_repairs_reason_shape check (
    (reason = 'ci_failure') = (jsonb_array_length(failed_checks) >= 1)
    and (reason = 'ci_failure' or jsonb_array_length(review_threads) >= 1)
  );
-- Members read thread identities and locations, never the comment text.
grant select (review_threads) on public.session_review_repairs to authenticated;

-- One row per review thread a started repair received. The disposition is
-- the agent's validated report; the write-back columns track Wallie's reply
-- and resolution on GitHub.
create table public.session_review_thread_dispositions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  session_id uuid not null references public.sessions(id) on delete cascade,
  repair_id uuid not null references public.session_review_repairs(id) on delete cascade,
  -- Wallie's short key for the thread in the prompt and the disposition file.
  thread_key text not null check (thread_key ~ '^t[1-9][0-9]?$'),
  thread_id text not null check (thread_id ~ '^[A-Za-z0-9_=-]{1,200}$'),
  root_comment_id bigint not null check (root_comment_id > 0),
  -- The newest non-Wallie comment the repair saw: the addressed watermark.
  last_comment_id bigint not null check (last_comment_id >= root_comment_id),
  path text check (path is null or char_length(path) between 1 and 300),
  line integer check (line is null or line > 0),
  disposition text check (disposition is null or disposition in ('fixed','declined')),
  reason text check (reason is null or char_length(reason) between 1 and 500),
  recorded_at timestamptz,
  write_back_status text check (write_back_status is null
    or write_back_status in ('pending','done','failed','skipped')),
  write_back_attempts integer not null default 0 check (write_back_attempts between 0 and 100),
  write_back_error text check (write_back_error is null or write_back_error ~ '^[a-z][a-z0-9_]{0,63}$'),
  write_back_claim_token uuid,
  write_back_claimed_until timestamptz,
  write_back_next_at timestamptz,
  -- The repaired commit the reply names; set when the write-back is claimed.
  addressed_sha text check (addressed_sha is null or addressed_sha ~ '^[a-f0-9]{40}$'),
  reply_comment_id bigint check (reply_comment_id is null or reply_comment_id > 0),
  replied_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (repair_id, thread_key),
  unique (repair_id, thread_id),
  constraint session_review_thread_dispositions_shape check (
    (disposition is null) = (recorded_at is null)
    and (disposition is null) = (write_back_status is null)
    and (coalesce(disposition,'') = 'declined') = (reason is not null)
    and (resolved_at is null or coalesce(disposition,'') = 'fixed')
    and (write_back_claim_token is null) = (write_back_claimed_until is null)
  )
);
create index session_review_thread_dispositions_session_idx
  on public.session_review_thread_dispositions(session_id, thread_id);
create index session_review_thread_dispositions_workspace_idx
  on public.session_review_thread_dispositions(workspace_id);
create index session_review_thread_dispositions_pending_idx
  on public.session_review_thread_dispositions(updated_at, id) where write_back_status = 'pending';
alter table public.session_review_thread_dispositions enable row level security;
revoke all on public.session_review_thread_dispositions from public,anon,authenticated,service_role;
grant select on public.session_review_thread_dispositions to service_role;
grant select (id,workspace_id,session_id,repair_id,thread_key,thread_id,root_comment_id,last_comment_id,
  path,line,disposition,reason,recorded_at,write_back_status,write_back_attempts,write_back_error,
  addressed_sha,reply_comment_id,replied_at,resolved_at,created_at,updated_at)
  on public.session_review_thread_dispositions to authenticated;
create policy session_review_thread_dispositions_read on public.session_review_thread_dispositions
  for select to authenticated using (internal.can_access_session(session_id));
comment on table public.session_review_thread_dispositions is
  'Per review thread of an automatic comment repair: the agent''s validated disposition and Wallie''s trusted GitHub write-back.';

-- Start one automatic repair for an active hold: failed CI, automated-review
-- threads, or both on the same head. Same locks, fence, cap, budget and
-- refusals as 20261217120000; outcomes unchanged:
--   started   the hold closed as `repair_started`; a same-stage job/run is queued
--   skipped   the hold released to the human as `repair_skipped` with the reason
--   not_held  no active hold for exactly this artifact (released, canceled, superseded)
--   disabled  the pipeline no longer holds or no longer repairs an included kind; hold unchanged
--   stale     the observation is not the current, settled head that shows this evidence; hold unchanged
--   busy      the session already has active work; hold unchanged
drop function public.start_session_review_repair(uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text);
create function public.start_session_review_repair(
  p_session_id uuid,p_artifact_id uuid,p_reason text,p_head_sha text,p_observation_id uuid,
  p_blockers jsonb,p_failed_checks jsonb,p_evidence jsonb,p_rendered_feedback text,
  p_agent_model_provider text,p_agent_model_name text,p_run_type text default 'code',
  p_review_threads jsonb default '[]'::jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare owner public.sessions; sync public.session_pr_sync; queue public.session_pr_refresh_queue;
  observation public.session_pr_verification_observations; epoch public.session_pr_epochs;
  checkpoint public.session_git_checkpoints; stage public.pipeline_stages; policy public.execution_policy_revisions;
  existing public.session_review_repairs; repair public.session_review_repairs;
  auto_repair boolean; auto_repair_comments boolean; agent jsonb; provider text; model text; reviewed_checkpoint uuid;
  created_job uuid; created_run uuid; prior_repairs integer; code text; item jsonb;
  with_checks boolean; with_threads boolean;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_session_id is null or p_artifact_id is null or p_observation_id is null
    or p_reason is null or p_reason not in ('ci_failure','review_comments')
    or p_head_sha is null or p_head_sha !~ '^[a-f0-9]{40}$' then
    raise exception 'Invalid automatic repair request.' using errcode='22023';
  end if;
  perform internal.assert_review_hold_blockers(p_blockers);
  if jsonb_typeof(p_failed_checks) is distinct from 'array'
    or jsonb_array_length(p_failed_checks) > 100 or pg_column_size(p_failed_checks) > 32768 then
    raise exception 'Invalid automatic repair checks.' using errcode='22023';
  end if;
  for item in select value from jsonb_array_elements(p_failed_checks) loop
    if jsonb_typeof(item) is distinct from 'object'
      or exists (select 1 from jsonb_object_keys(item) k where k not in ('kind','name','conclusion'))
      or coalesce(item->>'kind','') not in ('check_run','status','workflow_run')
      or jsonb_typeof(item->'name') is distinct from 'string' or char_length(item->>'name') not between 1 and 200
      or (item ? 'conclusion' and jsonb_typeof(item->'conclusion') not in ('string','null'))
      or char_length(coalesce(item->>'conclusion','')) > 100 then
      raise exception 'Invalid automatic repair checks.' using errcode='22023';
    end if;
  end loop;
  if jsonb_typeof(p_review_threads) is distinct from 'array'
    or jsonb_array_length(p_review_threads) > 20 or pg_column_size(p_review_threads) > 16384 then
    raise exception 'Invalid automatic repair threads.' using errcode='22023';
  end if;
  for item in select value from jsonb_array_elements(p_review_threads) loop
    if jsonb_typeof(item) is distinct from 'object'
      or exists (select 1 from jsonb_object_keys(item) k
        where k not in ('key','threadId','rootCommentId','lastCommentId','path','line','outdated'))
      or coalesce(item->>'key','') !~ '^t[1-9][0-9]?$'
      or coalesce(item->>'threadId','') !~ '^[A-Za-z0-9_=-]{1,200}$'
      or jsonb_typeof(item->'rootCommentId') is distinct from 'number'
      or jsonb_typeof(item->'lastCommentId') is distinct from 'number'
      or (item->>'rootCommentId') !~ '^[1-9][0-9]{0,17}$' or (item->>'lastCommentId') !~ '^[1-9][0-9]{0,17}$'
      or (item->>'lastCommentId')::bigint < (item->>'rootCommentId')::bigint
      or (item ? 'path' and (jsonb_typeof(item->'path') not in ('string','null')
        or char_length(coalesce(item->>'path','x')) not between 1 and 300))
      or (item ? 'line' and jsonb_typeof(item->'line') not in ('number','null'))
      or (jsonb_typeof(item->'line') = 'number' and coalesce(item->>'line','') !~ '^[1-9][0-9]{0,8}$')
      or (item ? 'outdated' and jsonb_typeof(item->'outdated') is distinct from 'boolean') then
      raise exception 'Invalid automatic repair threads.' using errcode='22023';
    end if;
  end loop;
  if (select count(distinct value->>'key') from jsonb_array_elements(p_review_threads))
      <> jsonb_array_length(p_review_threads)
    or (select count(distinct value->>'threadId') from jsonb_array_elements(p_review_threads))
      <> jsonb_array_length(p_review_threads) then
    raise exception 'Invalid automatic repair threads.' using errcode='22023';
  end if;
  with_checks := jsonb_array_length(p_failed_checks) > 0;
  with_threads := jsonb_array_length(p_review_threads) > 0;
  -- `ci_failure` exactly when checks are included; a thread-only repair is
  -- `review_comments`.
  if (p_reason = 'ci_failure') is distinct from with_checks or not (with_checks or with_threads) then
    raise exception 'Invalid automatic repair request.' using errcode='22023';
  end if;
  if jsonb_typeof(p_evidence) is distinct from 'object' or pg_column_size(p_evidence) > 98304
    or p_evidence->>'version' is distinct from '1' or p_evidence->>'reason' is distinct from p_reason
    or p_evidence->>'headSha' is distinct from p_head_sha
    or (with_threads and jsonb_typeof(p_evidence->'reviewComments') is distinct from 'object') then
    raise exception 'Invalid automatic repair evidence.' using errcode='22023';
  end if;
  if p_rendered_feedback is null or char_length(p_rendered_feedback) not between 1 and 40000 then
    raise exception 'Invalid automatic repair evidence.' using errcode='22023';
  end if;
  if p_run_type is null or p_run_type not in ('project','code') then
    raise exception 'Run type must be project or code' using errcode='22023';
  end if;

  select * into owner from public.sessions where id=p_session_id for no key update;
  if not found then return jsonb_build_object('outcome','not_held'); end if;
  perform 1 from public.agent_jobs where agent_jobs.session_id=owner.id order by id for update;
  perform 1 from public.agent_runs where agent_runs.session_id=owner.id order by id for update;
  select * into sync from public.session_pr_sync where session_id=p_session_id for update;
  if not found or sync.review_hold_started_at is null or sync.review_hold_released_at is not null
    or sync.review_hold_artifact_id is distinct from p_artifact_id
    or sync.pending_review_artifact_id is distinct from p_artifact_id
    or sync.review_hold_deadline_at <= clock_timestamp()
    or owner.phase_status <> 'in_progress' or owner.archived_at is not null
    or owner.current_artifact_id is distinct from p_artifact_id
    or not exists (select 1 from public.workspaces w where w.id=owner.workspace_id and w.deletion_requested_at is null) then
    return jsonb_build_object('outcome','not_held');
  end if;

  -- The settings are read under a share lock so a concurrent opt-out either
  -- commits first (disabled) or waits for this decision. Every included kind
  -- of evidence needs its own opt-in.
  select setting.auto_repair_ci, setting.auto_repair_review_comments into auto_repair, auto_repair_comments
    from public.pipeline_review_ready_settings setting
    where setting.pipeline_id=owner.pipeline_id and setting.workspace_id=owner.workspace_id for share;
  -- Paused continuity releases every gate through the sweep; never start
  -- new work behind it.
  if (with_checks and not coalesce(auto_repair,false))
    or (with_threads and not coalesce(auto_repair_comments,false))
    or internal.session_review_hold_settle_seconds(p_session_id) is null
    or not exists (select 1 from internal.git_continuity_release_control control
      where control.singleton and control.enabled) then
    return jsonb_build_object('outcome','disabled');
  end if;

  -- The decision must rest on the refresh queue's latest completed GitHub
  -- observation of exactly the held head with every check finished. Failed
  -- checks need at least one failure; threads must each be an unresolved
  -- thread of that observation whose root comment a Bot wrote.
  select * into queue from public.session_pr_refresh_queue where session_id=p_session_id;
  select * into epoch from public.session_pr_epochs where id=sync.current_epoch_id and session_id=p_session_id;
  select * into observation from public.session_pr_verification_observations
    where id=p_observation_id and session_id=p_session_id;
  select * into checkpoint from public.session_git_checkpoints
    where run_id=sync.desired_checkpoint_run_id and session_id=p_session_id;
  if queue.session_id is null or queue.status is distinct from 'current'
    or queue.last_observation_id is distinct from p_observation_id
    or observation.id is null or observation.source is distinct from 'github'
    or sync.status is distinct from 'synced' or epoch.id is null or epoch.pr_state is distinct from 'open'
    or epoch.pr_number is null
    or observation.pr_epoch_id is distinct from epoch.id
    or observation.pr_number is distinct from epoch.pr_number
    or observation.head_sha is distinct from epoch.pr_head_sha
    or observation.head_sha is distinct from p_head_sha
    or observation.checkpoint_run_id is distinct from sync.desired_checkpoint_run_id
    or checkpoint.run_id is null or checkpoint.artifact_id is distinct from p_artifact_id
    or checkpoint.output_sha is distinct from p_head_sha
    or observation.payload->>'githubAccess' is distinct from 'available'
    or observation.payload->'pr'->>'state' is distinct from 'open'
    or coalesce(observation.payload->>'checks','') not in ('passed','blocked')
    or observation.payload->'allChecks'->>'sha' is distinct from p_head_sha
    or coalesce(observation.payload->'allChecks'->>'outcome','') not in ('passed','blocked')
    or jsonb_typeof(observation.payload->'allChecks'->'pending') is distinct from 'array'
    or jsonb_array_length(observation.payload->'allChecks'->'pending') <> 0
    or jsonb_typeof(observation.payload->'allChecks'->'failed') is distinct from 'array'
    or (with_checks and (observation.payload->'allChecks'->>'outcome' is distinct from 'blocked'
      or jsonb_array_length(observation.payload->'allChecks'->'failed') = 0)) then
    return jsonb_build_object('outcome','stale');
  end if;
  if with_threads and (jsonb_typeof(observation.payload->'reviewEvidence'->'unresolvedThreads') is distinct from 'array'
    or exists (select 1 from jsonb_array_elements(p_review_threads) requested
      where not exists (select 1 from jsonb_array_elements(observation.payload->'reviewEvidence'->'unresolvedThreads') observed
        where jsonb_typeof(observed.value) = 'object'
          and observed.value->>'id' = requested.value->>'threadId'
          and observed.value->>'isResolved' = 'false'
          and observed.value->'root'->>'authorType' = 'Bot'
          and coalesce((observed.value->'root'->>'self')::boolean, false) = false
          and observed.value->'root'->>'databaseId' = requested.value->>'rootCommentId'))) then
    return jsonb_build_object('outcome','stale');
  end if;

  if exists (select 1 from public.agent_jobs active where active.session_id=owner.id
    and active.status in ('queued','started','running')) then
    return jsonb_build_object('outcome','busy');
  end if;

  -- Fence: one automatic repair decision per session and head SHA. A head the
  -- previous repair did not change (or one already skipped) goes to the human.
  select * into existing from public.session_review_repairs r
    where r.session_id=p_session_id and r.head_sha=p_head_sha;
  if found then
    perform internal.release_review_hold_without_repair(p_session_id,p_blockers,'automatic_repair_already_attempted');
    return jsonb_build_object('outcome','skipped','repairId',existing.id);
  end if;

  select effective.* into stage from internal.session_execution_stages(owner) effective
    where effective.id=owner.current_stage_id;
  if not found or not exists (select 1 from public.session_artifacts artifact
    where artifact.id=p_artifact_id and artifact.session_id=owner.id and artifact.workspace_id=owner.workspace_id
      and artifact.stage_id=stage.id and artifact.version=owner.current_artifact_version) then
    return jsonb_build_object('outcome','stale');
  end if;
  begin
    reviewed_checkpoint := internal.assert_reviewed_git_checkpoint(owner.id,owner.workspace_id,p_artifact_id);
  exception when sqlstate '55000' then
    return jsonb_build_object('outcome','stale');
  end;
  if reviewed_checkpoint is distinct from checkpoint.run_id then
    return jsonb_build_object('outcome','stale');
  end if;

  select count(*) into prior_repairs from public.session_review_repairs r
    where r.session_id=owner.id and r.stage_id=stage.id and r.job_id is not null;

  -- A specification stage (including a factory workflow root's joined
  -- artifact) runs Markdown-only and cannot change source, and a workflow join
  -- is repaired only through its own review-repair flow. A same-stage rerun
  -- would spend a repair without addressing the evidence, so the human decides.
  if owner.specification_stage_id is not distinct from stage.id then
    insert into public.session_review_repairs(workspace_id,session_id,reason,artifact_id,stage_id,artifact_version,
      source_run_id,checkpoint_run_id,pr_epoch_id,pr_number,head_sha,observation_id,failed_checks,review_threads,
      evidence,outcome,skip_reason,repair_number,finished_at)
    values(owner.workspace_id,owner.id,p_reason,p_artifact_id,stage.id,owner.current_artifact_version,
      sync.pending_review_run_id,checkpoint.run_id,epoch.id,epoch.pr_number,p_head_sha,p_observation_id,
      p_failed_checks,p_review_threads,p_evidence,'skipped','repair_unsupported',prior_repairs+1,clock_timestamp())
    returning * into repair;
    perform internal.release_review_hold_without_repair(p_session_id,p_blockers,'automatic_repair_unsupported');
    return jsonb_build_object('outcome','skipped','repairId',repair.id);
  end if;

  provider := p_agent_model_provider;
  model := p_agent_model_name;
  if owner.execute_pinned_definition then
    agent := internal.factory_definition_stage_agent(
      internal.pinned_session_execution_definition(owner, owner.current_stage_id), owner.current_stage_id);
    provider := agent->>'provider';
    model := agent->>'model';
  end if;
  if nullif(btrim(provider),'') is null or nullif(btrim(model),'') is null then
    raise exception 'Agent provider and model must not be blank' using errcode='23514';
  end if;

  if prior_repairs >= internal.session_review_repair_limit() then
    insert into public.session_review_repairs(workspace_id,session_id,reason,artifact_id,stage_id,artifact_version,
      source_run_id,checkpoint_run_id,pr_epoch_id,pr_number,head_sha,observation_id,failed_checks,review_threads,
      evidence,outcome,skip_reason,repair_number,finished_at)
    values(owner.workspace_id,owner.id,p_reason,p_artifact_id,stage.id,owner.current_artifact_version,
      sync.pending_review_run_id,checkpoint.run_id,epoch.id,epoch.pr_number,p_head_sha,p_observation_id,
      p_failed_checks,p_review_threads,p_evidence,'skipped','repair_limit_reached',prior_repairs+1,clock_timestamp())
    returning * into repair;
    perform internal.release_review_hold_without_repair(p_session_id,p_blockers,'automatic_repair_limit_reached');
    return jsonb_build_object('outcome','skipped','repairId',repair.id);
  end if;

  -- Budget: an exhausted session, or one whose repair attempts are used up,
  -- cannot start another execution. The admission trigger reserves exactly one
  -- repair for the new job, exactly as it does for a reviewer's rejection.
  code := internal.refresh_session_execution_exhaustion(owner.id,owner.workspace_id);
  if code is null then
    insert into public.agent_jobs as queued(workspace_id,session_id,requested_by_member_id,stage_id,stage_slug,
      stage_name,trigger_type,status,dedupe_key,is_repair)
    values(owner.workspace_id,owner.id,null,stage.id,stage.slug,stage.name,'comment_retry','queued',
      'session:'||owner.id::text||':active',true)
    returning queued.id into created_job;
    if created_job is null then
      select execution_exhaustion_code into code from public.sessions where id=owner.id;
    end if;
  end if;
  if created_job is null then
    insert into public.session_review_repairs(workspace_id,session_id,reason,artifact_id,stage_id,artifact_version,
      source_run_id,checkpoint_run_id,pr_epoch_id,pr_number,head_sha,observation_id,failed_checks,review_threads,
      evidence,outcome,skip_reason,execution_exhaustion_code,repair_number,finished_at)
    values(owner.workspace_id,owner.id,p_reason,p_artifact_id,stage.id,owner.current_artifact_version,
      sync.pending_review_run_id,checkpoint.run_id,epoch.id,epoch.pr_number,p_head_sha,p_observation_id,
      p_failed_checks,p_review_threads,p_evidence,'skipped',
      case when code is null then 'execution_unavailable' else 'execution_budget_exhausted' end,
      case when code ~ '^[a-z][a-z0-9_]{0,63}$' then code end,prior_repairs+1,clock_timestamp())
    returning * into repair;
    perform internal.release_review_hold_without_repair(p_session_id,p_blockers,
      case when code is null then 'automatic_repair_unavailable' else 'automatic_repair_budget_exhausted' end);
    return jsonb_build_object('outcome','skipped','repairId',repair.id);
  end if;

  insert into public.agent_runs as queued(workspace_id,session_id,agent_job_id,triggered_by_member_id,stage_id,
    stage_slug,stage_name,run_type,model_provider,model_name,status)
  values(owner.workspace_id,owner.id,created_job,null,stage.id,stage.slug,stage.name,p_run_type,
    btrim(provider),btrim(model),'queued')
  returning queued.id into created_run;
  -- Like a rejection, the rerun continues from the held artifact's checkpoint.
  perform internal.prepare_session_job_git_input(created_job,reviewed_checkpoint);

  select * into owner from public.sessions where id=owner.id;
  if owner.execution_policy_revision_id is not null then
    select * into policy from public.execution_policy_revisions where id=owner.execution_policy_revision_id;
  end if;
  insert into public.session_review_repairs(workspace_id,session_id,reason,artifact_id,stage_id,artifact_version,
    source_run_id,checkpoint_run_id,pr_epoch_id,pr_number,head_sha,observation_id,failed_checks,review_threads,
    evidence,rendered_feedback_text,outcome,repair_number,repair_attempts_used,repair_attempts_limit,job_id,run_id)
  values(owner.workspace_id,owner.id,p_reason,p_artifact_id,stage.id,owner.current_artifact_version,
    sync.pending_review_run_id,checkpoint.run_id,epoch.id,epoch.pr_number,p_head_sha,p_observation_id,
    p_failed_checks,p_review_threads,p_evidence,p_rendered_feedback,'started',prior_repairs+1,
    case when policy.id is not null then owner.execution_repair_attempts end,
    case when policy.id is not null then (policy.requirements->>'maxRepairAttempts')::integer end,
    created_job,created_run)
  returning * into repair;

  -- Every thread the run receives gets a row now, so a thread the agent
  -- never reports on is still shown as left for the human.
  insert into public.session_review_thread_dispositions(workspace_id,session_id,repair_id,thread_key,thread_id,
    root_comment_id,last_comment_id,path,line)
  select owner.workspace_id,owner.id,repair.id,requested.value->>'key',requested.value->>'threadId',
    (requested.value->>'rootCommentId')::bigint,(requested.value->>'lastCommentId')::bigint,
    nullif(requested.value->>'path',''),(requested.value->>'line')::integer
  from jsonb_array_elements(p_review_threads) requested;

  -- Close the hold and clear the pending-review gate in one row update. The
  -- session stays in progress: no review notice, no rejection count.
  update public.session_pr_sync set review_hold_blockers=p_blockers,
    review_hold_observed_at=clock_timestamp(),review_hold_released_at=clock_timestamp(),
    review_hold_outcome='repair_started',pending_review_artifact_id=null,pending_review_run_id=null,
    pending_review_since=null,updated_at=clock_timestamp()
  where session_id=p_session_id;
  return jsonb_build_object('outcome','started','repairId',repair.id,'jobId',created_job,'runId',created_run);
end;
$$;
revoke all on function public.start_session_review_repair(uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.start_session_review_repair(uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text,jsonb)
  to service_role;

-- Record the repair run's validated per-thread report, once per thread and
-- attempt, from the attempt that currently owns the repair's job. A retried
-- attempt of that job has a new run and reports for itself; an attempt that
-- lost the job is no longer active and is refused. A report from an earlier
-- attempt describes work that was discarded, so the owning attempt's report
-- replaces it, even when that report is empty. Called by the worker before the repaired version is published,
-- so the next hold already sees the threads as addressed. Unknown keys are
-- ignored; threads without a report stay unaddressed. Returns how many
-- dispositions were recorded.
create function public.record_session_review_repair_dispositions(
  p_repair_id uuid,p_run_id uuid,p_dispositions jsonb
) returns integer language plpgsql security definer set search_path='' as $$
declare target public.session_review_repairs; attempt public.agent_runs; item jsonb;
  recorded integer := 0; changed integer;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_repair_id is null or p_run_id is null or jsonb_typeof(p_dispositions) is distinct from 'array'
    or jsonb_array_length(p_dispositions) > 20 or pg_column_size(p_dispositions) > 32768 then
    raise exception 'Invalid review thread dispositions.' using errcode='22023';
  end if;
  for item in select value from jsonb_array_elements(p_dispositions) loop
    if jsonb_typeof(item) is distinct from 'object'
      or exists (select 1 from jsonb_object_keys(item) k where k not in ('key','disposition','reason'))
      or coalesce(item->>'key','') !~ '^t[1-9][0-9]?$'
      or coalesce(item->>'disposition','') not in ('fixed','declined')
      or (item->>'disposition' = 'declined' and (jsonb_typeof(item->'reason') is distinct from 'string'
        or char_length(item->>'reason') not between 1 and 500))
      or (item->>'disposition' = 'fixed' and item ? 'reason') then
      raise exception 'Invalid review thread dispositions.' using errcode='22023';
    end if;
  end loop;

  select * into target from public.session_review_repairs where id=p_repair_id;
  if not found then return 0; end if;
  -- Canonical order: session -> jobs -> runs, then the repair's rows.
  perform 1 from public.sessions where id=target.session_id for no key update;
  perform 1 from public.agent_jobs where agent_jobs.session_id=target.session_id order by id for update;
  perform 1 from public.agent_runs where agent_runs.session_id=target.session_id order by id for update;
  select * into target from public.session_review_repairs where id=p_repair_id for update;
  if target.outcome <> 'started' or target.job_id is null then return 0; end if;
  select * into attempt from public.agent_runs r where r.id=p_run_id and r.agent_job_id=target.job_id
    and r.session_id=target.session_id and r.status in ('queued','started','running');
  if not found then return 0; end if;
  update public.session_review_thread_dispositions d set disposition=null,reason=null,recorded_at=null,
    write_back_status=null,updated_at=clock_timestamp()
  where d.repair_id=p_repair_id and d.write_back_status='pending' and d.write_back_attempts=0
    and d.write_back_claim_token is null and d.recorded_at < attempt.started_at;
  for item in select value from jsonb_array_elements(p_dispositions) loop
    update public.session_review_thread_dispositions d set disposition=item->>'disposition',
      reason=case when item->>'disposition'='declined' then item->>'reason' end,
      recorded_at=clock_timestamp(),write_back_status='pending',updated_at=clock_timestamp()
    where d.repair_id=p_repair_id and d.thread_key=item->>'key' and d.disposition is null;
    get diagnostics changed = row_count;
    recorded := recorded + changed;
  end loop;
  return recorded;
end;
$$;
revoke all on function public.record_session_review_repair_dispositions(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.record_session_review_repair_dispositions(uuid,uuid,jsonb) to service_role;

-- Write-back attempts per thread before it is recorded as failed.
create function internal.review_thread_write_back_attempt_limit()
returns integer language sql immutable set search_path='' as $$ select 5 $$;
revoke all on function internal.review_thread_write_back_attempt_limit() from public,anon,authenticated,service_role;
grant execute on function internal.review_thread_write_back_attempt_limit() to service_role;

-- Lease pending write-backs whose repair published and whose pull request head
-- is exactly the repaired commit. A write-back whose repair never published,
-- or whose commit is no longer the session's head, is skipped for good: Wallie
-- never replies for a head that is not current. One still waiting for the PR
-- to synchronize to the repaired commit moves to the back of the queue
-- without spending an attempt; it neither counts against the batch limit nor
-- holds the front of the queue, so waiting rows never starve ready ones.
create function public.claim_session_review_thread_write_backs(p_limit integer default 10)
returns jsonb language plpgsql security definer set search_path='' as $$
declare candidate record; target public.session_review_thread_dispositions; repair public.session_review_repairs;
  owner public.sessions; sync public.session_pr_sync; epoch public.session_pr_epochs;
  produced public.session_git_checkpoints; head_run uuid; repository public.github_repositories;
  installation public.github_installations; token uuid; claims jsonb := '[]'::jsonb;
  batch integer := least(greatest(coalesce(p_limit,10),1),50);
begin
  perform internal.assert_checkpoint_publication_service();
  for candidate in
    select d.id, d.session_id from public.session_review_thread_dispositions d
    join public.session_review_repairs r on r.id=d.repair_id
    where d.write_back_status='pending' and r.outcome <> 'started'
      and (d.write_back_claimed_until is null or d.write_back_claimed_until <= clock_timestamp())
      and (d.write_back_next_at is null or d.write_back_next_at <= clock_timestamp())
    order by d.updated_at, d.id limit batch*4
  loop
    exit when jsonb_array_length(claims) >= batch;
    perform 1 from public.sessions where id=candidate.session_id for no key update skip locked;
    if not found then continue; end if;
    select * into target from public.session_review_thread_dispositions where id=candidate.id for update skip locked;
    if not found or target.write_back_status is distinct from 'pending'
      or (target.write_back_claimed_until is not null and target.write_back_claimed_until > clock_timestamp()) then
      continue;
    end if;
    -- Every claim spends an attempt, including one whose lease expired
    -- without being settled (a worker that died or timed out mid-write), so
    -- an abandoned write-back is never leased again past the limit.
    if target.write_back_attempts >= internal.review_thread_write_back_attempt_limit() then
      update public.session_review_thread_dispositions set write_back_status='failed',
        write_back_error='write_back_attempts_exhausted',write_back_claim_token=null,write_back_claimed_until=null,
        updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    select * into repair from public.session_review_repairs where id=target.repair_id;
    select * into owner from public.sessions where id=target.session_id;
    if repair.outcome <> 'completed' then
      update public.session_review_thread_dispositions set write_back_status='skipped',
        write_back_error='repair_not_published',updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    select * into produced from public.session_git_checkpoints c where c.job_id=repair.job_id;
    select heads.checkpoint_run_id into head_run from public.session_git_heads heads where heads.session_id=owner.id;
    if produced.run_id is null or owner.archived_at is not null or head_run is distinct from produced.run_id then
      update public.session_review_thread_dispositions set write_back_status='skipped',
        write_back_error='head_superseded',updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    -- A report recorded before the publishing attempt started came from an
    -- earlier attempt of the job whose work was discarded. It says nothing
    -- about the published commit, so the thread is unaddressed again and is
    -- never replied to or resolved.
    if target.recorded_at < (select r.started_at from public.agent_runs r where r.id=produced.run_id) then
      update public.session_review_thread_dispositions set disposition=null,reason=null,recorded_at=null,
        write_back_status=null,write_back_claim_token=null,write_back_claimed_until=null,write_back_next_at=null,
        updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    select * into sync from public.session_pr_sync where session_id=owner.id;
    select * into epoch from public.session_pr_epochs where id=sync.current_epoch_id and session_id=owner.id;
    if epoch.id is null or epoch.pr_state in ('closed','merged') or epoch.pr_number is distinct from repair.pr_number then
      update public.session_review_thread_dispositions set write_back_status='skipped',
        write_back_error='pull_request_unavailable',updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    -- Not yet synchronized to the repaired commit: wait, out of the way.
    if sync.status is distinct from 'synced' or epoch.pr_head_sha is distinct from produced.output_sha then
      update public.session_review_thread_dispositions set updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    select * into repository from public.github_repositories where id=epoch.repository_id;
    select * into installation from public.github_installations where id=repository.github_installation_id;
    if repository.id is null or installation.id is null or repository.repo_id is distinct from epoch.github_repository_id then
      update public.session_review_thread_dispositions set write_back_status='failed',
        write_back_error='github_repository_unavailable',updated_at=clock_timestamp() where id=target.id;
      continue;
    end if;
    token := gen_random_uuid();
    update public.session_review_thread_dispositions set write_back_claim_token=token,
      write_back_claimed_until=clock_timestamp()+interval '3 minutes',
      write_back_attempts=write_back_attempts+1,addressed_sha=produced.output_sha,updated_at=clock_timestamp()
    where id=target.id;
    claims := claims || jsonb_build_array(jsonb_build_object(
      'id',target.id,'claimToken',token,'sessionId',owner.id,'workspaceId',owner.workspace_id,
      'threadId',target.thread_id,'rootCommentId',target.root_comment_id,
      'disposition',target.disposition,'reason',target.reason,'commitSha',produced.output_sha,
      'prNumber',epoch.pr_number,'repositoryFullName',epoch.repository_full_name,
      'githubRepositoryId',epoch.github_repository_id,'installationId',installation.installation_id,
      'installationSuspended',installation.suspended,'repositoryArchived',coalesce(repository.is_archived,false),
      'replyCommentId',target.reply_comment_id,'lastCommentId',target.last_comment_id,
      'attempt',target.write_back_attempts+1));
  end loop;
  return claims;
end;
$$;
revoke all on function public.claim_session_review_thread_write_backs(integer) from public,anon,authenticated,service_role;
grant execute on function public.claim_session_review_thread_write_backs(integer) to service_role;

-- Settle one leased write-back. `done`: replied (and resolved for `fixed`,
-- unless a comment newer than the watermark appeared, recorded with
-- `thread_has_newer_comments` and left open).
-- `retry`: a GitHub error; retried with backoff until the attempt limit, then
-- `failed`. `released`: the drain did not start it in time to finish inside
-- its lease; pending again at once, its attempt not spent. `failed`/`skipped`: final, with a fixed reason code. A reply or
-- resolution observed by an attempt that then fails is still recorded, so a
-- retry never replies twice.
create function public.finish_session_review_thread_write_back(
  p_id uuid,p_claim_token uuid,p_outcome text,p_reply_comment_id bigint default null,
  p_resolved boolean default false,p_error_code text default null
) returns boolean language plpgsql security definer set search_path='' as $$
declare target public.session_review_thread_dispositions; next_status text;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_id is null or p_claim_token is null or p_outcome is null
    or p_outcome not in ('done','retry','failed','skipped','released')
    or (p_reply_comment_id is not null and p_reply_comment_id <= 0)
    or (p_error_code is not null and p_error_code !~ '^[a-z][a-z0-9_]{0,63}$')
    or (p_outcome in ('retry','failed','skipped') and p_error_code is null)
    or (p_outcome = 'released' and (p_error_code is not null or p_reply_comment_id is not null
      or coalesce(p_resolved,false))) then
    raise exception 'Invalid review thread write-back.' using errcode='22023';
  end if;
  select * into target from public.session_review_thread_dispositions where id=p_id for update;
  if not found or target.write_back_claim_token is distinct from p_claim_token
    or target.write_back_status is distinct from 'pending' then
    return false;
  end if;
  if coalesce(p_resolved,false) and target.disposition is distinct from 'fixed' then
    raise exception 'Invalid review thread write-back.' using errcode='22023';
  end if;
  if p_outcome = 'released' then
    update public.session_review_thread_dispositions set write_back_claim_token=null,write_back_claimed_until=null,
      write_back_attempts=greatest(write_back_attempts-1,0),updated_at=clock_timestamp()
    where id=p_id;
    return true;
  end if;
  next_status := case p_outcome
    when 'retry' then case when target.write_back_attempts >= internal.review_thread_write_back_attempt_limit()
      then 'failed' else 'pending' end
    else p_outcome end;
  update public.session_review_thread_dispositions set
    write_back_status=next_status,
    write_back_error=p_error_code,
    write_back_claim_token=null,write_back_claimed_until=null,
    write_back_next_at=case when next_status='pending'
      then clock_timestamp()+make_interval(mins=>least(power(2,target.write_back_attempts)::integer,30)) end,
    reply_comment_id=coalesce(target.reply_comment_id,p_reply_comment_id),
    replied_at=case when target.replied_at is null and p_reply_comment_id is not null then clock_timestamp()
      else target.replied_at end,
    resolved_at=case when target.resolved_at is null and coalesce(p_resolved,false) then clock_timestamp()
      else target.resolved_at end,
    updated_at=clock_timestamp()
  where id=p_id;
  return true;
end;
$$;
revoke all on function public.finish_session_review_thread_write_back(uuid,uuid,text,bigint,boolean,text)
  from public,anon,authenticated,service_role;
grant execute on function public.finish_session_review_thread_write_back(uuid,uuid,text,bigint,boolean,text)
  to service_role;

-- Settings: the existing six- and seven-argument saves keep working and keep
-- an enabled comment-repair flag only while the hold stays on. The
-- eight-argument save sets every flag together; a repair flag without the
-- hold is invalid.
create function public.save_pipeline_review_ready_settings(
  p_workspace_id uuid,p_pipeline_id uuid,p_actor_user_id uuid,p_expected_revision bigint,
  p_hold_until_review_ready boolean,p_settle_timeout_seconds integer,p_auto_repair_ci boolean,
  p_auto_repair_review_comments boolean
) returns bigint language plpgsql security definer set search_path='' as $$
declare existing public.pipeline_review_ready_settings; saved_revision bigint;
begin
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  perform 1 from public.pipelines p where p.id=p_pipeline_id and p.workspace_id=p_workspace_id for update;
  if not found then raise exception 'Review-ready hold pipeline is unavailable.' using errcode='42501'; end if;
  perform 1 from public.workspace_members m where m.workspace_id=p_workspace_id and m.user_id=p_actor_user_id
    and m.kind='human' and m.is_active and m.role in ('owner','admin') for share;
  if not found then raise exception 'Active workspace manager required.' using errcode='42501'; end if;
  if p_hold_until_review_ready is null or p_settle_timeout_seconds is null or p_auto_repair_ci is null
    or p_auto_repair_review_comments is null
    or p_settle_timeout_seconds not between 300 and 14400
    or (p_auto_repair_ci and not p_hold_until_review_ready)
    or (p_auto_repair_review_comments and not p_hold_until_review_ready) then
    raise exception 'Invalid review-ready hold setting.' using errcode='22023';
  end if;
  select * into existing from public.pipeline_review_ready_settings where pipeline_id=p_pipeline_id;
  if p_expected_revision is null or p_expected_revision <> coalesce(existing.revision,0) then
    -- Semantic optimistic-concurrency conflict, not a retryable serialization failure.
    raise exception 'Review-ready hold setting changed. Reload before saving.' using errcode='PT409';
  end if;
  insert into public.pipeline_review_ready_settings as setting(pipeline_id,workspace_id,
    hold_until_review_ready,settle_timeout_seconds,auto_repair_ci,auto_repair_review_comments,revision,
    updated_by,updated_at)
  values(p_pipeline_id,p_workspace_id,p_hold_until_review_ready,p_settle_timeout_seconds,p_auto_repair_ci,
    p_auto_repair_review_comments,1,p_actor_user_id,clock_timestamp())
  on conflict(pipeline_id) do update set hold_until_review_ready=excluded.hold_until_review_ready,
    settle_timeout_seconds=excluded.settle_timeout_seconds,
    auto_repair_ci=excluded.auto_repair_ci,
    auto_repair_review_comments=excluded.auto_repair_review_comments,
    revision=setting.revision+1,
    updated_by=excluded.updated_by,updated_at=excluded.updated_at
  returning setting.revision into saved_revision;
  return saved_revision;
end;
$$;
revoke all on function public.save_pipeline_review_ready_settings(uuid,uuid,uuid,bigint,boolean,integer,boolean,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.save_pipeline_review_ready_settings(uuid,uuid,uuid,bigint,boolean,integer,boolean,boolean)
  to service_role;

create or replace function public.save_pipeline_review_ready_settings(
  p_workspace_id uuid,p_pipeline_id uuid,p_actor_user_id uuid,p_expected_revision bigint,
  p_hold_until_review_ready boolean,p_settle_timeout_seconds integer,p_auto_repair_ci boolean
) returns bigint language plpgsql security definer set search_path='' as $$
declare kept boolean;
begin
  select setting.auto_repair_review_comments into kept from public.pipeline_review_ready_settings setting
    where setting.pipeline_id=p_pipeline_id and setting.workspace_id=p_workspace_id;
  return public.save_pipeline_review_ready_settings(p_workspace_id,p_pipeline_id,p_actor_user_id,
    p_expected_revision,p_hold_until_review_ready,p_settle_timeout_seconds,p_auto_repair_ci,
    coalesce(kept,false) and coalesce(p_hold_until_review_ready,false));
end;
$$;
revoke all on function public.save_pipeline_review_ready_settings(uuid,uuid,uuid,bigint,boolean,integer,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.save_pipeline_review_ready_settings(uuid,uuid,uuid,bigint,boolean,integer,boolean)
  to service_role;
