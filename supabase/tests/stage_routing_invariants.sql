-- Stage routing decisions, overrides and evidence receipts, over generated stage ids, keys and
-- edit sequences. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
\ir fixtures/factory_benchmark_frontier.psql
\ir fixtures/stage_routing.psql

create function pg_temp.pick(seed text, size integer) returns integer language sql immutable as $$
  select (('x' || substr(md5(seed), 1, 7))::bit(28)::integer % size)
$$;
create function pg_temp.plan_build() returns jsonb language sql as $$
  select pg_temp.policy(2, jsonb_build_array(pg_temp.rule(721, 711, 1, pg_temp.limits(6000, 3, null)),
    pg_temp.rule(722, 712, 2, pg_temp.limits(6000, 2, null))))
$$;

-- Evidence receipts -----------------------------------------------------------------------------------
-- A person drafts either rule from its comparison, or edits the policy by hand, in any order. The seed is one
-- whose walks keep both receipts through a later draft, change and rename, and end with both, either or none.
create temp table receipt_walk(steps text[], receipts text[], expected text[], activated text, expected_activation text,
  plan_stale text, expected_plan_stale text, build_stale text, expected_build_stale text,
  restored text, plan_stale_restore text, build_stale_restore text);
-- Per stage, the trials of the candidate its rule does not use: while they run, the comparison behind the receipt is
-- open again, but the evidence of the rule's own target still stands.
create temp table other_candidate_trial as
select fact.trial_id, fact.candidate_key, internal.factory_benchmark_task_revision_stage_slug(scope.workspace_id, scope.factory_id, fact.task_revision_id) as stage_slug
from live_scope scope cross join frontier_scorer scorer
cross join lateral internal.factory_benchmark_frontier_trial_facts(scope.workspace_id, scope.factory_id, pg_temp.live_id(690), scorer.id) fact;
delete from other_candidate_trial where candidate_key = pg_temp.key(case stage_slug when 'plan' then 1 else 2 end);
select pg_temp.pin(1200, pg_temp.plan_build());
-- Activates the draft, or restores it after a newer activation, and undoes that.
create function pg_temp.activation(p_draft uuid, p_stale text default null, p_restore boolean default false) returns text language plpgsql as $$
begin
  if p_restore then
    perform public.activate_reviewed_factory_routing(workspace_id, factory_id, owner_id, 0, p_draft, array['vercel'], array['agentCli'])
    from live_scope;
    perform pg_temp.review(2, 1200);
    insert into public.factory_definition_smoke_tests(workspace_id, factory_id, target_kind, target_id, definition_digest, base_activation_number,
      sandbox_connection_revision, created_by, lease_expires_at, finished_at, status, evidence)
    select revision.workspace_id, revision.factory_id, 'revision', revision.id, revision.canonical_digest, 2, pg_temp.live_id(50), scope.owner_id,
      clock_timestamp() + interval '5 minutes', clock_timestamp(), 'passed', '{"runtimeProfile":"vercel"}'
    from live_scope scope join public.factory_routing_activations target using (workspace_id, factory_id)
    join public.factory_definition_revisions revision on revision.id = target.revision_id where target.activation_number = 1;
  end if;
  if p_stale is not null then
    set local session_replication_role = replica;
    update public.factory_benchmark_trials set status = 'running', finished_at = null
    where id in (select trial_id from other_candidate_trial where stage_slug = p_stale);
    update public.factory_benchmark_schedules set state = 'active' where experiment_id = pg_temp.live_id(690);
    set local session_replication_role = origin;
  end if;
  if p_restore then
    perform public.rollback_factory_routing_activation(scope.workspace_id, scope.factory_id, scope.owner_id, 2, 1, target.revision_id,
      array['vercel'], array['agentCli'])
    from live_scope scope join public.factory_routing_activations target using (workspace_id, factory_id) where target.activation_number = 1;
  else
    perform public.activate_reviewed_factory_routing(workspace_id, factory_id, owner_id, 0, p_draft, array['vercel'], array['agentCli'])
    from live_scope;
  end if;
  raise exception 'activated';
exception when others then return sqlerrm;
end;
$$;
do $$
declare
  walk integer; step integer; action text; steps text[]; held text[]; policy jsonb; body text; head uuid; saved receipt_walk;
  scope record; none constant text := 'Review a routing draft with qualified benchmark evidence first.';
  stale constant text := 'The comparison is still in progress.';
begin
  select * into scope from live_scope;
  for walk in 1..7 loop
    policy := pg_temp.plan_build(); steps := '{}'; held := '{}'; head := null;
    begin
      for step in 1..(2 + walk % 3) loop
        action := (array['draft plan', 'draft build', 'draft plan', 'draft build', 'change plan', 'change build', 'rename'])
          [1 + pg_temp.pick(format('164/%s/%s', walk, step), 7)];
        steps := steps || action;
        if action like 'change%' then
          policy := jsonb_set(policy, array['rules', case action when 'change plan' then '0' else '1' end, 'constraints', 'qualityFloorBps'],
            to_jsonb(6000 - 100 * step));
          held := array_remove(held, split_part(action, ' ', 2));
        elsif action = 'rename' then
          policy := jsonb_set(policy, '{taskClasses,1,name}', to_jsonb('Build ' || step));
        else
          held := array_append(array_remove(held, split_part(action, ' ', 2)), split_part(action, ' ', 2));
        end if;
        select (revision.definition_json::jsonb || jsonb_build_object('stages', pg_temp.stages(), 'modelRouting', policy))::text into body
        from public.factory_definition_revisions revision where revision.id = pg_temp.live_id(43);
        if action like 'draft%' then
          select draft.id into strict head from stage_suite suite cross join lateral public.save_factory_routing_draft(scope.workspace_id,
            scope.factory_id, scope.owner_id, 0, body, encode(sha256(convert_to(body, 'UTF8')), 'hex'), '{"newStageIds":[]}'::jsonb,
            pg_temp.live_id(690), pg_temp.key(case action when 'draft plan' then 1 else 2 end), suite.id, (select id from frontier_scorer),
            pg_temp.live_id(case action when 'draft plan' then 721 else 722 end), pg_temp.live_id(3000 + step),
            encode(sha256(convert_to(walk || '/' || step, 'UTF8')), 'hex'), head) draft;
        else
          select draft.id into strict head from public.save_settings_factory_definition_draft(scope.workspace_id, scope.factory_id,
            scope.owner_id, 0, body, encode(sha256(convert_to(body, 'UTF8')), 'hex'), '{"newStageIds":[]}'::jsonb, head) draft;
        end if;
      end loop;
      insert into public.sandbox_capability_checks(workspace_id, github_repository_id, agent_provider, agent_model, sandbox_provider,
        sandbox_id, sandbox_connection_revision, sandbox_vercel_team_id, sandbox_vercel_project_id, status, capabilities, factory_definition_digest)
      select capability.workspace_id, github_repository_id, agent_provider, agent_model, sandbox_provider, sandbox_id,
        sandbox_connection_revision, sandbox_vercel_team_id, sandbox_vercel_project_id, status, capabilities, draft.canonical_digest
      from public.sandbox_capability_checks capability, public.factory_definition_drafts draft
      where capability.id = pg_temp.live_id(51) and draft.id = head;
      insert into public.factory_definition_smoke_tests(workspace_id, factory_id, target_kind, target_id, definition_digest, base_activation_number,
        sandbox_connection_revision, created_by, lease_expires_at, finished_at, status, evidence)
      select workspace_id, factory_id, 'draft', id, canonical_digest, 0, pg_temp.live_id(50), created_by,
        clock_timestamp() + interval '5 minutes', clock_timestamp(), 'passed', '{"runtimeProfile":"vercel"}'
      from public.factory_definition_drafts where id = head;
      saved := row(steps, array(select case rule_id when pg_temp.live_id(721) then 'plan' else 'build' end from public.factory_routing_draft_evidence
          where draft_id = internal.factory_routing_draft_receipt_holder(scope.workspace_id, scope.factory_id, head) order by rule_id),
        array(select rule from unnest(array['plan', 'build']) rule where rule = any(held)),
        pg_temp.activation(head), case when held = '{}' then none else 'activated' end,
        pg_temp.activation(head, 'plan'), case when held = '{}' then none when 'plan' = any(held) then stale else 'activated' end,
        pg_temp.activation(head, 'build'), case when held = '{}' then none when 'build' = any(held) then stale else 'activated' end,
        pg_temp.activation(head, null, true), pg_temp.activation(head, 'plan', true), pg_temp.activation(head, 'build', true))::receipt_walk;
      raise exception 'undo' using errcode = 'P0U0U';
    exception when sqlstate 'P0U0U' then null;
    end;
    insert into receipt_walk select saved.*;
  end loop;
end;
$$;
-- Fix: 57ca27dd (#1022)
select is_empty($$
  select steps, receipts, expected from receipt_walk where receipts is distinct from expected
$$, 'a draft keeps the receipt of every rule qualified since its last change, in whatever order the rules were drafted');
-- Fix: 57ca27dd (#1022)
select is_empty($$
  select steps, activated, plan_stale, build_stale from receipt_walk where activated is distinct from expected_activation
    or plan_stale is distinct from expected_plan_stale or build_stale is distinct from expected_build_stale
$$, 'activation is refused when the evidence behind any one of the kept receipts no longer qualifies');

-- Fix: 57ca27dd (#1022)
select is_empty($$
  select steps, restored, plan_stale_restore, build_stale_restore from receipt_walk where restored is distinct from expected_activation
    or plan_stale_restore is distinct from expected_plan_stale or build_stale_restore is distinct from expected_build_stale
$$, 'restoring a reviewed activation is refused when the evidence behind any one of its receipts no longer qualifies');

-- Stage ids -------------------------------------------------------------------------------------------
-- Stages whose ids hold letters, so that case is one of the ways to spell them.
create temp table lettered(slug text primary key, id uuid, place integer);
insert into lettered values ('plan', 'ab000000-0000-4000-8000-00000000c0de', 1), ('build', 'cd000000-0000-4000-9000-0000000beef1', 2);
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, prompt_template_md)
select id, pg_temp.live_id(11), pg_temp.live_id(40), 10 + place, 'lettered-' || slug, initcap(slug), 'Do it.' from lettered;
create function pg_temp.spell(p_id uuid, p_form integer) returns text language sql immutable as $$
  select format(case when p_form & 4 > 0 then '{%s}' else '%s' end,
    case when p_form & 2 > 0 then replace(cased, '-', '') else cased end)
  from (select case when p_form & 1 > 0 then upper(p_id::text) else p_id::text end as cased) spelled
$$;
create temp table spelled_admission(plan_id text, build_id text, routed text[], error text);
do $$
declare form integer; plan_id text; build_id text; routed text[]; failure text;
begin
  for form in 0..7 loop
    plan_id := (select pg_temp.spell(id, form) from lettered where slug = 'plan');
    build_id := (select pg_temp.spell(id, (form * 3 + 1) % 8) from lettered where slug = 'build');
    routed := null; failure := null;
    begin
      perform pg_temp.pin(1300 + form, pg_temp.plan_build(), jsonb_build_array(jsonb_build_object('id', plan_id, 'slug', 'plan'),
        jsonb_build_object('id', build_id, 'slug', 'build')));
      perform pg_temp.review(1, 1300 + form);
      perform pg_temp.admit('spelled');
      routed := array(select format('%s:%s:%s', stage.slug, decision.stage_slug, decision.execution ->> 'benchmarkCandidateKey' = pg_temp.key(stage.place))
        from lettered stage join public.session_factory_stage_routing_decisions decision
          on (decision.session_id, decision.stage_id) = (pg_temp.sid('spelled'), stage.id) order by stage.place);
      raise exception 'undo' using errcode = 'P0U0U';
    exception when sqlstate 'P0U0U' then null; when others then failure := sqlerrm;
    end;
    insert into spelled_admission values (plan_id, build_id, routed, failure);
  end loop;
end;
$$;
-- Fix: ac2dabca (#1020)
select is_empty($$
  select * from spelled_admission where error is not null or routed is distinct from array['plan:plan:t', 'build:build:t']
$$, 'a stage is routed to its reviewed target however its pinned definition spells the stage id as a uuid');

-- Benchmark candidate keys ----------------------------------------------------------------------------
-- Every key of up to three characters over the ASCII whitespace and two visible characters.
create temp table key_outcome(place text, key text, accepted boolean, visible boolean);
do $$
declare target record; accepted boolean;
begin
  set local session_replication_role = replica;
  for target in
    with recursive symbol(value) as (select unnest(array[' ', E'\t', E'\n', E'\r', E'\f', E'\x0b', 'k', '-'])),
      word(value, size) as (select '', 0 union all select word.value || symbol.value, size + 1 from word cross join symbol where size < 3)
    select word.value as key, place, jsonb_build_object('configuration', '{}'::jsonb, 'benchmarkCandidateKey', word.value) as execution
    from word cross join unnest(array['execution', 'canary baseline']) place
  loop
    begin
      insert into public.session_factory_stage_routing_decisions(session_id, stage_id, workspace_id, factory_id, activation_number, stage_position,
        stage_slug, decision, execution, canary_id, canary_arm, canary_eligible, canary_bucket, canary_baseline_execution)
      select gen_random_uuid(), pg_temp.live_id(901), workspace_id, factory_id, 1, 1, 'plan', routed.*
      from live_scope cross join lateral (
        select jsonb_build_object('version', 1, 'mode', 'active', 'disposition', 'selected') || target.execution, target.execution,
          null::uuid, null::text, null::boolean, null::integer, null::jsonb where target.place = 'execution'
        union all select '{"version": 1, "mode": "shadow"}', null, gen_random_uuid(), 'baseline', true, 1, target.execution
        where target.place = 'canary baseline') routed;
      raise exception 'undo' using errcode = 'P0U0U';
    exception when sqlstate 'P0U0U' then accepted := true; when check_violation then accepted := false;
    end;
    insert into key_outcome values (target.place, target.key, accepted, strpos(target.key, 'k') + strpos(target.key, '-') > 0);
  end loop;
  set local session_replication_role = origin;
end;
$$;
-- Fix: ac2dabca (#1020)
select is_empty($$
  select place, to_json(key) as key, accepted from key_outcome where accepted is distinct from visible
$$, 'a routed or canary baseline execution needs a candidate key with a visible character, whatever whitespace surrounds it');

-- Session-scoped overrides ----------------------------------------------------------------------------
select pg_temp.pin(1400, null);
select pg_temp.activate(1, 1400);
select pg_temp.admit('session-scoped') is not null as admitted;
create temp table scope_outcome(admission text, overrides text[], asked text, effective jsonb, expected jsonb);
do $$
declare admission text; overrides integer; asked integer; found jsonb;
begin
  set local session_replication_role = replica;
  foreach admission in array array['none', 'execution', 'baseline'] loop
    for overrides in 0..15 loop
      begin
        update public.session_factory_admission_inputs set
          routing_decision = case admission when 'execution' then '{"version": 1, "mode": "active", "disposition": "selected", "configuration": "admitted", "benchmarkCandidateKey": "admitted"}'
            when 'baseline' then '{"version": 1, "mode": "shadow"}' end::jsonb,
          routing_execution = case admission when 'execution' then '{"configuration": "admitted", "benchmarkCandidateKey": "admitted"}' end::jsonb,
          routing_canary_id = case admission when 'baseline' then gen_random_uuid() end, routing_canary_arm = case admission when 'baseline' then 'baseline' end,
          routing_canary_eligible = case admission when 'baseline' then true end, routing_canary_bucket = case admission when 'baseline' then 1 end,
          routing_canary_baseline_execution = case admission when 'baseline' then '{"configuration": "baseline"}' end::jsonb
        where session_id = pg_temp.sid('session-scoped');
        insert into public.session_factory_routing_overrides(session_id, workspace_id, factory_id, activation_number, rule_id, target, actor_member_id,
          reason, routing_execution, stage_id)
        select session_id, workspace_id, factory_id, activation_number, pg_temp.live_id(721), 'primary', pg_temp.live_id(21), 'Try it.',
          jsonb_build_object('override', named), case when named > 0 then pg_temp.live_id(900 + named) end
        from public.session_factory_admission_inputs cross join generate_series(0, 3) named
        where session_id = pg_temp.sid('session-scoped') and overrides & (1 << named) > 0;
        -- No stage, then each stage of the pipeline.
        found := (select jsonb_object_agg(stage, internal.effective_factory_routing_execution(workspace_id, factory_id, session_id,
            case when stage > 0 then pg_temp.live_id(900 + stage) end))
          from public.session_factory_admission_inputs cross join generate_series(0, 3) stage where session_id = pg_temp.sid('session-scoped'));
        raise exception 'undo' using errcode = 'P0U0U';
      exception when sqlstate 'P0U0U' then null; when others then found := to_jsonb(array[sqlerrm]);
      end;
      insert into scope_outcome select admission, array(select case named when 0 then 'session' else 'stage ' || named end from generate_series(0, 3) named
          where overrides & (1 << named) > 0), case stage when 0 then 'session' else 'stage ' || stage end, coalesce(found -> stage::text, found),
        case when overrides & 1 > 0 then '{"override": 0}' when admission = 'execution' then '{"configuration": "admitted", "benchmarkCandidateKey": "admitted"}'
          when admission = 'baseline' then '{"configuration": "baseline"}' else 'null' end::jsonb
      from generate_series(0, 3) stage;
    end loop;
  end loop;
  set local session_replication_role = origin;
end;
$$;
-- Fix: 727185dd (#1010)
select is_empty($$
  select * from scope_outcome where effective is distinct from expected
$$, 'a session-scoped admission runs every stage on its session-wide override or its own execution, never on an override that names a stage');
select * from finish();
rollback;
