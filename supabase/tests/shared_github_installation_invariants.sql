-- One GitHub App installation linked to several workspaces, over generated link orders and every
-- combination of live, suspended and deleting workspaces and ones without the event's repository. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
-- Compiling these many short queries costs far more than running them.
set local jit = off;
do $$
declare release record;
begin
  select * into strict release from public.get_git_continuity_release_state();
  if not release.enabled then
    perform public.set_git_continuity_release(true, release.revision, 'Enable for shared installation invariants');
  end if;
end;
$$;

create function pg_temp.fixture_id(slot integer) returns uuid language sql immutable as $$
  select ('4c125300-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
-- Workspaces 1 to 3 share installation and repository. Workspace 4 has another repository of the same
-- installation, and workspace 5 the same repository through another installation.
create temp table linked as
select n, pg_temp.fixture_id(100 + n) as workspace_id, pg_temp.fixture_id(200 + n) as user_id,
  pg_temp.fixture_id(300 + n) as member_id, pg_temp.fixture_id(400 + n) as pipeline_id,
  pg_temp.fixture_id(500 + n) as stage_id, pg_temp.fixture_id(600 + n) as repository_id,
  case when n = 5 then 9912530002 else 9912530001 end as installation_id,
  case when n = 4 then 9912530004 else 9912530003 end as repo_id, null::uuid as session_id
from generate_series(1, 5) n;
insert into auth.users(id, email) select user_id, 'shared-link-' || n || '@example.test' from linked;
insert into public.workspaces(id, name, slug) select workspace_id, 'Shared link ' || n, 'shared-link-' || n from linked;
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
select member_id, workspace_id, user_id, 'human', 'owner' from linked;
insert into public.pipelines(id, workspace_id, name) select pipeline_id, workspace_id, 'Shared link' from linked;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select stage_id, pipeline_id, workspace_id, 1, 'build', 'Build', 'Produce source' from linked;

create temp table link_attempt(link_order integer, workspace integer, already_linked bigint, error text);
do $$
declare target linked; failure text; others bigint;
begin
  for link_order in 1..12 loop
    delete from public.github_installations where workspace_id in (select workspace_id from linked);
    for target in select * from linked order by md5(link_order || ':' || n) loop
      select count(*) into others from public.github_installations where installation_id = target.installation_id;
      failure := null;
      begin
        insert into public.github_installations(workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
        values (target.workspace_id, target.installation_id, 'https://github.com/settings/installations/' || target.installation_id,
          1, 'Organization', 'shared-org', '{}');
      exception when others then failure := sqlerrm;
      end;
      insert into link_attempt values (link_order, target.n, others, failure);
    end loop;
  end loop;
end;
$$;
-- Fix: 9e9171b6 (#1253)
select is_empty($$select * from link_attempt where error is not null$$,
  'every workspace can link a GitHub installation, however many other workspaces link it already');

-- One synchronized pull request into main per workspace, then every combination of workspace states.
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private, html_url, default_branch)
select linked.repository_id, linked.workspace_id, installation.id, linked.repo_id, 'shared', 'shared-org/shared', true,
  'https://github.com/shared-org/shared', 'main'
from linked join public.github_installations installation using (workspace_id);
select public.save_delivery_policy(workspace_id, pipeline_id, user_id, 0, jsonb_build_object(
  'version', 1, 'deliveryMode', 'code', 'requiredChecks', jsonb_build_array('CI'), 'minimumApprovals', 1,
  'requireCodeOwnerReview', false, 'requireResolvedThreads', true, 'requiredEvidence', jsonb_build_array('tests'),
  'freshnessSeconds', 3600, 'requireArtifactApprovalForDelivery', true)) is not null from linked;
do $$
declare target linked; created record; run uuid; claim uuid; retained text; operation public.session_pr_operations; pr_url text;
begin
  for target in select * from linked order by n loop
    select * into strict created from public.create_session_with_first_job(target.workspace_id, target.member_id,
      'Shared link ' || target.n, 'Shared link', 'codex', 'gpt-5.5', null, null, target.repository_id, target.pipeline_id, array[target.stage_id]);
    update public.agent_jobs set status = 'running', attempt_count = 1,
      git_continuity_release_revision = (select revision from public.get_git_continuity_release_state()) where id = created.job_id;
    run := public.start_session_job_attempt(created.job_id, 1, target.stage_id, 0, 'codex', 'gpt-5.5', 'project', 'wallie/shared-' || created.job_id);
    perform public.pin_session_job_git_input(created.job_id, 1, run, target.repository_id, 'main', repeat('a', 40));
    perform public.prepare_run_source_and_checkpoint_publication(run, target.repository_id, 'main', repeat('a', 40), repeat('b', 40), '',
      encode(extensions.digest('source'::bytea, 'sha256'), 'hex'), encode('source'::bytea, 'base64'), 0, 'Artifact');
    claim := public.claim_session_checkpoint_publication(run);
    select retained_ref into strict retained from public.session_checkpoint_publications where run_id = run;
    perform public.adopt_session_checkpoint_publication(run, claim, retained, repeat('b', 40));
    claim := public.claim_session_pr_sync(created.session_id);
    select * into strict operation from public.session_pr_operations where claim_id = claim;
    pr_url := 'https://github.com/shared-org/shared/pull/' || 7100 + target.n;
    if not public.finish_session_pr_sync(operation.id, claim, operation.desired_sha, operation.desired_fence_sha, 7100 + target.n,
      pr_url, 'open', false, operation.desired_sha, clock_timestamp(),
      public.begin_session_pr_sync_observation(operation.id, claim, 7100 + target.n, pr_url)) then raise exception 'sync refused'; end if;
    update linked set session_id = created.session_id where n = target.n;
  end loop;
end;
$$;

create temp table delivered(states text[], refreshed integer[], refresh_expected integer[], refreshed_again integer,
  received integer[], receive_expected integer[], received_again bigint,
  receive_error text);
do $$
declare states text[]; choices constant text[] := array['live', 'suspended', 'deleting', 'other repository']; outcome delivered; delivery uuid;
begin
  for combination in 0..63 loop
    states := array[choices[1 + combination % 4], choices[1 + combination / 4 % 4], choices[1 + combination / 16], 'live', 'live'];
    delivery := pg_temp.fixture_id(1000 + combination);
    update public.workspaces workspace set deletion_requested_at = case when states[n] = 'deleting' then now() end
    from linked where workspace.id = linked.workspace_id;
    update public.github_installations installation set suspended = states[n] = 'suspended'
    from linked where installation.workspace_id = linked.workspace_id;
    update public.github_repositories repository set repo_id = case when states[n] = 'other repository' then 9912530010 + n else linked.repo_id end
    from linked where repository.id = linked.repository_id;
    delete from public.session_pr_refresh_queue where session_id in (select session_id from linked);

    outcome := null;
    outcome.states := states;
    perform public.enqueue_github_pr_refresh_event(9912530001, 9912530003, delivery::text, null, null, 'main');
    outcome.refreshed := array(select n from linked join public.session_pr_refresh_queue using (session_id, workspace_id) order by n);
    outcome.refresh_expected := array(select n from generate_series(1, 3) n where states[n] in ('live', 'suspended'));
    outcome.refreshed_again := public.enqueue_github_pr_refresh_event(9912530001, 9912530003, delivery::text, null, null, 'main');
    for attempt in 1..2 loop
      begin
        perform public.ingest_factory_github_automation_pr(9912530001, 9912530003, delivery, 991253000, 77, 'opened', 'open', false,
          '2026-12-13T08:00Z'::timestamptz + make_interval(mins => combination), 'main', 'contributor/change', repeat('c', 40), 9912530003);
      exception when others then outcome.receive_error := sqlerrm;
      end;
      if attempt = 1 then
        outcome.received := array(select n from linked join internal.github_automation_pr_deliveries receipt using (workspace_id, repository_id)
          where receipt.delivery_id = delivery order by n);
      end if;
    end loop;
    outcome.receive_expected := array(select n from generate_series(1, 3) n where states[n] = 'live');
    select count(*) - cardinality(outcome.received) into outcome.received_again
      from internal.github_automation_pr_deliveries where delivery_id = delivery;
    insert into delivered values (outcome.*);
  end loop;
end;
$$;

-- Fix: 9e9171b6 (#1253)
select is_empty($$
  select states, refreshed, refresh_expected, refreshed_again from delivered
  where refreshed is distinct from refresh_expected or refreshed_again <> 0
$$, 'a pull request refresh event queues the matching pull request once in every linked workspace that is not being deleted, and in no other');
-- Fix: 9e9171b6 (#1253)
select is_empty($$
  select states, received, receive_expected, received_again, receive_error from delivered
  where receive_error is not null or received is distinct from receive_expected or received_again <> 0
$$, 'a pull request automation event leaves one receipt in every linked, live, unsuspended workspace, and in no other');

select * from finish();
rollback;
