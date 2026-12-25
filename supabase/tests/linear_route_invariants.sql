-- Rules for the Linear routes when the pipeline editor saves, checked over generated edits and
-- routes. The routes name a stage by slug, so only the two saves keep them valid.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.lri_id(slot integer) returns uuid language sql immutable as $$
  select ('11e1ba58-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
insert into public.workspaces(id, slug, name) values (pg_temp.lri_id(1), 'linear-route-invariants', 'Linear routes');
insert into auth.users(id, email) values (pg_temp.lri_id(3), 'linear-route-invariants@example.test');
insert into public.workspace_members(workspace_id, user_id, kind, role) values (pg_temp.lri_id(1), pg_temp.lri_id(3), 'human', 'owner');
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.lri_id(2), workspace_id, id, 'Routes', true
from public.factories where workspace_id = pg_temp.lri_id(1) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select pg_temp.lri_id(10 + slot), pg_temp.lri_id(2), pg_temp.lri_id(1), slot, 'stage-' || slot, 'Stage ' || slot, 'Prompt'
from generate_series(1, 4) slot;

-- Any subset of the known stages in any order, some renamed, in some edits to each other's slugs, some
-- archived ones restored, plus new ones.
-- The choices follow the slug, because a new stage gets a random id.
create function pg_temp.generated_edit(seed text) returns jsonb language sql as $$
  with existing as (
    select id, case when pg_temp.pick(seed || 'swap', 4) = 0 then coalesce(lead(slug) over (order by slug), min(slug) over ())
        when pg_temp.pick(seed || slug || 'rename', 4) = 0 then 'renamed-' || md5(seed || slug) else slug end as slug
    from public.pipeline_stages where pipeline_id = pg_temp.lri_id(2)
      and pg_temp.pick(seed || slug || 'keep', 100) < case when archived_at is null then 60 else 25 end
  ), submitted as (
    select id, slug from existing
    union all
    select null, 'new-' || md5(seed || slot) from generate_series(1, greatest(pg_temp.pick(seed || 'added', 3),
      case when exists (select 1 from existing) then 0 else 1 end)) slot
  )
  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', id, 'slug', slug, 'name', slug, 'promptTemplateMd', 'Prompt'))
    order by md5(seed || slug)) from submitted
$$;
-- A route is unset, an active stage, an archived stage, or a slug no stage has.
create function pg_temp.generated_route(seed text, may_be_null boolean) returns text language sql as $$
  select case pg_temp.pick(seed || 'kind', 6)
    when 0 then case when may_be_null then null else 'gone' end
    when 1 then case when may_be_null then null else 'gone' end
    when 2 then 'gone'
    else coalesce((select slug from public.pipeline_stages where pipeline_id = pg_temp.lri_id(2)
      and (archived_at is null or pg_temp.pick(seed || 'kind', 6) = 3) order by md5(seed || slug) limit 1), 'gone') end
$$;

-- "follows" is the slug the stage named before has after the save, when that stage is still active.
create temp table saved_route(edit integer, route text, before text, after text, active boolean, follows text);
-- A route choice that a person saves after each pipeline save.
create temp table chosen_route(edit integer, rework text, land text, all_active boolean, any_archived boolean, answer text);
do $$
declare edit integer; result jsonb; before public.factory_linear_stage_routing; after public.factory_linear_stage_routing;
  choice chosen_route; stage_ids jsonb;
begin
  for edit in 1..80 loop
    update public.factory_linear_stage_routing set rework_stage_slug = pg_temp.generated_route('rework' || edit, false),
      land_stage_slug = pg_temp.generated_route('land' || edit, true)
    where workspace_id = pg_temp.lri_id(1) returning * into strict before;
    select jsonb_object_agg(slug, id) into stage_ids from public.pipeline_stages where pipeline_id = pg_temp.lri_id(2);
    result := public.rewrite_default_pipeline_with_approval_policy(pg_temp.lri_id(1), 'Edit ' || edit, pg_temp.generated_edit('edit' || edit));
    if result->>'ok' is distinct from 'true' then raise exception 'Edit % was refused: %', edit, result; end if;
    select * into strict after from public.factory_linear_stage_routing where workspace_id = pg_temp.lri_id(1);
    insert into saved_route
    select edit, route.*, exists (select 1 from public.pipeline_stages stage
        where stage.pipeline_id = pg_temp.lri_id(2) and stage.archived_at is null and stage.slug = route.after),
      (select stage.slug from public.pipeline_stages stage
        where stage.id = (stage_ids ->> route.before)::uuid and stage.archived_at is null)
    from (values ('rework', before.rework_stage_slug, after.rework_stage_slug),
      ('land', before.land_stage_slug, after.land_stage_slug)) route(name, before, after);

    choice := row(edit, pg_temp.generated_route('chosen rework' || edit, false), pg_temp.generated_route('chosen land' || edit, true), null, null, 'saved');
    select coalesce(bool_and(coalesce(stage.archived_at is null and stage.id is not null, false)), false), coalesce(bool_or(stage.archived_at is not null), false)
    into choice.all_active, choice.any_archived
    from unnest(array[choice.rework, choice.land]) wanted(slug)
    left join public.pipeline_stages stage on stage.pipeline_id = pg_temp.lri_id(2) and stage.slug = wanted.slug
    where wanted.slug is not null;
    begin
      perform public.save_factory_linear_stage_routing(pg_temp.lri_id(1), before.factory_id, pg_temp.lri_id(3), choice.rework, choice.land);
    exception when others then choice.answer := 'refused ' || sqlstate;
    end;
    insert into chosen_route select choice.*;
  end loop;
end;
$$;

-- Fix: 11e1ba58 (#369)
select is_empty($$select edit, route, before, after from saved_route where after is not null and not active$$,
  'after a default pipeline save, every Linear route that is set names an active stage');
-- Fix: 11e1ba58 (#369)
select is_empty($$select * from chosen_route where answer is distinct from case when all_active then 'saved' else 'refused PT422' end$$,
  'a choice of Linear routes is saved exactly when every stage it names is active');
-- Fix: a1a100fd (#382)
select is_empty($$select edit, route, before, after from saved_route
  where (before is null or follows is not null) and after is distinct from follows$$,
  'a default pipeline save keeps an unset Linear route unset and a route to a surviving stage on that stage');
select ok((select count(*) filter (where before is null) >= 15 and count(*) filter (where follows = before) >= 10
    and count(*) filter (where follows like 'renamed-%' and follows <> before) >= 5
    and count(*) filter (where follows not like 'renamed-%' and follows <> before) >= 5
    and count(*) filter (where route = 'rework' and follows is null) >= 15
    and count(*) filter (where route = 'land' and follows is null and before is not null) >= 15 from saved_route),
  'the generated saves cover unset, surviving, renamed, swapped and lost routes');
select ok((select count(*) filter (where all_active) >= 10 and count(*) filter (where any_archived) >= 10
    and count(*) filter (where not all_active and not any_archived) >= 10 from chosen_route),
  'the generated choices name active, archived and unknown stages');

select * from finish();
rollback;
