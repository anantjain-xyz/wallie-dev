begin;
create extension if not exists pgtap with schema extensions;
select plan(1);
set local request.jwt.claim.role='service_role';
select public.set_git_continuity_release(true,revision,'Validation plan limits fixture')
from public.get_git_continuity_release_state() where not enabled;

insert into internal.workspace_issue_counters as counters(workspace_id,last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid,coalesce(max(number),0)
from public.sessions where workspace_id='b1b2c3d4-0001-4000-8000-000000000001'
on conflict(workspace_id) do update set last_issue_number=greatest(counters.last_issue_number,excluded.last_issue_number);
create function pg_temp.running_attempt() returns uuid language plpgsql as $$
declare fixture record; owner public.sessions; started uuid;
begin
  select * into strict fixture from public.create_session_with_first_job(
    'b1b2c3d4-0001-4000-8000-000000000001','c1b2c3d4-0001-4000-8000-000000000001',
    'Validation plan limits','Generated plans','codex','gpt-5.5',null,null,'12b2c3d4-0001-4000-8000-000000000001',null);
  select * into owner from public.sessions s where s.id=fixture.session_id;
  update public.agent_jobs set git_continuity_release_revision=(select revision from public.get_git_continuity_release_state()),
    status='running',attempt_count=1 where id=fixture.job_id;
  started:=public.start_session_job_attempt(fixture.job_id,1,owner.current_stage_id,owner.current_artifact_version,
    'codex','gpt-5.5','project','wallie/plan-limits-'||fixture.job_id::text);
  perform public.pin_session_job_git_input(fixture.job_id,1,started,'12b2c3d4-0001-4000-8000-000000000001','main',repeat('a',40));
  return started;
end;
$$;
create temp table attempt as select pg_temp.running_attempt() as run_id;

-- 'accepted', or the SQLSTATE of the refusal. An accepted plan is rolled back so the run can pin the next one.
create function pg_temp.pin_result(timeout_seconds numeric,slot integer) returns text language plpgsql as $$
declare commands jsonb;
begin
  select jsonb_agg(jsonb_build_object('key','check-'||n,'command','pnpm test','reports','[]'::jsonb,
    'timeoutSeconds',case when n=slot then timeout_seconds else 60 end) order by n)
  into commands from generate_series(0,3) n;
  perform public.pin_session_validation_plan((select run_id from attempt),repeat('b',40),repeat('c',40),
    jsonb_build_object('version',1,'commands',commands));
  raise exception 'accepted' using errcode='ZZ001';
exception when sqlstate 'ZZ001' then return 'accepted';
  when others then return sqlstate;
end;
$$;

-- Edges, the whole range by hash and fractions. 86400 s is the longest worker attempt
-- (MAX_WORKER_JOB_TIMEOUT_MS), which src/lib/validation-evidence/contracts.invariants.test.ts holds the schema to.
create temp table candidate as
  select value::numeric as value from generate_series(-3,3) value
  union select value from generate_series(298,302) value
  union select value from generate_series(86398,86403) value
  union select 1+('x'||substr(md5('in'||n),1,7))::bit(28)::integer%86400 from generate_series(1,60) n
  union select 86401+('x'||substr(md5('over'||n),1,7))::bit(28)::integer from generate_series(1,20) n
  union select ('x'||substr(md5('part'||n),1,7))::bit(28)::integer%86400+0.5 from generate_series(1,20) n;

-- Fix: 8a36b309 (#1043)
select is(
  (select array_agg(format('%s in command %s: %s',value,slot,result) order by value,slot) from (
    select value,slot,pg_temp.pin_result(value,slot) as result from candidate,generate_series(0,3) slot
  ) attempts where result is distinct from
    case when value between 1 and 86400 and value=trunc(value) then 'accepted' else '23514' end),
  null::text[],
  'a plan pins if and only if every command timeout is a whole number of seconds from 1 to 86400');

select * from finish();
rollback;
