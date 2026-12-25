-- Every attempt timeout the worker environment accepts (src/env/worker.ts) must fit the database limits.
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);
set local "request.jwt.claim.role" = 'service_role';
do $$ begin
  perform public.set_git_continuity_release(true, revision, 'Attempt timeout fixture')
  from public.get_git_continuity_release_state() where not enabled;
end $$;

-- Whole milliseconds from 1 to 24 hours: both ends, both sides of the former ceiling, and spread values.
create temp table timeouts as
select distinct ms from (
  select unnest(array[1, 1799999, 1800000, 1800001, 3600000, 86399999, 86400000]) as ms
  union all
  select 1 + (('x' || substr(md5('timeout' || seed), 1, 7))::bit(28)::integer % 86400000) from generate_series(1, 40) seed
) drawn;
select cmp_ok((select count(*) from timeouts where ms > 1800000), '>', 30::bigint, 'most timeouts are longer than the former 30 minutes');

-- One ready job. Seeded work is set aside; everything rolls back.
update public.agent_jobs set status = 'canceled' where status in ('queued', 'started', 'running');
update public.agent_runs set status = 'canceled' where status in ('queued', 'started', 'running');
insert into public.workspace_agent_config(workspace_id, key, value_json)
values ('b1b2c3d4-0001-4000-8000-000000000001', 'concurrency_limit', '2'::jsonb)
on conflict (workspace_id, key) do update set value_json = excluded.value_json;
insert into internal.workspace_issue_counters as counters(workspace_id, last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid, coalesce(max(number), 0)
from public.sessions where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
on conflict (workspace_id) do update set last_issue_number = greatest(counters.last_issue_number, excluded.last_issue_number);
create temp table ready as select * from public.create_session_with_first_job(
  'b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001',
  'Attempt timeout', 'Any accepted timeout.', 'codex', 'test-model', null, null,
  '12b2c3d4-0001-4000-8000-000000000001', null);

create temp table refused(guard text, ms integer, reason text);
create temp table timings (like public.session_attempt_phase_timings including constraints including defaults);

do $$
declare
  timeout integer;
  deadline timestamptz;
  why text;
begin
  for timeout in select ms from timeouts loop
    why := null;
    begin
      select deadline_at into deadline from public.claim_next_worker_dispatch(1, 2, timeout);
      if deadline is distinct from now() + timeout * interval '1 millisecond' then
        why := 'deadline ' || coalesce(deadline::text, 'missing');
      end if;
      raise exception 'undo' using errcode = 'P0U0U';
    exception when sqlstate 'P0U0U' then null;
      when others then why := sqlerrm;
    end;
    insert into refused select 'dispatch', timeout, why where why is not null;

    begin
      insert into timings(run_id, job_id, attempt_count, workspace_id, phase, ordinal, budget_ms)
      values (gen_random_uuid(), gen_random_uuid(), 1, gen_random_uuid(), 'agent', 0, timeout);
    exception when others then insert into refused values ('timing', timeout, sqlerrm);
    end;

    -- Recovery waits for the sandbox to be acquired (45 minutes at most), its lifetime and a 10 minute buffer.
    begin
      perform public.begin_workspace_resource_operation('b1b2c3d4-0001-4000-8000-000000000001', 'sandbox', 'fake', '', '',
        now() + timeout * interval '1 millisecond' + interval '55 minutes');
    exception when others then insert into refused values ('sandbox', timeout, sqlerrm);
    end;
  end loop;
end $$;

-- Fix: cc80dc46 (#1034)
select is((select format('%s refused, such as %s ms: %s', count(*), min(ms), min(reason)) from refused where guard = 'dispatch' having count(*) > 0),
  null, 'the dispatch claim gives an attempt exactly its timeout, for every timeout up to 24 hours');
-- Fix: cc80dc46 (#1034)
select is((select format('%s refused, such as %s ms: %s', count(*), min(ms), min(reason)) from refused where guard = 'timing' having count(*) > 0),
  null, 'a phase timing accepts a budget as long as the attempt, for every timeout up to 24 hours');
-- Fix: cc80dc46 (#1034)
select is((select format('%s refused, such as %s ms: %s', count(*), min(ms), min(reason)) from refused where guard = 'sandbox' having count(*) > 0),
  null, 'a sandbox reservation can outlast the attempt, for every timeout up to 24 hours');

select * from finish();
rollback;
