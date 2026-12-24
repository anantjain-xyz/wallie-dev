-- A pipeline save that added a stage can commit and lose its response. The editor then repeats
-- the save with the id it chose for the new stage.
begin;

create extension if not exists pgtap with schema extensions;

select plan(8);

select set_config('request.jwt.claim.role', 'service_role', true);

create temp table saved_stages as
select jsonb_agg(
  jsonb_build_object(
    'id', stage.id,
    'slug', stage.slug,
    'name', stage.name,
    'description', stage.description,
    'promptTemplateMd', stage.prompt_template_md,
    'anyoneCanApprove', stage.anyone_can_approve,
    'approverMemberIds', to_jsonb(stage.approver_member_ids)
  ) order by stage.position
) as stages
from public.pipeline_stages stage
where stage.pipeline_id = 'd1b2c3d4-0001-4000-8000-000000000001'
  and stage.archived_at is null;

create function pg_temp.save(added jsonb) returns jsonb language sql as $$
  select public.rewrite_default_pipeline_with_approval_policy(
    'b1b2c3d4-0001-4000-8000-000000000001',
    'Default',
    (select base.stages from saved_stages base) || jsonb_build_array(jsonb_build_object(
      'slug', 'qa-gate',
      'name', 'QA gate',
      'description', '',
      'promptTemplateMd', 'Review it.',
      'anyoneCanApprove', true,
      'approverMemberIds', '[]'::jsonb
    ) || added),
    null
  )
$$;

select is(
  pg_temp.save('{"id":"5a7e0000-0000-4000-8000-000000000001"}') ->> 'ok',
  'true',
  'the first save commits the new stage'
);
select is(
  pg_temp.save('{"id":"5a7e0000-0000-4000-8000-000000000001"}') ->> 'ok',
  'true',
  'repeating the identical save succeeds'
);
select is(
  (select array_agg(id) from public.pipeline_stages
   where pipeline_id = 'd1b2c3d4-0001-4000-8000-000000000001' and slug = 'qa-gate'),
  array['5a7e0000-0000-4000-8000-000000000001'::uuid],
  'the repeated save keeps one stage under the submitted id'
);

select is(
  pg_temp.save('{"id":"5a7e0000-0000-4000-8000-000000000001","slug":"qa-check","name":"QA check"}')
    ->> 'ok',
  'true',
  'a retry can rename the stage the lost save created'
);
select is(
  (select string_agg(slug, ',') from public.pipeline_stages
   where pipeline_id = 'd1b2c3d4-0001-4000-8000-000000000001' and slug like 'qa-%'),
  'qa-check',
  'the renamed retry changes that stage instead of adding another'
);

-- An id that already names a stage of another pipeline is not taken over.
insert into public.pipelines (id, workspace_id, factory_id, name, is_default)
select '5a7e0000-0000-4000-8000-000000000002', workspace_id, factory_id, 'Other', false
from public.pipelines where id = 'd1b2c3d4-0001-4000-8000-000000000001';
insert into public.pipeline_stages (id, pipeline_id, workspace_id, position, slug, name)
values ('5a7e0000-0000-4000-8000-000000000003', '5a7e0000-0000-4000-8000-000000000002',
  'b1b2c3d4-0001-4000-8000-000000000001', 1, 'other', 'Other');

select is(
  pg_temp.save('{"id":"5a7e0000-0000-4000-8000-000000000003","slug":"foreign-id"}') ->> 'ok',
  'true',
  'a new stage submitted with an id used elsewhere is still added'
);
select results_eq(
  $$ select pipeline_id::text, slug from public.pipeline_stages
     where id = '5a7e0000-0000-4000-8000-000000000003' $$,
  $$ values ('5a7e0000-0000-4000-8000-000000000002', 'other') $$,
  'the other pipeline keeps its stage'
);
select ok(
  (select id <> '5a7e0000-0000-4000-8000-000000000003' from public.pipeline_stages
   where slug = 'foreign-id'),
  'the new stage gets its own id'
);

select * from finish();
rollback;
