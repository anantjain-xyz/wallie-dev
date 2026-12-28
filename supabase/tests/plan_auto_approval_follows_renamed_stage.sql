begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

-- Saves the live pipeline with the given stages, in order.
create function pg_temp.save_pipeline(stage_ids uuid[], slugs text[]) returns jsonb language sql as $$
  select public.rewrite_default_pipeline(pg_temp.fx(2), 'Generated', jsonb_agg(jsonb_build_object('id', stage.id,
    'slug', stage.slug, 'name', stage.slug, 'promptTemplateMd', 'Prompt') order by stage.position))
  from unnest(stage_ids, slugs) with ordinality stage(id, slug, position)
$$;

-- Starts a session that auto-approves its plan. Returns the stage it will
-- auto-approve, or the refusal. A refused creation leaves nothing behind.
create function pg_temp.auto_approved_stage(stage_ids uuid[]) returns text language plpgsql as $$
declare digest text; created uuid;
begin
  select revision.canonical_digest into digest from public.factory_definition_activations activation
  join public.factory_definition_revisions revision on revision.id = activation.revision_id
  where activation.workspace_id = pg_temp.fx(2) order by activation.activation_number desc limit 1;
  select session_id into strict created
  from public.create_session_command_once(pg_temp.fx(2), pg_temp.fx(3), gen_random_uuid(), repeat('a', 64),
    coalesce(digest, ''), 'Auto-approve', 'Prompt', 'codex', 'gpt-5.5', '{}'::uuid[],
    session_github_repository_id => pg_temp.fx(6), selected_pipeline_id => pg_temp.fx(4),
    selected_stage_ids => stage_ids, auto_approve_plan_stage => true);
  return (select auto_approve_plan_stage_id::text from public.sessions where id = created);
exception when sqlstate 'PT422' then
  return sqlerrm;
end;
$$;
create function pg_temp.no_plan_stage() returns text language sql immutable as $$
  select 'Select a plan stage to auto-approve.'
$$;

select is(pg_temp.auto_approved_stage(array[pg_temp.fx(11), pg_temp.fx(12)]), pg_temp.no_plan_stage(),
  'a pipeline that never had a plan stage has nothing to auto-approve');

-- The live pipeline, for workspaces without a published definition.
select pg_temp.save_pipeline(array[pg_temp.fx(11), pg_temp.fx(12)], array['plan', 'build']);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(11), pg_temp.fx(12)]), pg_temp.fx(11)::text,
  'the plan stage can be auto-approved');

select pg_temp.save_pipeline(array[pg_temp.fx(11), pg_temp.fx(12)], array['spec', 'build']);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(11), pg_temp.fx(12)]), pg_temp.fx(11)::text,
  'the plan stage can still be auto-approved after its slug is renamed');
select pg_temp.save_pipeline(array[pg_temp.fx(11), pg_temp.fx(12)], array['design', 'build']);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(11), pg_temp.fx(12)]), pg_temp.fx(11)::text,
  'a second rename keeps it');
select pg_temp.save_pipeline(array[pg_temp.fx(12), pg_temp.fx(11)], array['build', 'design']);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(11), pg_temp.fx(12)]), pg_temp.fx(11)::text,
  'the renamed plan stage is found in any position');
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(12)]), pg_temp.no_plan_stage(),
  'a session without the renamed plan stage auto-approves nothing else');

-- Another stage takes the slug: it is the plan now, and the earlier one no longer is.
select pg_temp.save_pipeline(array[pg_temp.fx(11), pg_temp.fx(12)], array['plan', 'build']);
select pg_temp.save_pipeline(array[pg_temp.fx(11), pg_temp.fx(12)], array['build', 'plan']);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(11), pg_temp.fx(12)]), pg_temp.fx(12)::text,
  'the stage that takes the slug in the same save is the plan stage');
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(11)]), pg_temp.no_plan_stage(),
  'the stage that gave the slug away is not');
select pg_temp.save_pipeline(array[pg_temp.fx(11), pg_temp.fx(12)], array['build', 'spec']);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(11), pg_temp.fx(12)]), pg_temp.fx(12)::text,
  'the last stage with the slug is the plan stage after a rename');
select pg_temp.save_pipeline(array[pg_temp.fx(19), pg_temp.fx(11), pg_temp.fx(12)], array['plan', 'build', 'spec']);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(19), pg_temp.fx(11), pg_temp.fx(12)]), pg_temp.fx(19)::text,
  'a new stage with the slug replaces the renamed one');
select pg_temp.save_pipeline(array[pg_temp.fx(11), pg_temp.fx(12)], array['build', 'spec']);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(11), pg_temp.fx(12)]), pg_temp.no_plan_stage(),
  'archiving the plan stage does not make an earlier one the plan again');

-- Members of the factory read the record; nobody else does, and no browser role writes it.
select pg_temp.save_pipeline(array[pg_temp.fx(11), pg_temp.fx(19)], array['build', 'plan']);
select pg_temp.save_pipeline(array[pg_temp.fx(11), pg_temp.fx(19)], array['build', 'design']);
insert into auth.users(id, email) values (pg_temp.fx(90), 'renamed-plan-outsider@example.test');
create function pg_temp.visible_stage_ids(viewer uuid) returns uuid[] language plpgsql as $$
declare found_ids uuid[];
begin
  perform set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claim.sub', viewer::text, true);
  set local role authenticated;
  select array_agg(stage_id) into found_ids from public.renamed_plan_stages where pipeline_id = pg_temp.fx(4);
  reset role;
  perform set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claim.sub', '', true);
  return found_ids;
end;
$$;
select is(pg_temp.visible_stage_ids(pg_temp.fx(1)), array[pg_temp.fx(19)], 'a member reads the renamed plan stage');
select is(pg_temp.visible_stage_ids(pg_temp.fx(90)), null, 'an outsider does not');
select table_privs_are('public', 'renamed_plan_stages', 'authenticated', array['SELECT'], 'members cannot write the record');
select table_privs_are('public', 'renamed_plan_stages', 'anon', array[]::text[], 'anonymous callers have no access');

insert into public.workspaces(id, slug, name) values (pg_temp.fx(91), 'renamed-plan-other', 'Other workspace');
select throws_ok(format('update public.renamed_plan_stages set workspace_id = %L', pg_temp.fx(91)), '23514',
  'The renamed plan stage must belong to its pipeline and workspace', 'the record cannot name another workspace');

-- A published definition names its own stages, and its slugs change without touching the live rows.
select pg_temp.save_pipeline(array[pg_temp.fx(11), pg_temp.fx(12)], array['build', 'spec']);
select pg_temp.save_pipeline(array[pg_temp.fx(19), pg_temp.fx(11)], array['plan', 'build']);
select pg_temp.publish_definition(array[pg_temp.fx(19), pg_temp.fx(11)], array['spec', 'build']);
select is((select slug from public.pipeline_stages where id = pg_temp.fx(19)), 'plan', 'publishing leaves the live slug');
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(19), pg_temp.fx(11)]), pg_temp.fx(19)::text,
  'a first definition can rename the live plan stage');
select pg_temp.publish_definition(array[pg_temp.fx(19), pg_temp.fx(11)], array['design', 'build']);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(19), pg_temp.fx(11)]), pg_temp.fx(19)::text,
  'a later definition can rename it again');
select pg_temp.publish_definition(array[pg_temp.fx(19), pg_temp.fx(11)], array['build', 'plan']);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(19), pg_temp.fx(11)]), pg_temp.fx(11)::text,
  'the stage a definition gives the slug to is the plan stage');
select pg_temp.publish_definition(array[pg_temp.fx(19), pg_temp.fx(11)], array['build', 'spec']);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(19), pg_temp.fx(11)]), pg_temp.fx(11)::text,
  'and stays it when a definition renames that stage');
update public.pipeline_stages set slug = 'unused' where id = pg_temp.fx(19);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(19), pg_temp.fx(11)]), pg_temp.fx(11)::text,
  'a live row the factory no longer runs does not decide');
select pg_temp.publish_definition(array[pg_temp.fx(19)], array['build']);
select is(pg_temp.auto_approved_stage(array[pg_temp.fx(19)]), pg_temp.no_plan_stage(),
  'a definition without the plan stage has nothing to auto-approve');

select * from finish();
rollback;
