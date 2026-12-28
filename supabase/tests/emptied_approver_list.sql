-- A stage records that its last listed approver left the workspace, so the pipeline page can say
-- why owners and admins approve it. The approval rule itself does not change.
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

insert into auth.users(id, email) select pg_temp.fx(20 + n), 'emptied-approver-' || n || '@example.test' from generate_series(1, 2) n;
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
select pg_temp.fx(20 + n), pg_temp.fx(2), pg_temp.fx(20 + n), 'human', 'member' from generate_series(1, 2) n;
-- One listed approver, two listed approvers, nobody listed, and anyone with a leftover list.
update public.pipeline_stages stage set anyone_can_approve = policy.anyone, approver_member_ids = policy.members
from (values
  (pg_temp.fx(11), false, array[pg_temp.fx(21)]),
  (pg_temp.fx(12), false, array[pg_temp.fx(21), pg_temp.fx(22)]),
  (pg_temp.fx(13), false, '{}'::uuid[]),
  (pg_temp.fx(14), true, array[pg_temp.fx(21)])
) policy(id, anyone, members) where stage.id = policy.id;

create function pg_temp.save(plan_prompt text, plan_anyone boolean, plan_approvers uuid[]) returns boolean language sql as $$
  select (public.rewrite_default_pipeline_with_approval_policy(pg_temp.fx(2), 'Generated', (
    select jsonb_agg(jsonb_build_object('id', id, 'slug', slug, 'name', name,
      'promptTemplateMd', case when position = 1 then plan_prompt else prompt_template_md end,
      'anyoneCanApprove', case when position = 1 then plan_anyone else anyone_can_approve end,
      'approverMemberIds', case when position = 1 then plan_approvers else approver_member_ids end) order by position)
    from public.pipeline_stages where pipeline_id = pg_temp.fx(4))) ->> 'ok')::boolean
$$;
create view pg_temp.marked as select slug from public.pipeline_stages
  where pipeline_id = pg_temp.fx(4) and approvers_left_at is not null;

select isnt_empty($$select * from public.remove_workspace_member(pg_temp.fx(21), pg_temp.fx(2))$$, 'the member is removed');
select results_eq($$select slug from pg_temp.marked$$, $$values ('stage-1')$$,
  'only the stage whose last listed approver left is marked');
select is((select approver_member_ids from public.pipeline_stages where id = pg_temp.fx(12)), array[pg_temp.fx(22)],
  'a stage with a listed approver left keeps that approver');

select ok(pg_temp.save('Edited prompt', false, '{}'), 'an unrelated edit saves the emptied stage');
select results_eq($$select slug from pg_temp.marked$$, $$values ('stage-1')$$, 'an unrelated edit keeps the reason');

select pg_temp.save('Edited prompt', false, array[pg_temp.fx(22)]);
select is_empty($$select slug from pg_temp.marked$$, 'choosing an approver clears the reason');

select * from public.remove_workspace_member(pg_temp.fx(22), pg_temp.fx(2));
select results_eq($$select slug from pg_temp.marked order by slug$$, $$values ('stage-1'), ('stage-2')$$,
  'a list that empties one member at a time is marked with the last one');
select pg_temp.save('Edited prompt', true, '{}');
select results_eq($$select slug from pg_temp.marked$$, $$values ('stage-2')$$, 'letting anyone approve clears the reason');

select * from finish();
rollback;
