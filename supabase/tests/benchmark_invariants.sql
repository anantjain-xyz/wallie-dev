-- Rules for benchmark trials, suites, comparisons and prices, checked over generated inputs.
-- Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
-- Every job reads this row. Taking it first keeps files that run side by side from deadlocking.
do $$ begin perform from internal.git_continuity_release_control where singleton for share; end $$;

create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
create function pg_temp.bench_id(slot integer) returns uuid language sql immutable as $$
  select ('c0211e3f-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

insert into auth.users(id, email) values (pg_temp.bench_id(1), 'benchmark-invariants@example.test');
insert into public.workspaces(id, slug, name)
values (pg_temp.bench_id(11), 'benchmark-invariants', 'Benchmark invariants');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.bench_id(21), pg_temp.bench_id(11), pg_temp.bench_id(1), 'human', 'owner');

create temp table live_scope as
select workspace_id, id as factory_id, pg_temp.bench_id(1) as owner_id
from public.factories where workspace_id = pg_temp.bench_id(11) and is_default;

insert into public.pipelines(id, workspace_id, factory_id, name)
select pg_temp.bench_id(40), workspace_id, factory_id, 'Live replay pipeline' from live_scope;
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, prompt_template_md)
values (pg_temp.bench_id(41), pg_temp.bench_id(11), pg_temp.bench_id(40), 1, 'review', 'Review', 'Review the task.');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.bench_id(35), pg_temp.bench_id(11), 73211001, 'https://example.test/install', 7350,
  'Organization', 'Live fixture', '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name,
  private, html_url, default_branch)
select pg_temp.bench_id(42), workspace_id, factory_id, pg_temp.bench_id(35), 73211002,
  'live-fixture', 'fixture/live', true, 'https://example.test/fixture', 'main' from live_scope;
with definition as (
  select scope.*, jsonb_build_object(
    'schemaVersion', 1, 'kind', 'serial', 'pipelineId', pg_temp.bench_id(40), 'repositoryId', pg_temp.bench_id(42),
    'sandboxProvider', 'vercel', 'agent', jsonb_build_object(
      'provider','codex','model','gpt-4.1-2025-04-14','concurrencyLimit',2),
    'stages', jsonb_build_array(jsonb_build_object('id', pg_temp.bench_id(41), 'slug','review'))
  )::text as body from live_scope scope
)
insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json,
  canonical_digest, created_by)
select pg_temp.bench_id(43), workspace_id, factory_id, 1, body,
  encode(sha256(convert_to(body, 'UTF8')), 'hex'), owner_id from definition;

-- The source session finished its run and was approved.
insert into public.sessions(id, workspace_id, factory_id, number, title, pipeline_id, current_stage_id,
  factory_definition_provenance, factory_definition_revision_id, phase_status)
select pg_temp.bench_id(44), workspace_id, factory_id, 1, 'Synthetic replay source', pg_temp.bench_id(40),
  pg_temp.bench_id(41), 'pinned', pg_temp.bench_id(43), 'approved' from live_scope;
insert into public.agent_jobs(id, workspace_id, session_id, stage_id, stage_slug, trigger_type, status, attempt_count, finished_at)
values (pg_temp.bench_id(45), pg_temp.bench_id(11), pg_temp.bench_id(44), pg_temp.bench_id(41),
  'review', 'manual_run', 'success', 1, clock_timestamp());
insert into public.agent_runs(id, workspace_id, session_id, agent_job_id, stage_id, stage_slug, run_type,
  model_provider, model_name, status, attempt_count, finished_at)
values (pg_temp.bench_id(46), pg_temp.bench_id(11), pg_temp.bench_id(44), pg_temp.bench_id(45), pg_temp.bench_id(41),
  'review', 'project', 'codex', 'gpt-4.1-2025-04-14', 'success', 1, clock_timestamp());
create temp table live_task as
select revision.* from live_scope scope
cross join lateral public.create_factory_benchmark_task(scope.workspace_id, scope.factory_id, scope.owner_id,
  pg_temp.bench_id(46), 'Synthetic live replay', 'Keep the frozen acceptance criteria.', '{}', 'eligible') revision;
insert into public.factory_benchmark_task_inputs(task_id, workspace_id, factory_id, source_run_id, source_session_id,
  source_job_id, source_attempt_count, definition_revision_id, repository_id, checkout_sha)
select task_id, workspace_id, factory_id, pg_temp.bench_id(46), pg_temp.bench_id(44), pg_temp.bench_id(45), 1,
  pg_temp.bench_id(43), pg_temp.bench_id(42), repeat('a', 40) from live_task;
create temp table live_suite as
select suite.* from live_scope scope cross join live_task task
cross join lateral public.save_factory_benchmark_suite_revision(scope.workspace_id, scope.factory_id,
  scope.owner_id, 'Live replay suite', 'regression', p_task_revision_ids => array[task.id]) suite;
create temp table live_policy as
select policy.* from live_scope scope
cross join lateral public.publish_factory_benchmark_replay_policy(scope.workspace_id, scope.factory_id,
  scope.owner_id, 'blocked') policy;

insert into public.workspace_vercel_sandbox_connections(workspace_id, connection_revision, encrypted_token, team_id, project_id)
values (pg_temp.bench_id(11), pg_temp.bench_id(50), 'synthetic-encrypted-token', 'team_live', 'prj_live');
insert into public.sandbox_capability_checks(id, workspace_id, github_repository_id, agent_provider, agent_model,
  sandbox_provider, sandbox_id, sandbox_connection_revision, sandbox_vercel_team_id, sandbox_vercel_project_id, status, capabilities)
select pg_temp.bench_id(config.slot), pg_temp.bench_id(11), pg_temp.bench_id(42), config.harness, config.model,
  'vercel', 'sbx_live_capability', pg_temp.bench_id(50), 'team_live', 'prj_live', 'success',
  (select jsonb_object_agg(key, jsonb_build_object('ok', true, 'detail', config.cli))
    from unnest(array['agentCli','git','node','packageManager','playwrightPackage','chromium',
      'screenshotSmoke','codexExternalSandbox']) capability(key))
from (values (51, 'codex', 'gpt-4.1-2025-04-14', 'codex-cli 0.88.0'),
  (52, 'opencode', 'openai/gpt-4.1-2025-04-14', '1.2.27')) config(slot, harness, model, cli);

create temp table live_connection as
select public.configure_factory_benchmark_inference_connection(scope.workspace_id, scope.factory_id, scope.owner_id,
  'synthetic-encrypted-key', jsonb_build_object(
    'image', 'vcr.vercel.com/example/managed@sha256:' || repeat('d', 64),
    'codex', jsonb_build_object('cliVersion','0.88.0','cliDigest',repeat('c',64)),
    'opencode', jsonb_build_object('cliVersion','1.2.27','cliDigest',repeat('e',64)))) as receipt
from live_scope scope;

create temp table recorded_policy as
select policy.* from live_scope scope
cross join lateral public.publish_factory_benchmark_replay_fixture(scope.workspace_id, scope.factory_id, scope.owner_id,
  'tool_read', repeat('f', 64), '{"answer":"frozen"}') fixture
cross join live_policy blocked
cross join lateral public.publish_factory_benchmark_replay_policy(scope.workspace_id, scope.factory_id, scope.owner_id,
  'recorded_fixtures', blocked.id, array[fixture.id]) policy;

-- Trials that end in every way a worker can end them, with any diagnostic text, before or after their stored deadline.
create temp table trial_case as
select slot, bench.running, (array['deadline', 'stalled', 'failed', 'late start'])[1 + slot % 4] as ending,
  pg_temp.pick('overdue' || slot, 2) = 0 as overdue, kind,
  case kind when 0 then 'The provider answered with status 500.' when 1 then null when 2 then 'The provider timed out after 50ms.'
    when 3 then 'The attempt reached a deadline.'
    -- Workers released before the typed error report their own deadline with exactly these sentences.
    when 4 then format('Worker attempt exceeded its %sms deadline.', 1 + pg_temp.pick('ms' || slot, 1800000))
    when 5 then (array['Worker attempt deadline expired before dispatch.', 'Worker attempt deadline expired before execution.',
      'Benchmark attempt deadline expired.', 'The live benchmark deadline expired.'])[1 + pg_temp.pick('sentence' || slot, 4)]
    when 6 then format('Worker attempt exceeded its %sms deadline. Sandbox disconnected.', 1 + pg_temp.pick('ms' || slot, 1800000))
    else 'Provider said: Benchmark attempt deadline expired.' end as message
from generate_series(1, 192) slot
cross join lateral (select pg_temp.pick('running' || slot, 2) = 0 and slot % 4 <> 3 as running, (slot / 4) % 8 as kind) bench;
create temp table trial_end(slot integer, status text, failure_code text);
do $$
declare item record; trial public.factory_benchmark_trials; bound_run uuid;
begin
  for item in select * from trial_case loop
    begin
      select saved.* into strict trial from live_scope scope cross join live_task task cross join recorded_policy policy
      cross join lateral public.admit_factory_benchmark_trial(scope.workspace_id, scope.factory_id, scope.owner_id,
        pg_temp.bench_id(100), task.id, policy.id, policy.policy_digest, repeat('f', 64), pg_temp.bench_id(50)) saved;
      update public.agent_jobs set status = 'started', attempt_count = 1, started_at = now() where id = trial.job_id;
      if item.running then
        bound_run := (public.start_factory_benchmark_trial(trial.job_id, 1, clock_timestamp() + interval '1 minute')).run_id;
        if bound_run is null then raise exception 'The fixture trial did not start.'; end if;
        if item.overdue then
          update public.factory_benchmark_trials set deadline_at = now() - interval '1 second' where id = trial.id;
        end if;
      else
        bound_run := null;
      end if;
      case item.ending
        when 'deadline' then perform public.fail_deadline_session_job_attempt(trial.job_id, 1, item.message, bound_run);
        when 'stalled' then perform public.fail_stalled_session_job_attempt(trial.job_id, 1, item.message, false, 0, bound_run);
        when 'failed' then perform public.fail_session_job_attempt(trial.job_id, 1, item.message, false, 0, bound_run);
        else perform public.start_factory_benchmark_trial(trial.job_id, 1, clock_timestamp() - interval '1 second');
      end case;
      select * into strict trial from public.factory_benchmark_trials where id = trial.id;
      raise exception 'undo' using errcode = 'ZZ001';
    exception when sqlstate 'ZZ001' then null;
    end;
    insert into trial_end values (item.slot, trial.status, trial.failure_code);
  end loop;
end;
$$;
-- Fix: c0211e3f (#732)
select is((select format('%s trials, such as %s', count(*), min(format('a %s trial ended as %s with "%s": %s %s', case when running then 'running' else 'claimed' end,
    ending, message, status, failure_code))) from trial_case join trial_end using (slot)
  where (status, failure_code) is distinct from ('error', case when ending in ('deadline', 'late start') or kind in (4, 5) then 'deadline_elapsed' else 'attempt_lost' end)
  having count(*) > 0), null,
  'a trial is recorded as past its deadline exactly when a worker or the start reported that, whatever else failed it');

-- Suites chosen by tags. A preview shows tasks, then tasks are added, retagged or edited, then the suite is saved.
insert into public.agent_runs(id, workspace_id, session_id, stage_id, stage_slug, run_type, model_provider, model_name, status, attempt_count, finished_at)
select pg_temp.bench_id(60 + key), pg_temp.bench_id(11), pg_temp.bench_id(44), pg_temp.bench_id(41), 'review', 'project', 'codex', 'gpt-4.1-2025-04-14', 'success', 1, now()
from generate_series(1, 6) key;
create temp table shelf(key integer primary key, task_id uuid, revision_id uuid, tags text[]);
create function pg_temp.put_task(p_key integer, p_tags text[]) returns void language plpgsql as $$
declare old shelf; saved public.factory_benchmark_task_revisions;
begin
  select * into old from shelf where key = p_key;
  if found then
    select revision.* into saved from live_scope scope cross join lateral public.save_factory_benchmark_task_revision(scope.workspace_id, scope.factory_id,
      scope.owner_id, old.task_id, old.revision_id, 'Task ' || p_key, 'Keep the criteria.', p_tags, 'eligible') revision;
    update shelf set revision_id = saved.id, tags = p_tags where key = p_key;
  else
    select revision.* into saved from live_scope scope cross join lateral public.create_factory_benchmark_task(scope.workspace_id, scope.factory_id,
      scope.owner_id, pg_temp.bench_id(60 + p_key), 'Task ' || p_key, 'Keep the criteria.', p_tags, 'eligible') revision;
    insert into shelf values (p_key, saved.task_id, saved.id, p_tags);
  end if;
end;
$$;
create function pg_temp.some_tags(seed text) returns text[] language sql immutable as $$
  select coalesce(array_agg(tag order by tag), '{}') from unnest(array['api', 'slow', 'ui']) tag where pg_temp.pick(seed || tag, 2) = 0
$$;
create function pg_temp.tagged(p_tags text[]) returns uuid[] language sql stable as $$
  select array(select revision_id from shelf where not exists (select 1 from unnest(p_tags) tag where tag <> all(tags)) order by revision_id)
$$;
create temp table curation(example integer, by_tags boolean, allowed boolean, shown uuid[], matching uuid[], refusal text, members uuid[], revisions_added bigint);
do $$
declare example integer; asked text[]; shown uuid[]; matching uuid[]; allowed boolean; by_tags boolean; refusal text; members uuid[]; suite uuid; added bigint;
begin
  for example in 1..160 loop
    begin
      for key in 1..pg_temp.pick(example || 'tasks', 5) loop perform pg_temp.put_task(key, pg_temp.some_tags(example || 'task' || key)); end loop;
      by_tags := example % 5 <> 0;
      asked := case when example % 8 = 1 then array['unused'] else array[(array['api', 'slow', 'ui'])[1 + pg_temp.pick(example || 'asked', 3)]] end;
      -- The preview lists the tasks in any order.
      shown := array(select id from unnest(case when by_tags then pg_temp.tagged(asked)
        else array(select revision_id from shelf where pg_temp.pick(example || 'picked' || key, 3) = 0) end) id order by md5(example || id::text));
      for change in 1..pg_temp.pick(example || 'changes', 3) loop
        perform pg_temp.put_task(1 + pg_temp.pick(example || 'changed' || change, 6), pg_temp.some_tags(example || 'new' || change));
      end loop;
      matching := case when by_tags then pg_temp.tagged(asked) else array(select id from unnest(shown) id order by id) end;
      allowed := (array[null, false, true])[1 + pg_temp.pick(example || 'allowed', 3)];
      refusal := null; suite := null;
      begin
        select revision.id into strict suite from live_scope scope cross join lateral public.curate_factory_benchmark_suite(scope.workspace_id, scope.factory_id,
          scope.owner_id, 'Suite', 'regression', p_task_revision_ids => case when not by_tags then shown end,
          p_selection_tags => case when by_tags then asked end, p_preview_task_revision_ids => case when by_tags then shown end, p_allow_empty => allowed) revision;
      exception when sqlstate 'PT412' then refusal := 'changed'; when sqlstate 'PT428' then refusal := 'empty';
      end;
      members := array(select task_revision_id from public.factory_benchmark_suite_members where suite_revision_id = suite order by task_revision_id);
      select count(*) into added from public.factory_benchmark_suite_revisions revision join live_scope using (factory_id)
      where revision.id <> (select id from live_suite);
      raise exception 'undo' using errcode = 'ZZ001';
    exception when sqlstate 'ZZ001' then null;
    end;
    insert into curation values (example, by_tags, allowed, array(select id from unnest(shown) id order by id), matching, refusal, members, added);
  end loop;
end;
$$;
-- Fix: d74670cb (#825)
select is((select format('%s saves, such as %s', count(*), min(format('example %s: %s tasks shown, %s matching, %s with %s', example, cardinality(shown), cardinality(matching),
    coalesce(refusal, 'saved'), cardinality(members)))) from curation
  where by_tags and shown <> matching and (refusal is distinct from 'changed' or revisions_added > 0)
    or refusal = 'changed' and shown = matching or refusal is null and members <> shown having count(*) > 0), null,
  'a suite chosen by tags holds exactly the previewed task revisions, or is refused as changed and not saved');
-- Fix: d74670cb (#825)
select is((select format('%s saves, such as %s', count(*), min(format('example %s of %s tasks with empty suites allowed %s: %s', example, cardinality(matching), coalesce(allowed::text, 'not said'), coalesce(refusal, 'saved'))))
  from curation where shown = matching and (refusal = 'empty') is distinct from (nullif(cardinality(matching) = 0 and allowed is not true, false))
    or refusal = 'empty' and revisions_added > 0 having count(*) > 0), null,
  'a selection of no tasks is saved only if the caller explicitly allows an empty suite, and no other selection needs that');
select ok(count(*) filter (where by_tags and shown <> matching) > 15 and count(*) filter (where matching = '{}' and shown = '{}' and by_tags) > 10
  and count(*) filter (where matching = '{}' and not by_tags) > 3 and count(*) filter (where refusal is null and cardinality(members) > 1) > 5,
  'the generated suites include changed previews, empty selections and saved suites') from curation;

-- Comparisons whose toolchains are the expected ones, others, or not stated.
create temp table candidate as select qualification, digest from (values (51), (52)) checked(qualification)
cross join lateral (select null::text as digest) unknown;
do $$
begin
  begin
    perform public.freeze_factory_benchmark_experiment_axes(scope.workspace_id, scope.factory_id, scope.owner_id, pg_temp.bench_id(80), suite.id, policy.id,
      (select jsonb_agg(jsonb_build_object('definitionRevisionId', pg_temp.bench_id(43), 'qualificationId', pg_temp.bench_id(qualification), 'workerRuntime', 'workerd')) from candidate),
      1, 1, 60000) from live_scope scope cross join live_suite suite cross join live_policy policy;
    update candidate set digest = frozen.toolchain_digest from public.factory_benchmark_experiment_candidates frozen
    where frozen.experiment_id = pg_temp.bench_id(80) and frozen.qualification_id = pg_temp.bench_id(qualification);
  end;
end;
$$;
create temp table freeze_case as
select row_number() over () as id, first_pin, second_pin, swapped from unnest(array['none', 'current', 'other', 'swapped', 'null', 'upper']) first_pin
cross join unnest(array['none', 'current', 'other', 'swapped', 'null', 'upper']) second_pin cross join unnest(array[true, false]) swapped;
create temp table frozen(id bigint, matches boolean, refusal text, experiments bigint, candidates bigint, trials bigint);
do $$
declare item record; choices jsonb; matches boolean; refusal text; report frozen;
begin
  for item in select * from freeze_case loop
    select jsonb_agg(jsonb_build_object('definitionRevisionId', pg_temp.bench_id(43), 'qualificationId', pg_temp.bench_id(qualification), 'workerRuntime', 'workerd')
        || case when pin = 'none' then '{}'::jsonb else jsonb_build_object('expectedToolchainDigest', expected) end
        order by (qualification = 51) = item.swapped),
      coalesce(bool_and(pin = 'none' or coalesce(expected = digest, false)), false) into choices, matches
    from (select candidate.*, pin, case pin when 'current' then digest when 'other' then md5(item.id::text) || md5(qualification::text)
        when 'swapped' then (select other.digest from candidate other where other.qualification <> candidate.qualification)
        when 'upper' then 'X' || substr(digest, 2) end as expected
      from candidate cross join lateral (select case qualification when 51 then item.first_pin else item.second_pin end as pin) pinned) choice;
    begin
      refusal := null;
      begin
        perform public.freeze_factory_benchmark_experiment_axes(scope.workspace_id, scope.factory_id, scope.owner_id, pg_temp.bench_id(81), suite.id, policy.id,
          choices, 1, item.id::integer, 60000) from live_scope scope cross join live_suite suite cross join live_policy policy;
      exception when sqlstate 'PT412' then refusal := 'changed';
      end;
      report := row(item.id, matches, refusal, (select count(*) from public.factory_benchmark_experiments where id = pg_temp.bench_id(81)),
        (select count(*) from public.factory_benchmark_experiment_candidates where experiment_id = pg_temp.bench_id(81)),
        (select count(*) from public.factory_benchmark_experiment_trials where experiment_id = pg_temp.bench_id(81)))::frozen;
      raise exception 'undo' using errcode = 'ZZ001';
    exception when sqlstate 'ZZ001' then null;
    end;
    insert into frozen select report.*;
  end loop;
end;
$$;
-- Fix: 8810ba7c (#832)
select is((select format('%s comparisons, such as %s', count(*), min(format('pins %s and %s: %s with %s candidates frozen', first_pin, second_pin, coalesce(refusal, 'frozen'), candidates)))
  from freeze_case join frozen using (id) where case when matches then refusal is not null or (experiments, candidates) <> (1, 2)
    else refusal is null or experiments + candidates + trials > 0 end having count(*) > 0), null,
  'a comparison is frozen only with exactly the toolchains its caller expected; otherwise it is refused and nothing is stored');
select ok((select count(distinct digest) = 2 from candidate) and count(*) filter (where matches) = 8, 'the generated pins include matching and differing toolchains') from frozen;

-- Prices have up to six decimals, so the cost in millionths of a millionth of a dollar is a whole number.
create function pg_temp.rate(seed text) returns numeric language sql immutable as $$
  select pg_temp.pick(seed || 'dollars', (array[1, 100, 100000])[1 + pg_temp.pick(seed, 3)]) * 1000000::numeric + pg_temp.pick(seed || 'millionths', 1000000)
$$;
create temp table priced as
select slot, input_rate, cached_rate, output_rate, input_tokens, cached_tokens, output_tokens,
  internal.benchmark_model_priced_cost_usd(row(pg_temp.bench_id(slot), pg_temp.bench_id(11), 'model', 1, input_rate * 0.000001, cached_rate * 0.000001,
    output_rate * 0.000001, 'note', pg_temp.bench_id(1), now())::public.benchmark_model_price_revisions, input_tokens, cached_tokens, output_tokens) as cost
from generate_series(1, 400) slot
cross join lateral (select pg_temp.rate('input' || slot) as input_rate, case when slot % 4 <> 0 then pg_temp.rate('cached' || slot) end as cached_rate,
  pg_temp.rate('output' || slot) as output_rate, 10::numeric ^ (1 + slot % 11) as scale) rate
cross join lateral (select (pg_temp.pick('input' || slot, 1000000) * scale / 1000000)::bigint as input_tokens, (pg_temp.pick('output' || slot, 1000000) * scale / 1000000)::bigint as output_tokens) usage
cross join lateral (select case when slot % 3 <> 0 then (input_tokens * pg_temp.pick('cached' || slot, 101) / 100)::bigint end as cached_tokens) cache;
-- Fix: 0f6089d0 (#1005)
select is((select format('%s costs, such as %s', count(*), min(format('%s input (%s cached) and %s output tokens at %s, %s and %s millionths: %s', input_tokens, cached_tokens,
    output_tokens, input_rate, cached_rate, output_rate, cost))) from priced
  where cost * 1000000000000 is distinct from (input_tokens - coalesce(cached_tokens, 0)) * input_rate + coalesce(cached_tokens, 0) * coalesce(cached_rate, input_rate)
    + output_tokens * output_rate having count(*) > 0), null, 'a priced cost is the exact sum of tokens times rate, with no decimal lost');
select ok(max(cost) > 1000000000 and min(cost) < 1, 'the generated costs run from below one dollar to above a billion') from priced;
select * from finish();
rollback;
