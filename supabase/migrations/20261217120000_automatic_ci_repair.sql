-- Automatic CI repair while a session is held before human review.
--
-- Extends the review-ready hold (20261216120000). A pipeline that holds review
-- can also opt in to `auto_repair_ci`: when every check on the held artifact's
-- exact PR head has finished and at least one failed, the worker collects
-- bounded failure evidence on the trusted side and starts one same-stage
-- repair run instead of waiting for the settle deadline. The repair is a
-- system-initiated rerun: it reserves one repair from the session's execution
-- budget, never increments the human rejection count, and never writes a human
-- feedback batch. With the flag off nothing here changes behavior.
--
-- `session_review_repairs` is both the per-head fence (at most one automatic
-- repair per session and PR head SHA, including skipped attempts) and the
-- immutable audit record of the evidence the agent received. The `reason`
-- discriminator leaves room for further automatic repair reasons.

alter table public.pipeline_review_ready_settings
  add column auto_repair_ci boolean not null default false,
  add constraint pipeline_review_ready_settings_auto_repair_requires_hold
    check (not auto_repair_ci or hold_until_review_ready);

-- Two new hold outcomes: the hold closed because an automatic repair started,
-- or it released to the human because an automatic repair was not possible.
alter table public.session_pr_sync
  drop constraint session_pr_sync_review_hold_shape,
  add constraint session_pr_sync_review_hold_shape check (
    (review_hold_started_at is null) = (review_hold_artifact_id is null)
    and (review_hold_started_at is null) = (review_hold_deadline_at is null)
    and (review_hold_released_at is null) = (review_hold_outcome is null)
    and (review_hold_released_at is null or review_hold_started_at is not null)
    and (review_hold_outcome is null
      or review_hold_outcome in ('review_ready','not_waiting','timed_out','fail_open','canceled',
        'repair_started','repair_skipped'))
    and jsonb_typeof(review_hold_blockers) = 'array'
    and pg_column_size(review_hold_blockers) <= 16384
    and (review_hold_started_at is null or review_hold_released_at is not null
      or review_hold_artifact_id is not distinct from pending_review_artifact_id)
  );

create table public.session_review_repairs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  session_id uuid not null references public.sessions(id) on delete cascade,
  reason text not null default 'ci_failure' check (reason in ('ci_failure')),
  -- Automatic repairs are attributed to Wallie, never to a workspace member.
  actor_kind text not null default 'system' check (actor_kind = 'system'),
  artifact_id uuid not null references public.session_artifacts(id) on delete cascade,
  stage_id uuid not null,
  artifact_version integer not null check (artifact_version > 0),
  -- The run that produced the held artifact and its accepted checkpoint.
  source_run_id uuid not null,
  checkpoint_run_id uuid not null,
  pr_epoch_id uuid not null,
  pr_number integer not null check (pr_number > 0),
  head_sha text not null check (head_sha ~ '^[a-f0-9]{40}$'),
  observation_id uuid not null,
  failed_checks jsonb not null check (jsonb_typeof(failed_checks) = 'array'
    and jsonb_array_length(failed_checks) between 1 and 100 and pg_column_size(failed_checks) <= 32768),
  evidence jsonb not null check (jsonb_typeof(evidence) = 'object' and pg_column_size(evidence) <= 98304),
  -- What the repair run receives as untrusted attempt feedback.
  rendered_feedback_text text check (rendered_feedback_text is null
    or char_length(rendered_feedback_text) between 1 and 40000),
  outcome text not null check (outcome in
    ('started','skipped','completed','run_failed','run_canceled','superseded')),
  skip_reason text check (skip_reason is null or skip_reason in
    ('execution_budget_exhausted','repair_limit_reached','execution_unavailable','repair_unsupported')),
  execution_exhaustion_code text check (execution_exhaustion_code is null
    or execution_exhaustion_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  -- The nth automatic repair of this session's stage, and the session's repair
  -- budget right after this repair reserved its attempt (limit null = no policy).
  repair_number integer not null check (repair_number > 0),
  repair_attempts_used integer check (repair_attempts_used is null or repair_attempts_used >= 0),
  repair_attempts_limit integer check (repair_attempts_limit is null or repair_attempts_limit >= 0),
  job_id uuid unique references public.agent_jobs(id) on delete cascade,
  run_id uuid references public.agent_runs(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  unique (session_id, head_sha),
  constraint session_review_repairs_shape check (
    (outcome = 'skipped') = (skip_reason is not null)
    and (outcome = 'skipped') = (job_id is null)
    and (job_id is null) = (run_id is null)
    and (job_id is null) = (rendered_feedback_text is null)
    and (outcome = 'started') = (finished_at is null)
    and (execution_exhaustion_code is null or skip_reason = 'execution_budget_exhausted')
  )
);
create index session_review_repairs_session_idx
  on public.session_review_repairs(session_id, created_at desc);
create index session_review_repairs_workspace_idx on public.session_review_repairs(workspace_id);
create index session_review_repairs_artifact_idx on public.session_review_repairs(artifact_id);
create index session_review_repairs_run_idx on public.session_review_repairs(run_id) where run_id is not null;
create index session_review_repairs_started_idx
  on public.session_review_repairs(created_at, id) where outcome = 'started';
alter table public.session_review_repairs enable row level security;
revoke all on public.session_review_repairs from public,anon,authenticated,service_role;
grant select on public.session_review_repairs to service_role;
-- Members read the audit record, never the untrusted evidence or the rendered
-- prompt text: those reach only the trusted worker and the repair run.
grant select (id,workspace_id,session_id,reason,actor_kind,artifact_id,stage_id,artifact_version,
  source_run_id,checkpoint_run_id,pr_epoch_id,pr_number,head_sha,observation_id,failed_checks,
  outcome,skip_reason,execution_exhaustion_code,repair_number,repair_attempts_used,
  repair_attempts_limit,job_id,run_id,created_at,finished_at)
  on public.session_review_repairs to authenticated;
-- Session-scoped like every other session record: workspace membership alone
-- does not cross the factory boundary.
create policy session_review_repairs_read on public.session_review_repairs
  for select to authenticated using (internal.can_access_session(session_id));
comment on table public.session_review_repairs is
  'One automatic repair decision per session and PR head SHA: the fence, the audit record, and the immutable untrusted evidence the repair run received.';

-- The evidence and identities are immutable. Only a started repair can settle
-- once into a terminal outcome.
create function internal.guard_session_review_repair()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.sessions where id = old.session_id)
      or not exists (select 1 from public.workspaces where id = old.workspace_id)
      or not exists (select 1 from public.session_artifacts where id = old.artifact_id)
      or (old.job_id is not null and not exists (select 1 from public.agent_jobs where id = old.job_id))
      or (old.run_id is not null and not exists (select 1 from public.agent_runs where id = old.run_id)) then
      return old;
    end if;
    raise exception 'Automatic repair records are immutable.' using errcode = '23514';
  end if;
  if old.outcome <> 'started' or new.outcome not in ('completed','run_failed','run_canceled','superseded')
    or new.finished_at is null
    or (to_jsonb(new) - 'outcome' - 'finished_at') is distinct from (to_jsonb(old) - 'outcome' - 'finished_at') then
    raise exception 'Automatic repair records are immutable.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function internal.guard_session_review_repair() from public,anon,authenticated,service_role;
create trigger guard_session_review_repair before update or delete on public.session_review_repairs
  for each row execute function internal.guard_session_review_repair();

-- At most this many automatic repairs per session stage, independent of the
-- execution budget, so a session without an execution policy still converges
-- on human review.
create function internal.session_review_repair_limit()
returns integer language sql immutable set search_path='' as $$ select 3 $$;
revoke all on function internal.session_review_repair_limit() from public,anon,authenticated,service_role;
grant execute on function internal.session_review_repair_limit() to service_role;

-- The same blocker shape `settle_session_review_hold` accepts.
create function internal.assert_review_hold_blockers(p_blockers jsonb)
returns void language plpgsql immutable set search_path='' as $$
declare item jsonb;
begin
  if jsonb_typeof(p_blockers) is distinct from 'array' then
    raise exception 'Invalid review-ready hold blockers.' using errcode='22023';
  end if;
  if jsonb_array_length(p_blockers) > 64 or pg_column_size(p_blockers) > 16384 then
    raise exception 'Invalid review-ready hold blockers.' using errcode='22023';
  end if;
  for item in select value from jsonb_array_elements(p_blockers) loop
    if jsonb_typeof(item) is distinct from 'object' then
      raise exception 'Invalid review-ready hold blockers.' using errcode='22023';
    end if;
    if exists (select 1 from jsonb_object_keys(item) k where k not in ('code','requirement','class'))
      or jsonb_typeof(item->'code') is distinct from 'string'
      or coalesce(item->>'code','') !~ '^[a-z][a-z0-9_]{0,63}$'
      or jsonb_typeof(item->'class') is distinct from 'string'
      or coalesce(item->>'class','') not in ('wait','repairable','human_only')
      or (item ? 'requirement' and (jsonb_typeof(item->'requirement') is distinct from 'string'
        or char_length(item->>'requirement') not between 1 and 200)) then
      raise exception 'Invalid review-ready hold blockers.' using errcode='22023';
    end if;
  end loop;
end;
$$;
revoke all on function internal.assert_review_hold_blockers(jsonb) from public,anon,authenticated,service_role;
grant execute on function internal.assert_review_hold_blockers(jsonb) to service_role;

-- Release an active hold to the human with the recorded blockers plus the
-- reason the automatic repair could not run. Caller holds session -> sync.
create function internal.release_review_hold_without_repair(p_session_id uuid,p_blockers jsonb,p_reason_code text)
returns void language plpgsql security definer set search_path='' as $$
declare recorded jsonb;
begin
  select coalesce(jsonb_agg(item order by ordinality), '[]'::jsonb) into recorded
  from jsonb_array_elements(p_blockers) with ordinality as blocker(item, ordinality)
  where ordinality <= 63 and item->>'code' is distinct from p_reason_code;
  recorded := recorded || jsonb_build_array(jsonb_build_object('code',p_reason_code,'class','human_only'));
  update public.session_pr_sync set review_hold_blockers=recorded,
    review_hold_observed_at=clock_timestamp(),review_hold_released_at=clock_timestamp(),
    review_hold_outcome='repair_skipped',updated_at=clock_timestamp()
  where session_id=p_session_id;
  perform internal.promote_session_pending_review_now(p_session_id);
end;
$$;
revoke all on function internal.release_review_hold_without_repair(uuid,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function internal.release_review_hold_without_repair(uuid,jsonb,text) to service_role;

-- Start one automatic CI repair for an active hold, atomically, under the
-- session -> job -> run -> sync lock order that publication and rejection use.
-- Outcomes (returned as {"outcome", "repairId", "jobId", "runId"}):
--   started   the hold closed as `repair_started`; a same-stage job/run is queued
--   skipped   the hold released to the human as `repair_skipped` with the reason
--   not_held  no active hold for exactly this artifact (released, canceled, superseded)
--   disabled  the pipeline no longer holds or no longer repairs CI; hold unchanged
--   stale     the observation is not the current, settled-with-failures head; hold unchanged
--   busy      the session already has active work; hold unchanged
create function public.start_session_review_repair(
  p_session_id uuid,p_artifact_id uuid,p_reason text,p_head_sha text,p_observation_id uuid,
  p_blockers jsonb,p_failed_checks jsonb,p_evidence jsonb,p_rendered_feedback text,
  p_agent_model_provider text,p_agent_model_name text,p_run_type text default 'code'
) returns jsonb language plpgsql security definer set search_path='' as $$
declare owner public.sessions; sync public.session_pr_sync; queue public.session_pr_refresh_queue;
  observation public.session_pr_verification_observations; epoch public.session_pr_epochs;
  checkpoint public.session_git_checkpoints; stage public.pipeline_stages; policy public.execution_policy_revisions;
  existing public.session_review_repairs; repair public.session_review_repairs;
  auto_repair boolean; agent jsonb; provider text; model text; reviewed_checkpoint uuid;
  created_job uuid; created_run uuid; prior_repairs integer; code text; item jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_session_id is null or p_artifact_id is null or p_observation_id is null
    or p_reason is distinct from 'ci_failure'
    or p_head_sha is null or p_head_sha !~ '^[a-f0-9]{40}$' then
    raise exception 'Invalid automatic repair request.' using errcode='22023';
  end if;
  perform internal.assert_review_hold_blockers(p_blockers);
  if jsonb_typeof(p_failed_checks) is distinct from 'array'
    or jsonb_array_length(p_failed_checks) not between 1 and 100 or pg_column_size(p_failed_checks) > 32768 then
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
  if jsonb_typeof(p_evidence) is distinct from 'object' or pg_column_size(p_evidence) > 98304
    or p_evidence->>'version' is distinct from '1' or p_evidence->>'reason' is distinct from p_reason
    or p_evidence->>'headSha' is distinct from p_head_sha then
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

  -- The setting is read under a share lock so a concurrent opt-out either
  -- commits first (disabled) or waits for this decision.
  select setting.auto_repair_ci into auto_repair from public.pipeline_review_ready_settings setting
    where setting.pipeline_id=owner.pipeline_id and setting.workspace_id=owner.workspace_id for share;
  -- Paused continuity releases every gate through the sweep; never start
  -- new work behind it.
  if not coalesce(auto_repair,false) or internal.session_review_hold_settle_seconds(p_session_id) is null
    or not exists (select 1 from internal.git_continuity_release_control control
      where control.singleton and control.enabled) then
    return jsonb_build_object('outcome','disabled');
  end if;

  -- The decision must rest on the refresh queue's latest completed GitHub
  -- observation of exactly the held head, with every check finished and at
  -- least one failed. A superseded or mismatched head never repairs.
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
    or observation.payload->'allChecks'->>'outcome' is distinct from 'blocked'
    or jsonb_typeof(observation.payload->'allChecks'->'pending') is distinct from 'array'
    or jsonb_array_length(observation.payload->'allChecks'->'pending') <> 0
    or jsonb_typeof(observation.payload->'allChecks'->'failed') is distinct from 'array'
    or jsonb_array_length(observation.payload->'allChecks'->'failed') = 0 then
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
  -- would spend a repair without addressing CI, so the human decides.
  if owner.specification_stage_id is not distinct from stage.id then
    insert into public.session_review_repairs(workspace_id,session_id,reason,artifact_id,stage_id,artifact_version,
      source_run_id,checkpoint_run_id,pr_epoch_id,pr_number,head_sha,observation_id,failed_checks,evidence,
      outcome,skip_reason,repair_number,finished_at)
    values(owner.workspace_id,owner.id,p_reason,p_artifact_id,stage.id,owner.current_artifact_version,
      sync.pending_review_run_id,checkpoint.run_id,epoch.id,epoch.pr_number,p_head_sha,p_observation_id,
      p_failed_checks,p_evidence,'skipped','repair_unsupported',prior_repairs+1,clock_timestamp())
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
      source_run_id,checkpoint_run_id,pr_epoch_id,pr_number,head_sha,observation_id,failed_checks,evidence,
      outcome,skip_reason,repair_number,finished_at)
    values(owner.workspace_id,owner.id,p_reason,p_artifact_id,stage.id,owner.current_artifact_version,
      sync.pending_review_run_id,checkpoint.run_id,epoch.id,epoch.pr_number,p_head_sha,p_observation_id,
      p_failed_checks,p_evidence,'skipped','repair_limit_reached',prior_repairs+1,clock_timestamp())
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
      source_run_id,checkpoint_run_id,pr_epoch_id,pr_number,head_sha,observation_id,failed_checks,evidence,
      outcome,skip_reason,execution_exhaustion_code,repair_number,finished_at)
    values(owner.workspace_id,owner.id,p_reason,p_artifact_id,stage.id,owner.current_artifact_version,
      sync.pending_review_run_id,checkpoint.run_id,epoch.id,epoch.pr_number,p_head_sha,p_observation_id,
      p_failed_checks,p_evidence,'skipped',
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
    source_run_id,checkpoint_run_id,pr_epoch_id,pr_number,head_sha,observation_id,failed_checks,evidence,
    rendered_feedback_text,outcome,repair_number,repair_attempts_used,repair_attempts_limit,job_id,run_id)
  values(owner.workspace_id,owner.id,p_reason,p_artifact_id,stage.id,owner.current_artifact_version,
    sync.pending_review_run_id,checkpoint.run_id,epoch.id,epoch.pr_number,p_head_sha,p_observation_id,
    p_failed_checks,p_evidence,p_rendered_feedback,'started',prior_repairs+1,
    case when policy.id is not null then owner.execution_repair_attempts end,
    case when policy.id is not null then (policy.requirements->>'maxRepairAttempts')::integer end,
    created_job,created_run)
  returning * into repair;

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
revoke all on function public.start_session_review_repair(uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.start_session_review_repair(uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb,text,text,text,text)
  to service_role;

-- A repair run that ends without publishing (error, cancel, budget expiry)
-- returns the untouched held artifact to the human, so no session is stranded
-- in `rejected` or `in_progress` behind an automatic repair. A repair whose
-- run published records `completed`; one overtaken by other work records
-- `superseded`. Sessions with active work are left alone until it ends.
create function public.settle_session_review_repairs(p_limit integer default 20)
returns integer language plpgsql security definer set search_path='' as $$
declare candidate record; repair public.session_review_repairs; owner public.sessions; job public.agent_jobs;
  run public.agent_runs; message public.session_conversation_messages; producer uuid; result text; settled integer := 0;
begin
  perform internal.assert_checkpoint_publication_service();
  for candidate in
    -- Repairs whose session still has active work are not candidates, so a
    -- batch of long-running repairs cannot starve the finished ones.
    select r.id, r.session_id from public.session_review_repairs r
    where r.outcome='started' and not exists (select 1 from public.agent_jobs pending
      where pending.session_id=r.session_id and pending.status in ('queued','started','running'))
    order by r.created_at, r.id limit least(greatest(coalesce(p_limit,20),1),100)
  loop
    perform 1 from public.sessions where id=candidate.session_id for no key update skip locked;
    if not found then continue; end if;
    select * into repair from public.session_review_repairs where id=candidate.id for update;
    if not found or repair.outcome <> 'started' then continue; end if;
    select * into owner from public.sessions where id=repair.session_id;
    if exists (select 1 from public.agent_jobs active where active.session_id=owner.id
      and active.status in ('queued','started','running')) then continue; end if;
    select * into job from public.agent_jobs where id=repair.job_id;
    result := null;
    producer := null;
    if owner.current_artifact_id is distinct from repair.artifact_id then
      select c.job_id into producer from public.session_git_checkpoints c where c.artifact_id=owner.current_artifact_id;
      result := case when producer is not distinct from repair.job_id then 'completed' else 'superseded' end;
    elsif owner.archived_at is not null or owner.phase_status in ('approved','awaiting_review') then
      result := 'superseded';
    elsif owner.phase_status in ('in_progress','rejected') then
      update public.sessions set phase_status='awaiting_review' where id=owner.id;
      perform internal.clear_session_pending_review(owner.id);
      select * into run from public.agent_runs where id=repair.source_run_id;
      if found then
        message := null;
        message.body_md := 'An artifact is ready for review.';
        message.kind := 'review_ready';
        message.author_kind := 'agent';
        message.author_label := coalesce((select agent.name from public.factory_agents agent
          where (agent.workspace_id, agent.factory_id, agent.id) = (owner.workspace_id, owner.factory_id, run.agent_id)), 'Wallie');
        message.originating_member_id := run.triggered_by_member_id;
        message.run_id := run.id;
        message.attempt_count := run.attempt_count;
        message.artifact_id := repair.artifact_id;
        message.body_truncated := false;
        perform internal.append_session_conversation_message(owner, message, 'review_ready:' || repair.artifact_id::text);
      end if;
      result := case when job.status = 'canceled' then 'run_canceled' else 'run_failed' end;
    else
      result := 'superseded';
    end if;
    update public.session_review_repairs set outcome=result,finished_at=clock_timestamp() where id=repair.id;
    settled := settled + 1;
  end loop;
  return settled;
end;
$$;
revoke all on function public.settle_session_review_repairs(integer) from public,anon,authenticated,service_role;
grant execute on function public.settle_session_review_repairs(integer) to service_role;

-- Settings: the existing six-argument save keeps working and keeps an
-- enabled repair flag only while the hold stays on. The seven-argument save
-- sets both together; enabling repair without the hold is invalid.
create function public.save_pipeline_review_ready_settings(
  p_workspace_id uuid,p_pipeline_id uuid,p_actor_user_id uuid,p_expected_revision bigint,
  p_hold_until_review_ready boolean,p_settle_timeout_seconds integer,p_auto_repair_ci boolean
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
    or p_settle_timeout_seconds not between 300 and 14400
    or (p_auto_repair_ci and not p_hold_until_review_ready) then
    raise exception 'Invalid review-ready hold setting.' using errcode='22023';
  end if;
  select * into existing from public.pipeline_review_ready_settings where pipeline_id=p_pipeline_id;
  if p_expected_revision is null or p_expected_revision <> coalesce(existing.revision,0) then
    -- Semantic optimistic-concurrency conflict, not a retryable serialization failure.
    raise exception 'Review-ready hold setting changed. Reload before saving.' using errcode='PT409';
  end if;
  insert into public.pipeline_review_ready_settings as setting(pipeline_id,workspace_id,
    hold_until_review_ready,settle_timeout_seconds,auto_repair_ci,revision,updated_by,updated_at)
  values(p_pipeline_id,p_workspace_id,p_hold_until_review_ready,p_settle_timeout_seconds,p_auto_repair_ci,1,
    p_actor_user_id,clock_timestamp())
  on conflict(pipeline_id) do update set hold_until_review_ready=excluded.hold_until_review_ready,
    settle_timeout_seconds=excluded.settle_timeout_seconds,
    auto_repair_ci=excluded.auto_repair_ci,
    revision=setting.revision+1,
    updated_by=excluded.updated_by,updated_at=excluded.updated_at
  returning setting.revision into saved_revision;
  return saved_revision;
end;
$$;
revoke all on function public.save_pipeline_review_ready_settings(uuid,uuid,uuid,bigint,boolean,integer,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.save_pipeline_review_ready_settings(uuid,uuid,uuid,bigint,boolean,integer,boolean)
  to service_role;

create or replace function public.save_pipeline_review_ready_hold(
  p_workspace_id uuid,p_pipeline_id uuid,p_actor_user_id uuid,p_expected_revision bigint,
  p_hold_until_review_ready boolean,p_settle_timeout_seconds integer
) returns bigint language plpgsql security definer set search_path='' as $$
declare kept boolean;
begin
  select setting.auto_repair_ci into kept from public.pipeline_review_ready_settings setting
    where setting.pipeline_id=p_pipeline_id and setting.workspace_id=p_workspace_id;
  return public.save_pipeline_review_ready_settings(p_workspace_id,p_pipeline_id,p_actor_user_id,
    p_expected_revision,p_hold_until_review_ready,p_settle_timeout_seconds,
    coalesce(kept,false) and coalesce(p_hold_until_review_ready,false));
end;
$$;
revoke all on function public.save_pipeline_review_ready_hold(uuid,uuid,uuid,bigint,boolean,integer) from public,anon,authenticated,service_role;
grant execute on function public.save_pipeline_review_ready_hold(uuid,uuid,uuid,bigint,boolean,integer) to service_role;

-- A manual retry binds the human feedback batch of the current rejection
-- generation. An automatic CI repair reruns the stage inside that generation
-- without a new batch, so once one started on a later artifact version than
-- the batch, the batch was already addressed: a retry of the failed repair must
-- not replay it (the retry reads the repair's evidence instead). Otherwise
-- unchanged from 20261105202645.
create or replace function internal.bind_manual_retry_feedback(p_job_id uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare job public.agent_jobs; owner public.sessions; candidates uuid[];
begin
  -- Called only after the owned start has locked session, job and executions.
  if exists(select 1 from public.artifact_feedback_batch_jobs where job_id=p_job_id) then return; end if;
  select * into strict job from public.agent_jobs where id=p_job_id;
  if job.trigger_type<>'manual_retry' then return; end if;
  select * into strict owner from public.sessions where id=job.session_id and workspace_id=job.workspace_id;
  select array_agg(b.id) into candidates from public.artifact_feedback_batches b
    where b.workspace_id=job.workspace_id and b.session_id=job.session_id and b.stage_id=job.stage_id
      and b.rejection_count=owner.rejection_count and b.artifact_version<=owner.current_artifact_version
      and not exists (select 1 from public.session_review_repairs repair
        where repair.session_id=b.session_id and repair.workspace_id=b.workspace_id
          and repair.stage_id=b.stage_id and repair.job_id is not null
          and repair.artifact_version>b.artifact_version);
  if cardinality(candidates)>1 then
    raise exception 'Feedback generation is ambiguous.' using errcode='23514';
  end if;
  if cardinality(candidates)=1 then
    insert into public.artifact_feedback_batch_jobs(job_id,batch_id,workspace_id,session_id)
      values(job.id,candidates[1],job.workspace_id,job.session_id);
  end if;
end;
$$;
revoke all on function internal.bind_manual_retry_feedback(uuid) from public,anon,authenticated,service_role;
