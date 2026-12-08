-- Review-ready hold: an opt-in, per-pipeline extension of the pending-review
-- gate from 20261214170000. When enabled, a successful canonical PR
-- synchronization no longer promotes a code session straight to
-- `awaiting_review`. The session stays `in_progress` with a recorded hold until
-- the worker's evaluator reports the PR review-ready, until only non-waiting
-- blockers remain, or until a bounded settle timeout expires. Every other path
-- (terminal PR, conflicts, PR sync failures, continuity pause, opt-out, missing
-- policy) keeps failing open to the human exactly as the base gate does.
--
-- The setting is a separate pipeline-scoped table rather than a new delivery
-- policy version: version-1 policies stay valid and unchanged, the delivery
-- gate and every policy parser are untouched, and the absence of a row means
-- "off". The hold applies only while the pipeline also has a current code
-- delivery policy.

create table public.pipeline_review_ready_settings (
  pipeline_id uuid primary key references public.pipelines(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  hold_until_review_ready boolean not null default false,
  settle_timeout_seconds integer not null default 1800
    check (settle_timeout_seconds between 300 and 14400),
  revision bigint not null default 1 check (revision > 0),
  updated_by uuid not null,
  updated_at timestamptz not null default clock_timestamp()
);
create index pipeline_review_ready_settings_workspace_idx
  on public.pipeline_review_ready_settings(workspace_id);
alter table public.pipeline_review_ready_settings enable row level security;
revoke all on public.pipeline_review_ready_settings from public,anon,authenticated,service_role;
grant select on public.pipeline_review_ready_settings to authenticated,service_role;
create policy pipeline_review_ready_settings_read on public.pipeline_review_ready_settings
  for select to authenticated using (workspace_id in (select internal.current_user_workspace_ids()));

-- The hold record lives beside the pending-review gate it extends. An active
-- hold always belongs to the exact pending artifact; a released hold keeps its
-- outcome and final blockers for the reviewer until the next gate replaces it.
alter table public.session_pr_sync
  add column review_hold_artifact_id uuid,
  add column review_hold_started_at timestamptz,
  add column review_hold_deadline_at timestamptz,
  add column review_hold_observed_at timestamptz,
  add column review_hold_blockers jsonb not null default '[]'::jsonb,
  add column review_hold_released_at timestamptz,
  add column review_hold_outcome text,
  add constraint session_pr_sync_review_hold_shape check (
    (review_hold_started_at is null) = (review_hold_artifact_id is null)
    and (review_hold_started_at is null) = (review_hold_deadline_at is null)
    and (review_hold_released_at is null) = (review_hold_outcome is null)
    and (review_hold_released_at is null or review_hold_started_at is not null)
    and (review_hold_outcome is null
      or review_hold_outcome in ('review_ready','not_waiting','timed_out','fail_open','canceled'))
    and jsonb_typeof(review_hold_blockers) = 'array'
    and pg_column_size(review_hold_blockers) <= 16384
    and (review_hold_started_at is null or review_hold_released_at is not null
      or review_hold_artifact_id is not distinct from pending_review_artifact_id)
  );
create index session_pr_sync_active_review_hold_idx
  on public.session_pr_sync(review_hold_started_at, session_id)
  where review_hold_started_at is not null and review_hold_released_at is null;

-- Every writer that clears or replaces the pending-review gate (promotion,
-- cancel, archive, PR failure, a newer checkpoint) closes an active hold in the
-- same row update, so no path can leave a hold without its gate. A newly
-- recorded gate always starts without a hold.
create function internal.track_session_review_hold()
returns trigger language plpgsql security definer set search_path='' as $$
declare owner public.sessions;
begin
  if new.pending_review_artifact_id is not distinct from old.pending_review_artifact_id then
    return new;
  end if;
  if old.review_hold_started_at is not null and old.review_hold_released_at is null
    and new.review_hold_released_at is null then
    select * into owner from public.sessions where id = new.session_id;
    new.review_hold_released_at := clock_timestamp();
    new.review_hold_outcome := case
      when owner.phase_status = 'awaiting_review' and owner.archived_at is null
        and owner.current_artifact_id is not distinct from old.review_hold_artifact_id then 'fail_open'
      else 'canceled' end;
  end if;
  if new.pending_review_artifact_id is not null then
    new.review_hold_artifact_id := null;
    new.review_hold_started_at := null;
    new.review_hold_deadline_at := null;
    new.review_hold_observed_at := null;
    new.review_hold_blockers := '[]'::jsonb;
    new.review_hold_released_at := null;
    new.review_hold_outcome := null;
  end if;
  return new;
end;
$$;
revoke all on function internal.track_session_review_hold() from public,anon,authenticated,service_role;
create trigger track_session_review_hold before update on public.session_pr_sync
  for each row execute function internal.track_session_review_hold();

-- The configured settle window, or null when the hold does not apply: no
-- opted-in setting, or no current code delivery policy for the session.
create function internal.session_review_hold_settle_seconds(p_session_id uuid)
returns integer language sql stable security definer set search_path='' as $$
  select setting.settle_timeout_seconds
  from public.sessions s
  join public.pipeline_review_ready_settings setting
    on setting.pipeline_id = s.pipeline_id and setting.workspace_id = s.workspace_id
  left join public.delivery_policies p on p.pipeline_id = s.pipeline_id
    and p.workspace_id = s.workspace_id and not s.execute_pinned_definition
  join public.delivery_policy_revisions revision
    on revision.id = case when s.execute_pinned_definition then s.pinned_delivery_policy_revision_id
      else p.current_revision_id end
    and revision.workspace_id = s.workspace_id and revision.pipeline_id = s.pipeline_id
  where s.id = p_session_id and setting.hold_until_review_ready
    and revision.requirements->>'deliveryMode' = 'code';
$$;
revoke all on function internal.session_review_hold_settle_seconds(uuid) from public,anon,authenticated,service_role;
grant execute on function internal.session_review_hold_settle_seconds(uuid) to service_role;

-- The unconditional promotion (the base gate's original body). Caller holds the
-- canonical session -> sync locks.
create function internal.promote_session_pending_review_now(p_session_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare session public.sessions; sync public.session_pr_sync; run public.agent_runs;
  message public.session_conversation_messages; artifact_id uuid;
begin
  select * into sync from public.session_pr_sync where session_id=p_session_id;
  if not found or sync.pending_review_artifact_id is null then return false; end if;
  select * into session from public.sessions where id=p_session_id;
  if not found then return false; end if;
  if session.phase_status='in_progress' and session.archived_at is null
    and session.current_artifact_id = sync.pending_review_artifact_id then
    artifact_id := sync.pending_review_artifact_id;
    update public.sessions set phase_status='awaiting_review' where id=session.id;
    select * into run from public.agent_runs where id=sync.pending_review_run_id;
    if found then
      message.body_md := 'An artifact is ready for review.';
      if exists (select 1 from internal.factory_workflow_join_attempts attempt where attempt.run_id = run.id) then
        message.body_md := 'A workflow join is ready for review.';
      elsif exists (select 1 from internal.factory_workflow_review_repairs repair where repair.job_id = run.agent_job_id) then
        message.body_md := 'A workflow repair is ready for review.';
      end if;
      message.kind := 'review_ready';
      message.author_kind := 'agent';
      message.author_label := coalesce((select agent.name from public.factory_agents agent
        where (agent.workspace_id, agent.factory_id, agent.id) = (session.workspace_id, session.factory_id, run.agent_id)), 'Wallie');
      message.originating_member_id := run.triggered_by_member_id;
      message.run_id := run.id;
      message.attempt_count := run.attempt_count;
      message.artifact_id := artifact_id;
      message.body_truncated := false;
      perform internal.append_session_conversation_message(session, message, 'review_ready:' || artifact_id::text);
    end if;
    update public.session_pr_sync set pending_review_artifact_id=null,pending_review_run_id=null,
      pending_review_since=null,updated_at=clock_timestamp() where session_id=p_session_id;
    return true;
  end if;
  update public.session_pr_sync set pending_review_artifact_id=null,pending_review_run_id=null,
    pending_review_since=null,updated_at=clock_timestamp() where session_id=p_session_id;
  return false;
end;
$$;
revoke all on function internal.promote_session_pending_review_now(uuid) from public,anon,authenticated,service_role;
grant execute on function internal.promote_session_pending_review_now(uuid) to service_role;

-- Start (or keep) a hold instead of promoting. Only the successful
-- synchronization state qualifies: a synced sync row on an open canonical PR,
-- for the exact pending artifact of an in-progress session, with continuity
-- enabled and the pipeline opted in. Every other state returns false so the
-- caller promotes (fails open). Caller holds the session -> sync locks.
create function internal.hold_session_pending_review(p_session_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare sync public.session_pr_sync; owner public.sessions; settle integer; started timestamptz;
begin
  select * into sync from public.session_pr_sync where session_id=p_session_id;
  if not found or sync.pending_review_artifact_id is null or sync.status <> 'synced' then return false; end if;
  select * into owner from public.sessions where id=p_session_id;
  if not found or owner.phase_status <> 'in_progress' or owner.archived_at is not null
    or owner.current_artifact_id is distinct from sync.pending_review_artifact_id then return false; end if;
  if not exists (select 1 from internal.git_continuity_release_control control
    where control.singleton and control.enabled) then return false; end if;
  if not exists (select 1 from public.session_pr_epochs e where e.id = sync.current_epoch_id
    and e.session_id = p_session_id and e.pr_state = 'open' and e.pr_number is not null) then return false; end if;
  settle := internal.session_review_hold_settle_seconds(p_session_id);
  if settle is null then return false; end if;
  if sync.review_hold_started_at is not null and sync.review_hold_released_at is null
    and sync.review_hold_artifact_id = sync.pending_review_artifact_id then
    -- A later re-synchronization of the same artifact keeps the original
    -- deadline; an expired hold is released as timed out by the caller.
    if sync.review_hold_deadline_at <= clock_timestamp() then
      update public.session_pr_sync set review_hold_released_at=clock_timestamp(),
        review_hold_outcome='timed_out',updated_at=clock_timestamp() where session_id=p_session_id;
      return false;
    end if;
    return true;
  end if;
  started := clock_timestamp();
  update public.session_pr_sync set review_hold_artifact_id=sync.pending_review_artifact_id,
    review_hold_started_at=started,
    review_hold_deadline_at=started+make_interval(secs=>settle),
    review_hold_observed_at=null,review_hold_blockers='[]'::jsonb,
    review_hold_released_at=null,review_hold_outcome=null,updated_at=started
  where session_id=p_session_id;
  return true;
end;
$$;
revoke all on function internal.hold_session_pending_review(uuid) from public,anon,authenticated,service_role;
grant execute on function internal.hold_session_pending_review(uuid) to service_role;

-- Every base-gate promotion site calls this function; only the successful
-- synchronization state can turn into a hold.
create or replace function internal.promote_session_pending_review(p_session_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if internal.hold_session_pending_review(p_session_id) then return false; end if;
  return internal.promote_session_pending_review_now(p_session_id);
end;
$$;
revoke all on function internal.promote_session_pending_review(uuid) from public,anon,authenticated,service_role;
grant execute on function internal.promote_session_pending_review(uuid) to service_role;

-- Bounded fallback sweep. Unheld gates keep the 5-minute PR-sync grace window.
-- Active holds keep their own settle deadline and are released as timed out
-- when it passes, or immediately when the pipeline opted out or lost its code
-- policy. Pausing continuity still releases every gate.
create or replace function public.release_expired_pending_pr_reviews()
returns integer language plpgsql security definer set search_path='' as $$
declare candidate record; released integer := 0; sync public.session_pr_sync; enabled boolean; held boolean;
begin
  perform internal.assert_checkpoint_publication_service();
  for candidate in
    -- The table alias must differ from the `sync` row variable.
    select gate.session_id
    from public.session_pr_sync gate
    cross join internal.git_continuity_release_control control
    where control.singleton and gate.pending_review_artifact_id is not null
      and (not control.enabled
        or case when gate.review_hold_started_at is not null and gate.review_hold_released_at is null
            then gate.review_hold_deadline_at <= clock_timestamp()
              or internal.session_review_hold_settle_seconds(gate.session_id) is null
          else gate.pending_review_since <= clock_timestamp() - interval '5 minutes' end)
    order by gate.pending_review_since, gate.session_id
  loop
    perform 1 from public.sessions where id = candidate.session_id for no key update skip locked;
    if not found then continue; end if;
    -- Recheck after locking: a newer run may have replaced the gate, or a
    -- concurrent release may already have promoted it.
    select * into sync from public.session_pr_sync where session_id = candidate.session_id for update skip locked;
    if not found or sync.pending_review_artifact_id is null then continue; end if;
    select control.enabled into enabled from internal.git_continuity_release_control control where control.singleton;
    held := sync.review_hold_started_at is not null and sync.review_hold_released_at is null;
    if coalesce(enabled, false) then
      if held then
        if sync.review_hold_deadline_at <= clock_timestamp() then
          update public.session_pr_sync set review_hold_released_at=clock_timestamp(),
            review_hold_outcome='timed_out',updated_at=clock_timestamp() where session_id = candidate.session_id;
        elsif internal.session_review_hold_settle_seconds(candidate.session_id) is not null then
          continue;
        end if;
      elsif sync.pending_review_since > clock_timestamp() - interval '5 minutes' then
        continue;
      end if;
    end if;
    if internal.promote_session_pending_review_now(candidate.session_id) then
      released := released + 1;
    end if;
  end loop;
  return released;
end;
$$;
revoke all on function public.release_expired_pending_pr_reviews() from public,anon,authenticated,service_role;
grant execute on function public.release_expired_pending_pr_reviews() to service_role;

-- The worker's evaluator settles an active hold. `hold` records the current
-- classified blockers (and releases as timed out past the deadline);
-- `review_ready`, `not_waiting`, and `fail_open` release with that outcome.
-- A review-ready release is accepted only when it is bound to the refresh
-- queue's latest completed GitHub observation for the exact synchronized PR
-- head under the session lock, so an evaluation that raced a newer refresh
-- returns `stale` and leaves the hold in place.
create function public.settle_session_review_hold(
  p_session_id uuid,p_artifact_id uuid,p_decision text,p_blockers jsonb,p_source_observation_id uuid
) returns text language plpgsql security definer set search_path='' as $$
declare owner public.sessions; sync public.session_pr_sync; queue public.session_pr_refresh_queue;
  observation public.session_pr_verification_observations; epoch public.session_pr_epochs; item jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_session_id is null or p_artifact_id is null or p_decision is null
    or p_decision not in ('hold','review_ready','not_waiting','fail_open') then
    raise exception 'Invalid review-ready hold decision.' using errcode='22023';
  end if;
  if jsonb_typeof(p_blockers) is distinct from 'array' then
    raise exception 'Invalid review-ready hold blockers.' using errcode='22023';
  end if;
  if jsonb_array_length(p_blockers) > 64 or pg_column_size(p_blockers) > 16384
    or (p_decision = 'review_ready' and jsonb_array_length(p_blockers) <> 0) then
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

  select * into owner from public.sessions where id=p_session_id for no key update;
  if not found then return 'not_held'; end if;
  select * into sync from public.session_pr_sync where session_id=p_session_id for update;
  if not found or sync.review_hold_started_at is null or sync.review_hold_released_at is not null
    or sync.review_hold_artifact_id is distinct from p_artifact_id
    or sync.pending_review_artifact_id is distinct from p_artifact_id
    or owner.phase_status <> 'in_progress' or owner.archived_at is not null
    or owner.current_artifact_id is distinct from p_artifact_id then
    return 'not_held';
  end if;

  if p_decision = 'review_ready' then
    select * into queue from public.session_pr_refresh_queue where session_id=p_session_id;
    select * into epoch from public.session_pr_epochs where id=sync.current_epoch_id and session_id=p_session_id;
    select * into observation from public.session_pr_verification_observations
      where id=p_source_observation_id and session_id=p_session_id;
    if p_source_observation_id is null or queue.session_id is null or queue.status is distinct from 'current'
      or queue.last_observation_id is distinct from p_source_observation_id
      or observation.id is null or observation.source is distinct from 'github'
      or sync.status is distinct from 'synced' or epoch.id is null or epoch.pr_state is distinct from 'open'
      or observation.pr_epoch_id is distinct from epoch.id
      or observation.pr_number is distinct from epoch.pr_number
      or observation.head_sha is distinct from epoch.pr_head_sha
      or observation.checkpoint_run_id is distinct from sync.desired_checkpoint_run_id
      or observation.payload->>'githubAccess' is distinct from 'available'
      or observation.payload->>'checks' is distinct from 'passed'
      or observation.payload->'pr'->>'state' is distinct from 'open'
      or observation.payload->'allChecks'->>'outcome' is distinct from 'passed'
      or observation.payload->'allChecks'->>'sha' is distinct from observation.head_sha then
      return 'stale';
    end if;
  end if;

  if p_decision = 'hold' and sync.review_hold_deadline_at > clock_timestamp() then
    update public.session_pr_sync set review_hold_blockers=p_blockers,
      review_hold_observed_at=clock_timestamp(),updated_at=clock_timestamp()
    where session_id=p_session_id;
    return 'held';
  end if;

  update public.session_pr_sync set review_hold_blockers=p_blockers,
    review_hold_observed_at=clock_timestamp(),review_hold_released_at=clock_timestamp(),
    review_hold_outcome=case when p_decision = 'hold' then 'timed_out' else p_decision end,
    updated_at=clock_timestamp()
  where session_id=p_session_id;
  perform internal.promote_session_pending_review_now(p_session_id);
  return 'released';
end;
$$;
revoke all on function public.settle_session_review_hold(uuid,uuid,text,jsonb,uuid) from public,anon,authenticated,service_role;
grant execute on function public.settle_session_review_hold(uuid,uuid,text,jsonb,uuid) to service_role;

-- Owner/admin configuration, called by the authenticated settings route with
-- the server-derived actor. Optimistic concurrency mirrors delivery policies.
create function public.save_pipeline_review_ready_hold(
  p_workspace_id uuid,p_pipeline_id uuid,p_actor_user_id uuid,p_expected_revision bigint,
  p_hold_until_review_ready boolean,p_settle_timeout_seconds integer
) returns bigint language plpgsql security definer set search_path='' as $$
declare existing public.pipeline_review_ready_settings; saved_revision bigint;
begin
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  perform 1 from public.pipelines p where p.id=p_pipeline_id and p.workspace_id=p_workspace_id for update;
  if not found then raise exception 'Review-ready hold pipeline is unavailable.' using errcode='42501'; end if;
  perform 1 from public.workspace_members m where m.workspace_id=p_workspace_id and m.user_id=p_actor_user_id
    and m.kind='human' and m.is_active and m.role in ('owner','admin') for share;
  if not found then raise exception 'Active workspace manager required.' using errcode='42501'; end if;
  if p_hold_until_review_ready is null or p_settle_timeout_seconds is null
    or p_settle_timeout_seconds not between 300 and 14400 then
    raise exception 'Invalid review-ready hold setting.' using errcode='22023';
  end if;
  select * into existing from public.pipeline_review_ready_settings where pipeline_id=p_pipeline_id;
  if p_expected_revision is null or p_expected_revision <> coalesce(existing.revision,0) then
    -- Semantic optimistic-concurrency conflict, not a retryable serialization failure.
    raise exception 'Review-ready hold setting changed. Reload before saving.' using errcode='PT409';
  end if;
  insert into public.pipeline_review_ready_settings as setting(pipeline_id,workspace_id,
    hold_until_review_ready,settle_timeout_seconds,revision,updated_by,updated_at)
  values(p_pipeline_id,p_workspace_id,p_hold_until_review_ready,p_settle_timeout_seconds,1,
    p_actor_user_id,clock_timestamp())
  on conflict(pipeline_id) do update set hold_until_review_ready=excluded.hold_until_review_ready,
    settle_timeout_seconds=excluded.settle_timeout_seconds,
    revision=setting.revision+1,
    updated_by=excluded.updated_by,updated_at=excluded.updated_at
  returning setting.revision into saved_revision;
  return saved_revision;
end;
$$;
revoke all on function public.save_pipeline_review_ready_hold(uuid,uuid,uuid,bigint,boolean,integer) from public,anon,authenticated,service_role;
grant execute on function public.save_pipeline_review_ready_hold(uuid,uuid,uuid,bigint,boolean,integer) to service_role;
