begin;

create extension if not exists pgtap with schema extensions;

select plan(8);
set local "request.jwt.claim.role" = 'service_role';
-- Resolve the fixture's current review token; stale-token cases live in atomic_approval_handoff.sql.
create function pg_temp.approve_current_review(target uuid, workspace uuid, version integer, reviewer uuid)
returns table (id uuid, pipeline_id uuid, current_stage_id uuid, current_stage_slug text,
  phase_status public.pipeline_phase_status, workspace_id uuid, linear_issue_url text,
  archived_at timestamptz, current_artifact_version integer, rejection_count integer,
  job_id uuid, run_id uuid, job_created boolean) language sql as $$
  select result.* from public.sessions session
  cross join lateral public.approve_session_stage(target, workspace, session.current_stage_id,
    (select artifact.id from public.session_artifacts artifact where artifact.session_id = target
      and artifact.stage_id = session.current_stage_id and artifact.version = version),
    version, reviewer, 'codex', 'gpt-5.5', 'project', session.artifact_review_revision) result
  where session.id = target;
$$;

-- These selection fixtures model an already-finished legacy publisher.
create function pg_temp.prepare_review_fixture(target uuid) returns void language plpgsql as $$
begin
  update public.agent_jobs set status = 'success' where session_id = target and status in ('queued','started','running');
  update public.agent_runs set status = 'success' where session_id = target and status in ('queued','started','running');
  insert into public.session_artifacts(workspace_id,session_id,stage_id,stage_slug,version,artifact_json)
  select s.workspace_id,s.id,s.current_stage_id,stage.slug,s.current_artifact_version,to_jsonb('Reviewed fixture'::text)
  from public.sessions s join public.pipeline_stages stage on stage.id=s.current_stage_id where s.id=target
  on conflict(session_id,stage_slug,version) do nothing;
  -- A session in review names its artifact (zz_enforce_session_review_artifact_*),
  -- so the fixture enters review here, together with the pointer.
  update public.sessions session set phase_status='awaiting_review',current_artifact_id=artifact.id
  from public.session_artifacts artifact
  where session.id=target and artifact.session_id=session.id and artifact.stage_id=session.current_stage_id
    and artifact.version=session.current_artifact_version;
end;
$$;


select results_eq(
  $$
    select stage_position, slug
    from internal.default_pipeline_stages()
    order by stage_position
  $$,
  $$ values (1, 'plan'::text), (2, 'build'::text) $$,
  'new workspaces inherit the two-stage plan and build default'
);

-- Digests of the default prompt text. src/lib/prompt-templates/golden/prompt-golden.test.ts
-- reads the same text from the latest migration and requires these values, so a
-- default prompt change must update both the rendered-prompt goldens and this file.
select is(
  (select md5(prompt_template_md) from internal.default_pipeline_stages() where slug = 'plan'),
  'daeac0ceb2539e0317025e372d148b61',
  'default plan prompt matches the rendered-prompt goldens'
);

select is(
  (select md5(prompt_template_md) from internal.default_pipeline_stages() where slug = 'build'),
  '665e3d0e8c38edd6d5e9bfa9c46c9984',
  'default build prompt matches the rendered-prompt goldens'
);

select is(
  md5(internal.default_pipeline_operating_rules()),
  '9bfa7f59110f46ae77d3bd59a97bf7e4',
  'default operating rules match the rendered-prompt goldens'
);

select is(
  (
    select is_nullable
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'factory_linear_stage_routing'
      and column_name = 'land_stage_slug'
  ),
  'YES',
  'land stage routing is optional'
);

select ok(
  (
    select column_default is null
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'factory_linear_stage_routing'
      and column_name = 'land_stage_slug'
  ),
  'new routing rows default to manual merge'
);

insert into public.workspaces (id, slug, name)
values ('f1b2c3d4-0001-4000-8000-000000000001', 'manual-merge-proof', 'Manual merge proof');

select is(
  (
    select routing.land_stage_slug
    from public.factory_linear_stage_routing routing
    join public.factories factory
      on (factory.workspace_id, factory.id) = (routing.workspace_id, routing.factory_id)
    where routing.workspace_id = 'f1b2c3d4-0001-4000-8000-000000000001' and factory.is_default
  ),
  null::text,
  'factory routing trigger creates a manual-merge route for the default factory'
);

update public.factory_linear_stage_routing
set land_stage_slug = null
where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001';

create temp table manual_merge_session as
select *
from public.create_session_with_first_job(
  'b1b2c3d4-0001-4000-8000-000000000001',
  'c1b2c3d4-0001-4000-8000-000000000001',
  'Manual merge approval proof',
  'Keep the approved Build session open until Linear Done.',
  'codex',
  'gpt-5.5',
  'linear-manual-merge-proof',
  'https://linear.app/example/issue/OP-TEST',
  null,
  'd1b2c3d4-0001-4000-8000-000000000001',
  array[
    (
      select id
      from public.pipeline_stages
      where pipeline_id = 'd1b2c3d4-0001-4000-8000-000000000001'
        and slug = 'build'
    )
  ]
);

update public.sessions session
set current_artifact_version = 1
from manual_merge_session created
where session.id = created.session_id;

select pg_temp.prepare_review_fixture((select session_id from manual_merge_session));

create temp table manual_merge_approval as
select approved.*
from manual_merge_session created
cross join lateral pg_temp.approve_current_review(
  created.session_id,
  'b1b2c3d4-0001-4000-8000-000000000001',
  1,
  'c1b2c3d4-0001-4000-8000-000000000001'
) approved;

select ok(
  (
    select phase_status = 'approved' and archived_at is null
    from manual_merge_approval
  ),
  'linked terminal approval stays open while waiting for a manual merge'
);

select * from finish();
rollback;
