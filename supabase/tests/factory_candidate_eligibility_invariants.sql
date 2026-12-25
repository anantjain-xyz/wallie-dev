-- What the editor is told about testing and activating a factory candidate, compared with what a test
-- started at that moment does, over candidates, broken prerequisites and earlier results. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
-- Compiling these many short queries costs far more than running them.
set local jit = off;

create function pg_temp.fixture_id(slot integer) returns uuid language sql immutable as $$
  select ('4c132800-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values (pg_temp.fixture_id(1), 'eligibility-owner@example.test'), (pg_temp.fixture_id(2), 'eligibility-reviewer@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.fixture_id(3), 'candidate-eligibility', 'Candidate eligibility');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.fixture_id(4), pg_temp.fixture_id(3), pg_temp.fixture_id(1), 'human', 'owner'),
  (pg_temp.fixture_id(5), pg_temp.fixture_id(3), pg_temp.fixture_id(2), 'human', 'member');
insert into public.pipelines(id, workspace_id, name, is_default) values (pg_temp.fixture_id(6), pg_temp.fixture_id(3), 'Eligibility', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name)
values (pg_temp.fixture_id(7), pg_temp.fixture_id(6), pg_temp.fixture_id(3), 1, 'build', 'Build');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.fixture_id(8), pg_temp.fixture_id(3), 9913280001, 'https://github.com/installations/9913280001', 1, 'Organization', 'fixture',
  '{"contents":"write","pull_requests":"write"}');
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
values (pg_temp.fixture_id(9), pg_temp.fixture_id(3), pg_temp.fixture_id(8), 9913280002, 'app', 'fixture/app', true, 'https://github.com/fixture/app', 'main');
insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential) values (pg_temp.fixture_id(1), 'platform_api_key', 'fixture');
insert into public.workspace_sandbox_settings(workspace_id, active_provider) values (pg_temp.fixture_id(3), 'e2b')
  on conflict (workspace_id) do update set active_provider = excluded.active_provider;
insert into public.workspace_e2b_sandbox_connections(workspace_id, encrypted_api_key) values (pg_temp.fixture_id(3), 'fixture');

create function pg_temp.sandbox_check(p_ok boolean) returns void language sql as $$
  insert into public.sandbox_capability_checks(workspace_id, github_repository_id, status, capabilities, sandbox_provider, agent_provider,
    agent_model, sandbox_connection_revision, checked_at)
  select workspace_id, pg_temp.fixture_id(9), case when p_ok then 'success' else 'error' end,
    jsonb_build_object('git', jsonb_build_object('ok', p_ok, 'detail', null)), 'e2b', 'codex', 'gpt-5', connection_revision, clock_timestamp()
  from public.workspace_e2b_sandbox_connections where workspace_id = pg_temp.fixture_id(3)
$$;
select pg_temp.sandbox_check(true);
create temp table factory as select id from public.factories where workspace_id = pg_temp.fixture_id(3) and is_default;

create function pg_temp.save_draft(p_base bigint, p_name text) returns uuid language sql as $$
  select (public.save_settings_factory_definition_draft(pg_temp.fixture_id(3), factory.id, pg_temp.fixture_id(1), p_base, body.text,
    encode(sha256(convert_to(body.text, 'UTF8')), 'hex'), '{}'::jsonb, internal.latest_factory_draft_id(pg_temp.fixture_id(3), factory.id, p_base))).id
  from factory cross join lateral (select jsonb_build_object('schemaVersion', 1, 'kind', 'serial', 'sandboxProvider', 'e2b',
    'pipelineId', pg_temp.fixture_id(6), 'repositoryId', pg_temp.fixture_id(9), 'executionPolicyRevisionId', null, 'deliveryPolicyRevisionId', null,
    'skillIds', '[]'::jsonb, 'toolIds', '[]'::jsonb, 'operatingRulesMd', '', 'operatingRuleStageIds', '[]'::jsonb,
    'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5', 'effort', null, 'concurrencyLimit', 1, 'stallTimeoutMs', 900000, 'maxRetries', 3, 'maxTurns', 5),
    'stages', jsonb_build_array(jsonb_build_object('id', pg_temp.fixture_id(7), 'slug', 'build', 'name', p_name, 'description', '',
      'promptTemplateMd', 'Build {{session.title}}.', 'anyoneCanApprove', false, 'previousStageIds', '[]'::jsonb,
      'approverMemberIds', jsonb_build_array(pg_temp.fixture_id(5)))))::text as text) body
$$;
create function pg_temp.start_test(p_kind text, p_target uuid, p_base bigint, p_providers text[] default array['e2b'], p_probes text[] default array['git'])
returns public.factory_definition_smoke_tests language sql as $$
  select public.start_factory_definition_smoke_test(pg_temp.fixture_id(3), factory.id, pg_temp.fixture_id(1), p_base, p_kind, p_target,
    coalesce((select canonical_digest from public.factory_definition_drafts where id = p_target),
      (select canonical_digest from public.factory_definition_revisions where id = p_target)), p_providers, p_probes) from factory
$$;
create function pg_temp.pass_test(p_kind text, p_target uuid, p_base bigint) returns void language plpgsql as $$
declare test public.factory_definition_smoke_tests := pg_temp.start_test(p_kind, p_target, p_base);
begin
  if test.status <> 'running' or not public.finish_factory_definition_smoke_test(test.workspace_id, test.id, 'passed', jsonb_build_object(
    'runtimeProfile', 'e2b', 'stageCount', 1, 'completedStageCount', 1,
    'stages', jsonb_build_array(jsonb_build_object('stageId', pg_temp.fixture_id(7), 'promptDigest', repeat('d', 64))))) then
    raise exception 'fixture test did not pass: %', test.error_text;
  end if;
end;
$$;
create function pg_temp.publish(p_name text, p_base bigint) returns table(draft_id uuid, revision_id uuid) language plpgsql as $$
begin
  draft_id := pg_temp.save_draft(p_base, p_name);
  perform pg_temp.pass_test('draft', draft_id, p_base);
  select published.revision_id into strict revision_id from factory cross join lateral public.publish_factory_definition_draft(
    pg_temp.fixture_id(3), factory.id, pg_temp.fixture_id(1), p_base, draft_id, array['e2b'], array['git']) published;
  return next;
end;
$$;
create temp table first_release as select * from pg_temp.publish('First', 0);
create temp table second_release as select * from pg_temp.publish('Second', 1);
create temp table candidate(label text, kind text, id uuid, current boolean);
insert into candidate select 'published draft', 'draft', draft_id, false from second_release;
insert into candidate select 'superseded draft', 'draft', pg_temp.save_draft(2, 'Third'), false;
insert into candidate select 'newest draft', 'draft', pg_temp.save_draft(2, 'Fourth'), true;
insert into candidate select 'active revision', 'revision', revision_id, false from second_release;
insert into candidate select 'rollback revision', 'revision', revision_id, true from first_release;

create temp table reading(candidate text, current boolean, broken text[], passed_before boolean, answer jsonb, started text);
do $$
declare target candidate; prerequisites constant text[] := array['sandbox check', 'repository', 'approver', 'credential', 'connection', 'provider', 'probe'];
  broken text[]; answer jsonb; started text; providers text[]; probes text[];
begin
  -- Case 0 breaks nothing, 1 to 7 break one prerequisite each, and the rest break generated sets of them.
  for target in select * from candidate loop
    for combination in 0..23 loop
      broken := array(select name from unnest(prerequisites) with ordinality as listed(name, position)
        where case when combination <= 7 then position = combination
          else ('x' || substr(md5(combination || name), 1, 1))::bit(4)::integer < 6 end order by position);
      for passed_before in 0..1 loop
        continue when passed_before = 1 and not target.current;
        begin
          if passed_before = 1 then perform pg_temp.pass_test(target.kind, target.id, 2); end if;
          if 'sandbox check' = any(broken) then perform pg_temp.sandbox_check(false); end if;
          if 'repository' = any(broken) then update public.github_repositories set is_archived = true where id = pg_temp.fixture_id(9); end if;
          if 'approver' = any(broken) then update public.workspace_members set is_active = false where id = pg_temp.fixture_id(5); end if;
          if 'credential' = any(broken) then delete from public.user_codex_credentials where user_id = pg_temp.fixture_id(1); end if;
          if 'connection' = any(broken) then delete from public.workspace_e2b_sandbox_connections where workspace_id = pg_temp.fixture_id(3); end if;
          providers := array[case when 'provider' = any(broken) then 'daytona' else 'e2b' end];
          probes := case when 'probe' = any(broken) then array['git', 'chromium'] else array['git'] end;
          select public.read_factory_candidate_activation_eligibility(pg_temp.fixture_id(3), factory.id, pg_temp.fixture_id(1), target.kind, target.id,
            coalesce((select canonical_digest from public.factory_definition_drafts where id = target.id),
              (select canonical_digest from public.factory_definition_revisions where id = target.id)), providers, probes)
          into strict answer from factory;
          begin
            started := (pg_temp.start_test(target.kind, target.id, 2, providers, probes)).status;
          exception when others then started := sqlstate || ' ' || sqlerrm;
          end;
          raise exception 'undo this case' using errcode = 'ZZ001';
        exception when sqlstate 'ZZ001' then null;
        end;
        insert into reading values (target.label, target.current, broken, passed_before = 1, answer, started);
      end loop;
    end loop;
  end loop;
end;
$$;

select ok((select count(*) filter (where current and started = 'running') >= 4 and count(*) filter (where current and started = 'blocked') > 60
    and count(distinct broken) > 15 from reading), 'the cases include runnable and blocked tests and many sets of broken prerequisites');
-- Fix: 09f588a6 (#1328)
select is_empty($$
  select candidate, broken, passed_before, answer, started from reading
  where (current and (answer->>'canTest')::boolean is distinct from (started = 'running')) or (not current and (answer->>'canTest')::boolean is not false)
$$, 'a current factory candidate with available skills and no running test reads as testable exactly when a test started now would run, not be blocked');
-- Fix: 09f588a6 (#1328)
select is_empty($$
  select candidate, broken, passed_before, answer from reading
  where answer->>'blocker' is distinct from case when not current then 'candidate' when cardinality(broken) > 0 then 'prerequisite' when not passed_before then 'test' end
    or (answer->>'eligible')::boolean is distinct from (answer->>'blocker' is null) or (answer->>'eligible')::boolean is distinct from (answer->>'reason' is null)
$$, 'an ineligible factory candidate names one blocker: the candidate, then a prerequisite, then the missing test');

select * from finish();
rollback;
