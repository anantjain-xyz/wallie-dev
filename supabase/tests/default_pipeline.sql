begin;

create extension if not exists pgtap with schema extensions;

select plan(6);
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/approve_current_review.psql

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
