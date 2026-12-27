-- Rules for which queued job a worker gets, checked over generated queues. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
select public.set_git_continuity_release(true, revision, 'Queue invariant fixture')
from public.get_git_continuity_release_state() where not enabled;

create function pg_temp.qci_id(kind integer, slot integer) returns uuid language sql immutable as $$
  select ('57574000-000' || kind || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
insert into auth.users(id, email) values (pg_temp.qci_id(1, 1), 'queue-invariants@example.test');
insert into public.workspaces(id, slug, name)
select pg_temp.qci_id(2, w), 'queue-invariants-' || w, 'Queue invariants ' || w from generate_series(1, 4) w;
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
select pg_temp.qci_id(3, w), pg_temp.qci_id(2, w), pg_temp.qci_id(1, 1), 'human', 'owner' from generate_series(1, 4) w;
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.qci_id(4, w), workspace_id, factory.id, 'Queue', true
from generate_series(1, 4) w join public.factories factory on factory.workspace_id = pg_temp.qci_id(2, w) and factory.is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select pg_temp.qci_id(5, w), pg_temp.qci_id(4, w), pg_temp.qci_id(2, w), 1, 'only', 'Only', 'Prompt' from generate_series(1, 4) w;

-- Every other queued job waits, so only the generated queue can be claimed.
update public.agent_jobs set scheduled_at = now() + interval '1 day' where status = 'queued';
create temp table queue as
select w, n, created.job_id from generate_series(1, 4) w, generate_series(1, 13) n,
  lateral public.create_session_with_first_job(pg_temp.qci_id(2, w), pg_temp.qci_id(3, w), 'Queued ' || n, 'Generated',
    'codex', 'gpt-5.5', selected_pipeline_id => pg_temp.qci_id(4, w)) created;
create temp table violation(example integer, problem text);
create temp table claimed(example integer, job_id uuid);

-- The queue the claim should see: ready, below its workspace's limit, oldest first.
create function pg_temp.next_claimable(default_limit integer) returns uuid language sql as $$
  select job.id from public.agent_jobs job join queue on queue.job_id = job.id
  where job.status = 'queued' and coalesce(job.scheduled_at <= now(), true)
    and (select count(*) from public.agent_jobs busy where busy.workspace_id = job.workspace_id and busy.status in ('started', 'running'))
      < coalesce((select value_json::integer from public.workspace_agent_config config
        where config.workspace_id = job.workspace_id and config.key = 'concurrency_limit'), default_limit)
  order by job.created_at, job.id limit 1
$$;

-- Fix: 575740cd (#168)
do $$
declare example integer; default_limit integer; expected uuid; got uuid;
begin
  for example in 1..40 loop
    default_limit := 1 + pg_temp.pick('default' || example, 3);
    delete from public.workspace_agent_config where key = 'concurrency_limit' and workspace_id in (select pg_temp.qci_id(2, w) from generate_series(1, 4) w);
    insert into public.workspace_agent_config(workspace_id, key, value_json)
    select pg_temp.qci_id(2, w), 'concurrency_limit', to_jsonb(1 + pg_temp.pick('limit' || example || '/' || w, 4))
    from generate_series(1, 4) w where pg_temp.pick('has limit' || example || '/' || w, 4) > 0;
    -- Any mix of states may exist, so write it without the transition triggers.
    set local session_replication_role = replica;
    update public.agent_jobs job set attempt_count = 0,
      status = (array['queued', 'queued', 'queued', 'queued', 'queued', 'running', 'started', 'success'])[1 + pg_temp.pick('status' || seed, 8)]::public.agent_job_status,
      scheduled_at = (array[null, null, now() - interval '1 minute', now() + interval '1 hour'])[1 + pg_temp.pick('schedule' || seed, 4)],
      created_at = now() - make_interval(secs => pg_temp.pick('age' || seed, 1000) + 1000 * pg_temp.pick('workspace age' || example || '/' || w, 4))
    from (select *, example || '/' || w || '/' || n as seed from queue) queued where job.id = queued.job_id;
    set local session_replication_role = origin;
    loop
      expected := pg_temp.next_claimable(default_limit);
      got := (select id from public.claim_next_agent_job(false, default_limit, 'node'));
      if got is distinct from expected then
        insert into violation values (example, 'expected ' || coalesce(expected::text, 'none') || ', got ' || coalesce(got::text, 'none'));
        exit;
      end if;
      exit when got is null;
      insert into claimed values (example, got);
    end loop;
  end loop;
exception when others then
  set local session_replication_role = origin;
  insert into violation values (example, sqlerrm);
end;
$$;
select is_empty('select * from violation',
  'a worker always gets the oldest ready job of any workspace below its limit, however many blocked jobs are older');
select cmp_ok((select count(*) from claimed), '>=', 60::bigint, 'the generated queues had many claimable jobs');

-- A backlog behind a full workspace must not make each claim re-check the limit
-- for every queued job. Counts scans, so it does not depend on timing.
create function pg_temp.limit_lookups() returns bigint language sql volatile as $$
  select coalesce(seq_scan, 0) + coalesce(idx_scan, 0) from pg_catalog.pg_stat_xact_user_tables
  where relid = 'public.workspace_agent_config'::regclass
$$;
delete from public.workspace_agent_config where key = 'concurrency_limit' and workspace_id in (select pg_temp.qci_id(2, w) from generate_series(1, 4) w);
set local session_replication_role = replica;
-- Workspace 1 runs one job and has twelve older queued ones; workspace 2 has one newer job.
update public.agent_jobs job set attempt_count = 0, scheduled_at = null, created_at = now() - make_interval(mins => 100 * (3 - w) - n),
  status = (case when (w, n) = (1, 1) then 'running' when w = 1 or (w, n) = (2, 1) then 'queued' else 'success' end)::public.agent_job_status
from queue where job.id = queue.job_id;
set local session_replication_role = origin;
create temp table lookups as select pg_temp.limit_lookups() as before;
select is((select id from public.claim_next_agent_job(false, 1, 'node')), (select job_id from queue where (w, n) = (2, 1)),
  'a job behind another workspace''s backlog is claimed');
select is(pg_temp.limit_lookups() - (select before from lookups), 2::bigint,
  'one claim checks each workspace''s limit once, however many jobs a full workspace has queued');

-- Drop the queues arranged by hand; they are not states the CI invariant oracle should judge.
set local session_replication_role = replica;
delete from public.agent_jobs where id in (select job_id from queue);
set local session_replication_role = origin;

select * from finish();
rollback;
