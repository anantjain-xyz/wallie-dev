-- Rules for what the session detail and usage read models report. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.srm_id(slot integer) returns uuid language sql immutable as $$
  select ('4484a772-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
insert into auth.users(id, email) values (pg_temp.srm_id(1), 'read-model-viewer@example.test'), (pg_temp.srm_id(2), 'read-model-creator@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.srm_id(3), 'read-model-invariants', 'Read model invariants');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.srm_id(4), pg_temp.srm_id(3), pg_temp.srm_id(1), 'human', 'owner'),
  (pg_temp.srm_id(5), pg_temp.srm_id(3), pg_temp.srm_id(2), 'human', 'member');
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.srm_id(6), workspace_id, id, 'Read model', true from public.factories where workspace_id = pg_temp.srm_id(3) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
values (pg_temp.srm_id(7), pg_temp.srm_id(6), pg_temp.srm_id(3), 1, 'only', 'Only', 'Prompt');
create temp table created as select * from public.create_session_with_first_job(pg_temp.srm_id(3), pg_temp.srm_id(5),
  'Read model', 'Generated', 'codex', 'gpt-5.5', selected_pipeline_id => pg_temp.srm_id(6));
create temp table violation(rule text, example text, problem text);
grant select on created to authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.srm_id(1), 'role', 'authenticated')::text, true);

create function pg_temp.creator_shown() returns text language sql security invoker set role = authenticated as $$
  select public.get_session_detail_page('read-model-invariants', (select number::integer from public.sessions where id = (select session_id from created)))
    ->> 'creatorDisplayName'
$$;

-- Fix: 4484a772 (#324)
do $$
declare shape record; expected text; shown text;
begin
  for shape in select full_name, username, email from unnest(array[null, '', '  ', 'Ada Lovelace', ' Ada ']) full_name,
    unnest(array[null, '', ' ', 'ada']) username, unnest(array[null, '', 'ada@example.test']) email loop
    update public.workspace_members member
    set full_name = shape.full_name, username = shape.username, email = shape.email where id = pg_temp.srm_id(5);
    select btrim(known) into expected from unnest(array[shape.full_name, shape.username, shape.email]) with ordinality names(known, rank)
    where btrim(known) <> '' order by rank limit 1;
    shown := pg_temp.creator_shown();
    if shown is distinct from coalesce(expected, 'Unknown member') then
      insert into violation values ('creator', shape::text, 'shown as ' || coalesce(shown, 'null'));
    end if;
  end loop;
exception when others then
  insert into violation values ('creator', shape::text, sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'creator'$$,
  'a session creator with any name, username or email is shown by it, never as an unknown member');

create function pg_temp.usage_shown() returns jsonb language sql security invoker set role = authenticated as $$
  select to_jsonb(usage) from public.get_workspace_usage(pg_temp.srm_id(3)) usage
$$;

-- Fix: 49886dd6 (#249)
do $$
declare size integer; previous integer := 0; shown jsonb; expected jsonb;
begin
  create temp table first_run as select * from public.agent_runs where workspace_id = pg_temp.srm_id(3);
  delete from public.agent_runs where workspace_id = pg_temp.srm_id(3);
  -- PostgREST returns at most 1,000 rows, so sizes sit on both sides of that.
  foreach size in array array[0, 1, 17, 999, 1000, 1001, 2600] loop
    set local session_replication_role = replica;
    insert into public.agent_runs(workspace_id, session_id, agent_id, agent_prompt_revision_id, run_type, model_provider,
      model_name, status, started_at, input_tokens, output_tokens, token_provenance, total_cost_usd, cost_provenance)
    select run.workspace_id, run.session_id, run.agent_id, run.agent_prompt_revision_id, 'project', 'codex', 'gpt-5.5',
      (array['success', 'error', 'canceled'])[1 + pg_temp.pick('status' || n, 3)]::public.agent_run_status, now(),
      1 + pg_temp.pick('in' || n, 100000), 1 + pg_temp.pick('out' || n, 100000), 'measured',
      (1 + pg_temp.pick('cost' || n, 100000)) / 10000.0, 'measured'
    from generate_series(previous + 1, size) n, first_run run;
    set local session_replication_role = origin;
    previous := size;
    shown := pg_temp.usage_shown();
    select jsonb_build_object('total_runs', size, 'total_input_tokens', coalesce(sum(1 + pg_temp.pick('in' || n, 100000)), 0),
      'total_output_tokens', coalesce(sum(1 + pg_temp.pick('out' || n, 100000)), 0),
      'total_cost_usd', coalesce(sum((1 + pg_temp.pick('cost' || n, 100000)) / 10000.0), 0)) into expected from generate_series(1, size) n;
    if not coalesce(shown @> expected, false) then
      insert into violation values ('usage', size || ' runs', coalesce(shown::text, 'nothing') || ' instead of ' || expected::text);
    end if;
  end loop;
exception when others then
  insert into violation values ('usage', size::text, sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'usage'$$,
  'workspace usage totals equal the sum over every run, however many runs there are');

select * from finish();
rollback;
