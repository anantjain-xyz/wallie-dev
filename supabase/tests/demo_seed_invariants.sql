-- Checks the demo workspace that supabase/seed.sql creates, as committed rows.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;
select no_plan();

create temp table seeded_sessions as
  select session.* from public.sessions session
  where session.id::text like 'a2b2c3d4-%'
    and session.workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001';
create temp table seeded_checks as
  select capability_check.* from public.sandbox_capability_checks capability_check
  where capability_check.workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001';
select isnt_empty('select 1 from seeded_checks', 'the seed records a sandbox capability check');
select is((select count(*) from seeded_sessions where phase_status = 'in_progress') > 0
    and (select count(*) from seeded_sessions where phase_status <> 'in_progress') > 0,
  true, 'the seed holds sessions both with and without an attempt in flight');

-- Fix: 2ebb96d5 (#224)
select is_empty($$
  select seeded.id, coalesce(entry.key, '(no capability)') from seeded_checks seeded
  left join lateral jsonb_each(seeded.capabilities) entry on true
  -- Names and shape: SandboxCapabilityReport in src/lib/sandbox-capabilities/contracts.ts
  where (entry.key in ('git', 'node', 'packageManager', 'agentCli', 'codexExternalSandbox',
      'playwrightPackage', 'chromium', 'screenshotSmoke')
    and jsonb_typeof(entry.value -> 'ok') = 'boolean'
    and jsonb_typeof(entry.value -> 'detail') = 'string') is not true
$$, 'every capability of every seeded check is a probed capability with a boolean ok and a text detail');

-- Fix: 2ebb96d5 (#224)
select is_empty($$
  select session.number, made.stage_slug from seeded_sessions session
  cross join lateral (
    select stage_slug from public.session_artifacts where session_id = session.id
    union select stage_slug from public.session_phase_completions where session_id = session.id
  ) made
  where not exists (select 1 from public.agent_runs run
    where run.session_id = session.id and run.stage_slug = made.stage_slug and run.status = 'success')
  union all
  select session.number, '(any)' from seeded_sessions session
  where not exists (select 1 from public.agent_runs run where run.session_id = session.id)
$$, 'every seeded session has runs, and every stage with an artifact or an approval has a successful one');

-- Fix: 2ebb96d5 (#224)
select is_empty($$
  select session.number from seeded_sessions session
  where session.phase_status = 'in_progress' and not exists (select 1 from public.agent_runs run
    where run.session_id = session.id and run.stage_id = session.current_stage_id
      and run.status = 'queued' and run.agent_job_id is null)
  union all
  select session.number from seeded_sessions session
  join public.agent_runs run on run.session_id = session.id and run.status = 'running'
$$, 'every seeded session in progress has a queued run without a job for its stage, and no seeded run is running');

select * from finish();
rollback;
