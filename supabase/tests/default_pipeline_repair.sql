begin;
create extension if not exists pgtap with schema extensions;
select plan(10);
set local request.jwt.claim.role = 'service_role';

insert into auth.users(id, email) values
  ('ba140000-0000-4000-8000-000000000001', 'pipeline-repair-owner@example.test'),
  ('ba140000-0000-4000-8000-000000000002', 'pipeline-repair-member@example.test');
select public.create_workspace(
  'ba140000-0000-4000-8000-000000000001', 'pipeline-repair-owner@example.test',
  'pipeline-repair-test', 'Default pipeline repair fixture');
insert into public.workspace_members(workspace_id, user_id, kind, role)
select id, 'ba140000-0000-4000-8000-000000000002', 'human', 'member'
from public.workspaces where slug = 'pipeline-repair-test';

create temp table repair_scope as
select p.workspace_id, p.factory_id, p.id as pipeline_id,
  (select s.id from public.pipeline_stages s where s.pipeline_id = p.id and s.slug = 'plan') as plan_id
from public.pipelines p join public.workspaces w on p.workspace_id = w.id
where w.slug = 'pipeline-repair-test' and p.is_default;

create function pg_temp.repair(
  actor uuid default 'ba140000-0000-4000-8000-000000000001',
  activation bigint default 0,
  draft uuid default null
) returns uuid language sql as $$
  select public.repair_empty_default_pipeline(workspace_id, factory_id, actor, activation, pipeline_id, draft)
  from repair_scope;
$$;

select ok(not has_function_privilege(
  'authenticated', 'public.repair_empty_default_pipeline(uuid,uuid,uuid,bigint,uuid,uuid)', 'EXECUTE'
), 'the repair is only callable through the privileged route');
select throws_ok($$select pg_temp.repair('ba140000-0000-4000-8000-000000000002')$$,
  '42501', null, 'members cannot repair the default pipeline');
select throws_ok($$select pg_temp.repair(activation => 1)$$,
  'PT409', null, 'a stale activation cannot repair');
select throws_ok($$select pg_temp.repair(draft => 'ba140000-0000-4000-8000-000000000003')$$,
  'PT409', null, 'a stale draft cannot repair');
select throws_ok($$select pg_temp.repair()$$, 'PT409', null, 'a configured live pipeline is not overwritten');

update public.pipeline_stages s
set archived_at = now(), name = 'Saved planning', prompt_template_md = 'Saved planning prompt',
  anyone_can_approve = false
from repair_scope r where s.id = r.plan_id;
update public.pipeline_stages s set archived_at = now(), slug = 'other'
from repair_scope r where s.pipeline_id = r.pipeline_id and s.slug = 'build';
update public.pipelines p set name = 'Saved pipeline', operating_rules_md = 'Saved rules'
from repair_scope r where p.id = r.pipeline_id;

select is(pg_temp.repair(), (select pipeline_id from repair_scope), 'repair keeps the existing pipeline ID');
select results_eq(
  $$select s.id, s.name, s.prompt_template_md, s.anyone_can_approve
    from public.pipeline_stages s join repair_scope r on r.pipeline_id = s.pipeline_id
    where s.slug = 'plan' and s.archived_at is null$$,
  $$select plan_id, 'Saved planning'::text, 'Saved planning prompt'::text, false from repair_scope$$,
  'a restored starter stage keeps its identity, prompt and approval policy');
select results_eq(
  $$select s.slug, s.archived_at is null from public.pipeline_stages s
    join repair_scope r on r.pipeline_id = s.pipeline_id order by s.archived_at is not null, s.position$$,
  $$values ('plan'::text, true), ('build'::text, true), ('other'::text, false)$$,
  'missing starter stages are seeded in order without restoring unrelated archived stages');
select results_eq(
  $$select p.name, p.operating_rules_md from public.pipelines p join repair_scope r on r.pipeline_id = p.id$$,
  $$values ('Saved pipeline'::text, 'Saved rules'::text)$$,
  'repair leaves existing pipeline metadata alone');
select throws_ok($$select pg_temp.repair()$$, 'PT409', null, 'a second request cannot rewrite the repair');

select * from finish();
rollback;
