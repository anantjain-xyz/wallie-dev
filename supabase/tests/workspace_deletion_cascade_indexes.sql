-- Deleting a workspace deletes its sessions, jobs, runs and members through foreign keys, and each deleted row
-- looks up its children by the foreign-key column. Without a usable index every lookup scans the child
-- table of all workspaces, and the delete never fits in the statement timeout.
begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

-- The tables that hold many rows per workspace (sessions, jobs, runs, bot turns and messages) and every
-- table the cascade reaches from them.
create temp table cascade_parent on commit drop as
with recursive reached(relid) as (
  select unnest(array['public.sessions', 'public.agent_jobs', 'public.agent_runs', 'public.bot_turns',
    'public.bot_messages']::regclass[])::oid
  union
  select c.conrelid from reached join pg_constraint c on c.confrelid = reached.relid
  where c.contype = 'f' and c.confdeltype = 'c')
select relid from reached;

-- The foreign keys from public tables to those parents that no index serves. An index serves the lookup
-- when it is complete, or partial only on a key column being set, and its first column that is not a
-- scope of the key (workspace_id, factory_id, bot_id) is another column of the key. Child tables in the
-- internal schema (factory workflows, delivery, monitoring, connectors) are not checked, and
-- some of their keys have no usable index. A workspace has few members and stages, so their keys count only
-- on the three tables that are large in every database; other settings tables are not checked.
create view pg_temp.unserved as
select c.conrelid, c.conname, c.conrelid::regclass || '(' || (
    select string_agg(a.attname, ', ' order by k.n) from unnest(c.conkey) with ordinality k(attnum, n)
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) || ')' as key
from pg_constraint c
cross join lateral (
  select array_agg(a.attnum) filter (where a.attname in ('workspace_id', 'factory_id', 'bot_id')) scope,
    array_agg(a.attnum) filter (where a.attname not in ('workspace_id', 'factory_id', 'bot_id')) own,
    array_agg(format('(%I IS NOT NULL)', a.attname)) implied
  from pg_attribute a where a.attrelid = c.conrelid and a.attnum = any(c.conkey)
) k
where c.contype = 'f' and c.connamespace = 'public'::regnamespace
  and (c.confrelid in (select relid from cascade_parent)
    or c.confrelid in ('public.workspace_members'::regclass, 'public.pipeline_stages'::regclass)
      and c.conrelid in ('public.sessions'::regclass, 'public.agent_jobs'::regclass, 'public.agent_runs'::regclass))
  and not exists (
    select 1 from pg_index i
    where i.indrelid = c.conrelid and i.indisvalid
      and (i.indpred is null or pg_get_expr(i.indpred, i.indrelid) = any(k.implied))
      and (select x.attnum from unnest(i.indkey::int2[]) with ordinality x(attnum, n)
        where x.attnum <> all(coalesce(k.scope, '{}')) order by x.n limit 1) = any(k.own));

select set_eq('select key from pg_temp.unserved', array[
  -- One row per finished benchmark trial, so the table stays small.
  'factory_benchmark_trial_results(inference_receipt_id)',
  -- One scan of sessions per stage. A workspace has few stages, so the cost does not grow with its sessions,
  -- and with few stages in the database the planner scans even when an index exists.
  'sessions(current_stage_id)'
], 'every public foreign key the deletion cascade walks in bulk has a usable index');

-- The same property as the planner sees it, for the lookup that stopped deletions first.
create function pg_temp.plan_of(statement text) returns text language plpgsql as $$
declare line text; plan text := '';
begin
  for line in execute 'explain (costs off) ' || statement loop plan := plan || line || E'\n'; end loop;
  return plan;
end;
$$;
set local enable_seqscan = off;
set local enable_bitmapscan = off;
select matches(
  pg_temp.plan_of($$select 1 from only public.agent_runs where agent_job_id = '00000000-0000-4000-8000-000000000001'$$),
  'Index.* Scan using agent_runs_agent_job_idx', 'a deleted job finds its runs through an index');
select matches(
  pg_temp.plan_of($$select 1 from only public.session_job_git_inputs where pinned_run_id = '00000000-0000-4000-8000-000000000001'$$),
  'Index.* Scan using session_job_git_inputs_pinned_run_idx', 'a deleted run finds its Git inputs through an index');

select * from finish();
rollback;
