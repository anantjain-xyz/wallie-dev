-- Linear status names in the database must be matched as JavaScript's trim() and \s match them,
-- because the worker chooses the route in TypeScript. All fixtures roll back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- ECMA-262 WhiteSpace and LineTerminator.
create temp table js_space as
select code from unnest(array[9, 10, 11, 12, 13, 32, 160, 5760, 8232, 8233, 8239, 8287, 12288, 65279]
  || array(select generate_series(8192, 8202))) code;

-- Fix: 006770e3 (#1171)
-- Every character of the basic plane (surrogates cannot be stored) at the start, middle and end.
select is_empty($$
  select to_hex(code) as code_point, normalized from (
    select code, chr(code) as character, exists (select 1 from js_space where js_space.code = codes.code) as is_space,
      internal.normalize_linear_status_name(chr(code) || 'In' || chr(code) || chr(code) || 'QA' || chr(code)) as normalized
    from generate_series(1, 65535) codes(code) where code not between 55296 and 57343
  ) tried
  where normalized is distinct from case when is_space then 'in qa'
    else lower(character || 'In' || character || character || 'QA' || character) end
$$, 'a status name loses exactly the whitespace that JavaScript trims and collapses');

-- 240 spellings of the configured names: each word in random case, joined and padded by runs of
-- one to three JavaScript spaces; every fourth one also names no route.
create temp table spelling as
select slot, route.key as route, route.name, slot % 4 = 0 as unknown,
  padding.lead || string_agg(case when (slot + word.position) % 2 = 0 then upper(word.text) else lower(word.text) end,
    padding.gap order by word.position) || case when slot % 4 = 0 then padding.gap || 'x' else '' end
    || padding.tail as status_name
from generate_series(1, 240) slot
cross join lateral (
  select key, name from (
    select mapping.key, name, row_number() over (order by mapping.key, name) - 1 as n, count(*) over () as total
    from public.workspace_linear_routing config cross join jsonb_each(config.status_mappings) mapping
    cross join jsonb_array_elements_text(mapping.value) name
    where config.workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
  ) named where n = slot % total
) route
cross join lateral (
  select max(run) filter (where part = 1) as lead, max(run) filter (where part = 2) as gap, max(run) filter (where part = 3) as tail
  from (
    select part, string_agg(chr(code), '' order by pick) as run
    from generate_series(1, 3) part cross join generate_series(1, 3) pick
    cross join lateral (select code from js_space order by md5(format('%s/%s/%s/%s', slot, part, pick, code)) limit 1) chosen
    where pick <= 1 + (slot + part) % 3 group by part
  ) runs
) padding
cross join lateral regexp_split_to_table(route.name, ' ') with ordinality word(text, position)
group by slot, route.key, route.name, padding.lead, padding.gap, padding.tail;

insert into public.sessions(id, workspace_id, number, title, prompt_md, creator_member_id, pipeline_id, current_stage_id, linear_issue_id)
select '006770e3-0000-4000-8000-000000000001', stage.workspace_id, 97006001, 'Status fixture', 'Fixture.',
  'c1b2c3d4-0001-4000-8000-000000000001', stage.pipeline_id, stage.id, 'STATUS-1'
from public.pipeline_stages stage join public.pipelines pipeline on pipeline.id = stage.pipeline_id
where stage.workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001' and pipeline.is_default order by stage.position limit 1;
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
select session.id, session.workspace_id, stage.id from public.sessions session
join public.pipeline_stages stage on stage.pipeline_id = session.pipeline_id
where session.id = '006770e3-0000-4000-8000-000000000001' on conflict do nothing;

-- The route a status resolves to, with the names configured for one route optionally replaced, then
-- undone. The span is older than the session, so the first observation only records that route.
create function pg_temp.resolved_route(observed text, replaced_route text, configured text) returns text language plpgsql as $$
declare resolved text;
begin
  if configured is not null then
    update public.workspace_linear_routing
    set status_mappings = status_mappings || jsonb_build_object(replaced_route, jsonb_build_array(configured))
    where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001';
  end if;
  perform 1 from public.sessions session
  join public.workspace_linear_routing config on config.workspace_id = session.workspace_id
  cross join lateral public.apply_linear_session_transition(session.id, session.workspace_id, 'STATUS-1',
    session.updated_at, config.updated_at, 'span', session.created_at - interval '1 hour', 'state', now(), observed) applied
  where session.id = '006770e3-0000-4000-8000-000000000001';
  select routing_config ->> 'route' into resolved from internal.session_linear_transition_receipts
  where session_id = '006770e3-0000-4000-8000-000000000001';
  raise exception 'undo' using errcode = 'P0099';
exception when sqlstate 'P0099' then return resolved;
end;
$$;

-- Fix: 006770e3 (#1171)
select is_empty($$
  select name, encode(convert_to(status_name, 'UTF8'), 'escape') as spelled, route as expected, resolved
  from spelling cross join lateral pg_temp.resolved_route(status_name, null, null) resolved
  where resolved is distinct from case when not unknown then route end
$$, 'a Linear transition finds the configured route however JavaScript whitespace and case spell the name');

-- Fix: 006770e3 (#1171)
select is_empty($$
  select name, encode(convert_to(status_name, 'UTF8'), 'escape') as configured, route as expected, resolved
  from spelling cross join lateral pg_temp.resolved_route(name, route, status_name) resolved
  where resolved is distinct from case when not unknown then route end
$$, 'a name configured with other JavaScript whitespace or case still matches the plain name Linear sends');

select * from finish();
rollback;
