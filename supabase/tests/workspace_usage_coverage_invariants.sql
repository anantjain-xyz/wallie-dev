-- What workspace usage totals say about runs that reported no usage. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.wuc_id(slot integer) returns uuid language sql immutable as $$
  select ('d48bd775-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values (pg_temp.wuc_id(1), 'usage-coverage@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.wuc_id(2), 'usage-coverage-invariants', 'Usage coverage');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.wuc_id(3), pg_temp.wuc_id(2), pg_temp.wuc_id(1), 'human', 'owner');
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.wuc_id(4), workspace_id, id, 'Usage', true from public.factories where workspace_id = pg_temp.wuc_id(2) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
values (pg_temp.wuc_id(5), pg_temp.wuc_id(4), pg_temp.wuc_id(2), 1, 'only', 'Only', 'Prompt');
select set_config('request.jwt.claim.role', 'service_role', true);
select from public.create_session_with_first_job(pg_temp.wuc_id(2), pg_temp.wuc_id(3),
  'Usage', 'Generated', 'codex', 'gpt-5.5', selected_pipeline_id => pg_temp.wuc_id(4));
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.wuc_id(1), 'role', 'authenticated')::text, true);
create temp table violation(example text, problem text);
create temp table first_run as select * from public.agent_runs where workspace_id = pg_temp.wuc_id(2);

create function pg_temp.usage_shown() returns jsonb language sql security invoker set role = authenticated as $$
  select to_jsonb(usage) from public.get_workspace_usage(pg_temp.wuc_id(2)) usage
$$;

-- Fix: d48bd775 (#601)
do $$
declare tokens text[]; costs text[]; shown jsonb; expected jsonb;
begin
  -- Every set of one to three runs, by whether each measured, estimated or never reported its usage.
  for tokens, costs in
    with sets as (
      select array_remove(array[a, b, c], null) as provenance
      from unnest(array['measured', 'estimated', 'unavailable']) a,
        unnest(array[null, 'measured', 'estimated', 'unavailable']) b,
        unnest(array[null, 'measured', 'estimated', 'unavailable']) c
      where a <= coalesce(b, a) and coalesce(b, 'zzz') <= coalesce(c, 'zzz') and (b is not null or c is null)
    )
    select t.provenance, k.provenance from sets t join sets k on cardinality(t.provenance) = cardinality(k.provenance)
  loop
    delete from public.agent_runs where workspace_id = pg_temp.wuc_id(2);
    set local session_replication_role = replica;
    insert into public.agent_runs(workspace_id, session_id, agent_id, agent_prompt_revision_id, run_type, model_provider, model_name,
      status, started_at, input_tokens, output_tokens, token_provenance, total_cost_usd, cost_provenance)
    select run.workspace_id, run.session_id, run.agent_id, run.agent_prompt_revision_id, 'project', 'codex', 'gpt-5.5', 'success', now(),
      case when tokens[n] <> 'unavailable' then n * 10 end, case when tokens[n] <> 'unavailable' then n * 100 end, tokens[n],
      case when costs[n] <> 'unavailable' then n * 0.5 end, costs[n]
    from generate_subscripts(tokens, 1) n, first_run run;
    set local session_replication_role = origin;
    shown := pg_temp.usage_shown();
    -- sum() is null when no run reported a value, which is the rule under test.
    select jsonb_build_object(
      'total_input_tokens', sum(n * 10) filter (where tokens[n] <> 'unavailable'),
      'total_output_tokens', sum(n * 100) filter (where tokens[n] <> 'unavailable'),
      'total_cost_usd', sum(n * 0.5) filter (where costs[n] <> 'unavailable'),
      'tokens_unavailable', 'unavailable' = any(tokens), 'cost_unavailable', 'unavailable' = any(costs))
    into expected from generate_subscripts(tokens, 1) n;
    if not coalesce(shown @> expected, false) then
      insert into violation values (tokens::text || ' tokens, ' || costs::text || ' cost', shown::text || ' instead of ' || expected::text);
    end if;
  end loop;
exception when others then
  insert into violation values ('setup', sqlerrm);
end;
$$;
select is_empty('select * from violation',
  'with at least one run, a usage total is missing exactly when no run reported it, and is flagged when any run did not');

select * from finish();
rollback;
