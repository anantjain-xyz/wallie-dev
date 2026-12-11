-- Migration 20261220181900_drop_legacy_session_pull_request_writer
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select ok(to_regprocedure('public.record_session_pull_request(uuid,uuid,uuid,text,integer,text,text,boolean,timestamptz)') is null,
  'the legacy worker PR writer is dropped');
select is_empty($$select p.oid from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where p.proname = 'record_session_pull_request' and n.nspname in ('public', 'internal')$$,
  'no overload of the legacy worker PR writer remains');

-- Session-only run reads (timeline, run pages, active run) still have an index
-- led by session_id; the workspace-led index cannot serve them.
select is((select pg_catalog.pg_get_indexdef(to_regclass('public.agent_runs_session_created_id_idx'))),
  'CREATE INDEX agent_runs_session_created_id_idx ON public.agent_runs USING btree (session_id, created_at DESC, id DESC)',
  'session-scoped run lookups keep their (session_id, created_at, id) index');
select is((select pg_catalog.pg_get_indexdef(to_regclass('public.agent_runs_workspace_session_created_id_idx'))),
  'CREATE INDEX agent_runs_workspace_session_created_id_idx ON public.agent_runs USING btree (workspace_id, session_id, created_at DESC, id DESC)',
  'workspace and session run lookups keep their index');

select * from finish();
rollback;
