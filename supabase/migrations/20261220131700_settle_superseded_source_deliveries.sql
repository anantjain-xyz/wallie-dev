set local lock_timeout = '5s';

-- Legacy per-attempt source delivery rows that can never be claimed are
-- settled as `superseded`, so `pending` again means "may still be delivered"
-- and the worker's idle claim no longer re-evaluates them on every poll.
--
-- Why these rows can never be claimed. Every production attempt records its
-- source with prepare_session_source_and_checkpoint_publication, which inserts
-- a `pending` row while the run is still `running` (ineligible: the run must
-- be `success`). The only way that run becomes `success` is checkpoint
-- adoption, and adoption inserts the accepted session_git_checkpoints row in
-- the same transaction; its head trigger inserts session_pr_sync for every
-- session that may publish a pull request. Since 20261105151156 eligibility
-- excludes any session with a session_pr_sync row (the canonical PR replaces
-- per-attempt PRs), and since 20261123003126 it also excludes sessions that
-- may not publish a pull request at all (delegated workflow children and
-- repository validation). Both facts are permanent while the delivery row
-- exists:
-- * session_pr_sync rows cannot be deleted or re-scoped while their session
--   and workspace exist (internal.guard_session_pr_protocol), and a delivery
--   row is deleted by cascade with its session.
-- * the workflow markers read by workflow_session_can_publish_pull_request are
--   frozen or only removed by cascade from their root workflow.
-- So a row matching either fact is excluded by internal.source_delivery_is_eligible
-- now and forever, and settling it changes no delivery. Its pull request, if
-- any, is owned by the canonical session_pr_sync outbox, which is untouched.
--
-- What `superseded` changes elsewhere: nothing that reads status treats it
-- like `pending` or `claimed`. The admission trigger, workspace deletion and
-- canonical PR quiescence look only at `claimed` rows with live leases.
-- canonical PR cutover checks `delivery_attempt_count>0 and status<>'delivered'`,
-- which is unchanged for a settled row. The source identity, bundle, fallback
-- bytes, attempt count and last error stay as they were: checkpoint
-- publication, recovery and cleanup still read them.
--
-- Rows touched by this migration (and by every later claim): `pending` rows,
-- and `claimed` rows whose lease has already expired, whose session has a
-- session_pr_sync row in the same workspace or may not publish a pull
-- request. Rows with a live lease, `delivered` rows and rows of legacy
-- sessions without canonical PR state are never touched. Rows locked by a
-- concurrent transaction are skipped and settled by a later claim.

alter table public.session_source_deliveries drop constraint if exists session_source_deliveries_status_check;
alter table public.session_source_deliveries add constraint session_source_deliveries_status_check
  check (status in ('pending','claimed','delivered','superseded'));

-- Takes only delivery row locks with SKIP LOCKED, exactly like the claim: it
-- never waits, so it cannot invert the session -> job -> run -> delivery
-- order used by preparation, adoption and finish_session_source_delivery_with_ref.
create or replace function internal.settle_superseded_source_deliveries(p_limit integer)
returns integer language plpgsql security invoker set search_path='' as $$
declare settled integer;
begin
  with candidate as (
    select d.run_id from public.session_source_deliveries d
    where (d.status='pending' or (d.status='claimed' and d.lease_expires_at<=now()))
      and (exists(select 1 from public.session_pr_sync managed
            where managed.session_id=d.session_id and managed.workspace_id=d.workspace_id)
        or not internal.workflow_session_can_publish_pull_request(d.session_id))
    order by d.next_attempt_at,d.run_id
    limit greatest(p_limit,0)
    for update of d skip locked
  )
  update public.session_source_deliveries d set status='superseded',claim_id=null,lease_expires_at=null
  from candidate where d.run_id=candidate.run_id;
  get diagnostics settled = row_count;
  return settled;
end;
$$;
revoke all on function internal.settle_superseded_source_deliveries(integer) from public,anon,authenticated;
grant execute on function internal.settle_superseded_source_deliveries(integer) to service_role;

-- Same signature, result and lease semantics. Settlement runs first so newly
-- superseded rows leave the ready index within one poll. The run predicate
-- repeats conditions eligibility already requires (`r.id=delivery.run_id and
-- r.status='success' and r.attempt_count=delivery.attempt_count`), so it
-- selects the same rows. CASE fixes the evaluation order (a plain AND lets the
-- planner call the eligibility join first), so attempts that are still running
-- or ended without success cost one primary key probe instead of the join.
create or replace function public.claim_session_source_delivery()
returns uuid language plpgsql security invoker set search_path='' as $$
declare target uuid;
begin
  perform internal.settle_superseded_source_deliveries(100);
  select d.run_id into target from public.session_source_deliveries d
  where ((d.status='pending' and d.next_attempt_at<=now()) or (d.status='claimed' and d.lease_expires_at<=now()))
    and case when exists(select 1 from public.agent_runs r
        where r.id=d.run_id and r.status='success' and r.attempt_count=d.attempt_count)
      then internal.source_delivery_is_eligible(d) else false end
  order by d.next_attempt_at,d.run_id limit 1 for update of d skip locked;
  if target is null then return null; end if;
  update public.session_source_deliveries set status='claimed',claim_id=gen_random_uuid(),
    lease_expires_at=now()+interval '2 minutes',delivery_attempt_count=delivery_attempt_count+1 where run_id=target;
  return (select claim_id from public.session_source_deliveries where run_id=target);
end;
$$;
revoke all on function public.claim_session_source_delivery() from public,anon,authenticated;
grant execute on function public.claim_session_source_delivery() to service_role;

-- One-time settlement of the existing backlog. Idempotent: settled rows no
-- longer match. Bounded: at most 200 batches of 1000 rows in this migration;
-- anything left (or skipped as locked) is settled 100 rows per claim.
do $$
declare batch integer; total integer := 0;
begin
  for i in 1..200 loop
    batch := internal.settle_superseded_source_deliveries(1000);
    total := total + batch;
    exit when batch < 1000;
  end loop;
  raise notice 'Settled % superseded source deliveries.', total;
end;
$$;
