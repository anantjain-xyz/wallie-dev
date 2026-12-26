-- Migration 20261220181900_drop_legacy_session_pull_request_writer
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();


-- Session-only run reads (timeline, run pages, active run) still have an index
-- led by session_id; the workspace-led index cannot serve them.
select is((select pg_catalog.pg_get_indexdef(to_regclass('public.agent_runs_session_created_id_idx'))),
  'CREATE INDEX agent_runs_session_created_id_idx ON public.agent_runs USING btree (session_id, created_at DESC, id DESC)',
  'session-scoped run lookups keep their (session_id, created_at, id) index');

select * from finish();
rollback;
