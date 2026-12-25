-- A routing_target edit replaces the configuration of one granted routing rule, and nothing else.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.route_id(slot integer) returns text language sql immutable as $$
  select '12200000-0000-4000-8000-' || lpad(slot::text, 12, '0')
$$;
-- The parser requires every field but the scorer revision.
create function pg_temp.configuration(slot integer, with_scorer boolean) returns jsonb language sql immutable as $$
  select jsonb_build_object('agentId', pg_temp.route_id(1), 'definitionRevisionId', pg_temp.route_id(100 + slot),
      'experimentId', pg_temp.route_id(200 + slot), 'qualificationId', pg_temp.route_id(300 + slot),
      'modelKey', 'model-' || slot, 'harness', 'harness-' || slot, 'workerRuntime', 'runtime-' || slot)
    || case when with_scorer then jsonb_build_object('scorerRevisionId', pg_temp.route_id(400 + slot)) else '{}' end
$$;
create function pg_temp.base_definition() returns jsonb language sql immutable as $$
  select jsonb_build_object('stages', '[]'::jsonb, 'modelRouting', jsonb_build_object('rules', jsonb_agg(jsonb_build_object(
    'id', pg_temp.route_id(10 + slot), 'configuration', pg_temp.configuration(slot, slot = 2)) order by slot)))
  from generate_series(1, 3) slot
$$;
-- Rules 1 and 2 are granted; rule 3 is not.
create function pg_temp.apply_edits(edits jsonb) returns text language plpgsql as $$
begin
  return internal.apply_factory_improvement_edits(null, null, pg_temp.base_definition(),
    jsonb_build_object('routingRuleIds', jsonb_build_array(pg_temp.route_id(11), pg_temp.route_id(12))), edits, null)::text;
exception when others then return sqlstate;
end;
$$;
create function pg_temp.route_edit(rule integer, target jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('kind', 'routing_target', 'ruleId', pg_temp.route_id(10 + rule),
    'from', pg_temp.configuration(rule, rule = 2), 'to', target)
$$;

select is_empty($$
  select rule, with_scorer, answer
  from generate_series(1, 2) rule cross join unnest(array[false, true]) with_scorer
  cross join lateral (select pg_temp.configuration(9, with_scorer) as target) wanted
  cross join lateral pg_temp.apply_edits(jsonb_build_array(pg_temp.route_edit(rule, target))) answer
  where answer is distinct from jsonb_set(pg_temp.base_definition(),
    array['modelRouting', 'rules', (rule - 1)::text, 'configuration'], target)::text
$$, 'a routing edit replaces the configuration of its rule, with or without a scorer revision');

select is_empty($$
  select name, answer
  from (values
    ('an unknown field', pg_temp.route_edit(1, pg_temp.configuration(9, true) || '{"region":"us"}')),
    ('another agent', pg_temp.route_edit(1, pg_temp.configuration(9, true) || jsonb_build_object('agentId', pg_temp.route_id(2)))),
    ('a value that is not text', pg_temp.route_edit(1, pg_temp.configuration(9, true) || '{"modelKey":1}')),
    ('a target that is not an object', pg_temp.route_edit(1, '"model-9"')),
    ('an unchanged target', pg_temp.route_edit(1, pg_temp.configuration(1, false))),
    ('a stale source', pg_temp.route_edit(1, pg_temp.configuration(9, true)) || jsonb_build_object('from', pg_temp.configuration(8, false))),
    ('a rule outside the grant', pg_temp.route_edit(3, pg_temp.configuration(9, true)))
  ) invalid(name, edit)
  cross join lateral pg_temp.apply_edits(jsonb_build_array(edit)) answer
  where answer is distinct from 'PT422'
  union all
  select 'without ' || field, answer
  from unnest(array['definitionRevisionId', 'experimentId', 'qualificationId', 'modelKey', 'harness', 'workerRuntime']) field
  cross join lateral pg_temp.apply_edits(jsonb_build_array(pg_temp.route_edit(1, pg_temp.configuration(9, true) - field))) answer
  where answer is distinct from 'PT422'
$$, 'an invalid routing edit is refused as invalid, never as a server error');

select * from finish();
rollback;
