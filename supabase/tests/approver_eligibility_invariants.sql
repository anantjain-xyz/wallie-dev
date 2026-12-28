-- Who may be stored as a stage approver, checked for every kind of member. The race with member
-- removal is in command_race_invariants.sql.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

-- Every combination of workspace, kind, activity and role that the schema allows, plus an unknown ID.
insert into public.workspaces(id, slug, name) values (pg_temp.fx(7), 'approver-invariants-other', 'Other workspace');
create temp table candidate as
select pg_temp.fx(100 + row_number() over (order by home, kind, active, role)::integer) as id, home, kind, active, role
from unnest(array['same', 'other', 'nowhere']) home, unnest(array['human', 'system']) kind, unnest(array[true, false]) active,
  unnest(array['admin', 'member', 'agent']) role
where (kind = 'system') = (role = 'agent') and (home <> 'nowhere' or (kind = 'human' and active and role = 'member'));
insert into auth.users(id, email) select id, id || '@example.test' from candidate where kind = 'human' and home <> 'nowhere';
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active)
select id, case home when 'same' then pg_temp.fx(2) else pg_temp.fx(7) end, case when kind = 'human' then id end,
  kind::public.member_kind, role::public.member_role, active from candidate where home <> 'nowhere';
create temp view eligible as select id from candidate where home = 'same' and kind = 'human' and active
  union all select pg_temp.fx(3);

-- Fix: aa017b59 (#557)
do $$
declare shape record; everyone uuid[]; first uuid[]; second uuid[]; before jsonb; result jsonb; expected boolean; stored jsonb;
begin
  everyone := array(select id from candidate union all select pg_temp.fx(3));
  -- Each member alone on one stage, then generated groups spread over two stages.
  for shape in select n, n <= cardinality(everyone) as alone from generate_series(1, cardinality(everyone) + 150) n loop
    if shape.alone then
      first := array[everyone[shape.n]];
      second := '{}';
    else
      first := array(select id from unnest(everyone) id where pg_temp.pick(shape.n || 'first' || id, 12) < case when id in (select id from eligible) then 6 else 1 end);
      second := array(select id from unnest(everyone) id where pg_temp.pick(shape.n || 'second' || id, 12) < case when id in (select id from eligible) then 6 else 1 end);
    end if;
    expected := not exists (select 1 from unnest(first || second) id where id not in (select id from eligible));
    select jsonb_agg(approver_member_ids order by position) into before from public.pipeline_stages where pipeline_id = pg_temp.fx(4) and archived_at is null;
    result := public.rewrite_default_pipeline(pg_temp.fx(2), 'Generated', jsonb_build_array(
      jsonb_build_object('id', pg_temp.fx(11), 'slug', 'stage-1', 'name', 'One', 'approverMemberIds', first),
      jsonb_build_object('id', pg_temp.fx(12), 'slug', 'stage-2', 'name', 'Two', 'approverMemberIds', second)));
    select jsonb_agg(approver_member_ids order by position) into stored from public.pipeline_stages where pipeline_id = pg_temp.fx(4) and archived_at is null;
    insert into tried values (case when expected then 'eligible' else 'refused' end, shape.n::text);
    if (result ->> 'ok')::boolean is distinct from expected
      or result ->> 'error_code' is distinct from (case when not expected then 'unknown_approver_member_ids' end)
      or stored is distinct from (case when expected then jsonb_build_array(first, second) else before end) then
      insert into violation select 'approver', shape.n::text, string_agg(coalesce(format('%s %s %s', home,
        case when active then 'active' else 'inactive' end, kind), 'owner'), ', ') || case when expected then ' was refused' else ' was stored' end
      from unnest(first || second) used left join candidate on candidate.id = used;
    end if;
  end loop;
exception when others then
  insert into violation values ('approver', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation order by length(example), example$$,
  'a pipeline save stores exactly the given approvers when all are active human members of the workspace, and nothing otherwise');
select results_eq($$select rule, count(*) >= 10 from tried group by rule order by rule$$,
  $$values ('eligible', true), ('refused', true)$$, 'eligible and refused approver sets were both tried');

select * from finish();
rollback;
