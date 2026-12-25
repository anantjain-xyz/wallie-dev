-- invariant-oracle: allow RunningRunHasRunningJob, SuccessJobHasSuccessRun -- pairs every job status with every run status by direct writes to prove which pairs admit new work
begin;
create extension if not exists pgtap with schema extensions;
select plan(2);
set local "request.jwt.claim.role" = 'service_role';

create temp table enqueue_cases as
select row_number() over () as n, job_status, run_status, null::uuid as session_id, null::uuid as job_id,
  null::uuid as run_id, null::boolean as covered, null::uuid as got_job, null::uuid as got_run,
  null::boolean as created, null::text as failure
from unnest(enum_range(null::public.agent_job_status)) job_status,
  unnest(enum_range(null::public.agent_run_status)) run_status;

-- The oracle is the unique index itself: does its predicate cover this job row?
create function pg_temp.dedupe_index_covers(target uuid) returns boolean language plpgsql as $$
declare
  predicate text;
  covered boolean;
begin
  select pg_get_expr(indpred, indrelid) into strict predicate from pg_index
  where indexrelid = 'public.agent_jobs_active_dedupe_key_idx'::regclass;
  execute format('select %s from public.agent_jobs where id = $1', predicate) into strict covered using target;
  return covered;
end;
$$;

do $$
declare
  c enqueue_cases%rowtype;
begin
  for c in select * from enqueue_cases order by n loop
    select created.session_id, created.job_id, created.run_id into strict c.session_id, c.job_id, c.run_id
    from public.create_session_with_first_job(
      'b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001',
      'Active status case ' || c.n, 'Queue this task', 'codex', 'gpt-5.5', null, null, null) created;
    -- Terminal rows are absorbing and some statuses have no writer, so set them directly.
    set local session_replication_role = replica;
    update public.agent_jobs set status = c.job_status where id = c.job_id;
    update public.agent_runs set status = c.run_status where id = c.run_id;
    set local session_replication_role = origin;
    c.covered := pg_temp.dedupe_index_covers(c.job_id);
    begin
      select queued.job_id, queued.run_id, queued.created into c.got_job, c.got_run, c.created
      from public.enqueue_session_job_with_run(
        c.session_id, 'b1b2c3d4-0001-4000-8000-000000000001',
        (select current_stage_id from public.sessions where id = c.session_id),
        'c1b2c3d4-0001-4000-8000-000000000001', 'manual_retry', 'codex', 'gpt-5.5', 'project') queued;
    exception when others then c.failure := sqlstate || ' ' || sqlerrm;
    end;
    update enqueue_cases set covered = c.covered, job_id = c.job_id, run_id = c.run_id,
      got_job = c.got_job, got_run = c.got_run, created = c.created, failure = c.failure
    where n = c.n;
  end loop;
end;
$$;

select ok(
  (select count(distinct job_status) filter (where covered) >= 1
    and count(distinct job_status) filter (where not covered) >= 1 from enqueue_cases),
  'the generated job statuses include both sides of the active dedupe index');

-- Fix: 8707ce9b (#408)
select is(
  (select string_agg(format('%s job with %s run: %s', job_status, run_status,
      coalesce(failure, format('created=%s', created))), '; ' order by n)
    from enqueue_cases
    where failure is not null
      or created is distinct from not covered
      or (got_job = job_id) is distinct from covered),
  null,
  'for every job and run status, enqueue adopts the existing job exactly when the active dedupe index covers it, and never fails on it');

select * from finish();
rollback;
