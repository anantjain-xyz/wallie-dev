begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(4);

create function pg_temp.spr_id(n integer) returns uuid language sql immutable as $$
  select ('5b600000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.act_as(p_role text) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.spr_id(1), 'role', p_role)::text, true),
    set_config('request.jwt.claim.role', p_role, true), set_config('request.jwt.claim.sub', pg_temp.spr_id(1)::text, true);
$$;

select pg_temp.act_as('service_role');
select public.set_git_continuity_release(true, revision, 'Pull request read fixture')
from public.get_git_continuity_release_state() where not enabled;
insert into auth.users(id, email) values (pg_temp.spr_id(1), 'pull-request-reader@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.spr_id(2), 'pull-request-read', 'Pull request read');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.spr_id(3), pg_temp.spr_id(2), pg_temp.spr_id(1), 'human', 'owner');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
  values (pg_temp.spr_id(4), pg_temp.spr_id(2), 991001, 'https://github.com/installations/991001', 9910, 'Organization', 'Read', '{}');
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private, html_url)
  values (pg_temp.spr_id(5), pg_temp.spr_id(2), pg_temp.spr_id(4), 991011, 'app', 'read/app', true, 'https://github.com/read/app');
insert into public.pipelines(id, workspace_id, name, is_default) values (pg_temp.spr_id(6), pg_temp.spr_id(2), 'Default', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name)
  values (pg_temp.spr_id(7), pg_temp.spr_id(6), pg_temp.spr_id(2), 1, 'plan', 'Plan');

-- One session per slot. The kind is how its pull request reached Wallie: published by Wallie on its own
-- canonical branch, a branch link with a known number, or a branch link the first webhook still has to bind.
create temporary table expected on commit drop as
select slot, 100 + slot as session_number, pg_temp.spr_id(100 + slot) as session_id,
  (array['canonical', 'known number', 'branch only'])[1 + slot % 3] as kind, 'wallie/build-' || slot as branch,
  500 + slot as number, 'https://github.com/read/app/pull/' || (500 + slot) as url,
  'open'::text as state, slot % 2 = 0 as draft
from generate_series(1, 18) slot;
insert into public.sessions(id, workspace_id, number, title, pipeline_id, current_stage_id, github_repository_id)
  select session_id, pg_temp.spr_id(2), session_number, 'Session ' || slot, pg_temp.spr_id(6), pg_temp.spr_id(7), pg_temp.spr_id(5)
  from expected where kind <> 'canonical';
insert into public.session_pull_requests(session_id, workspace_id, github_repository_id, branch_name, pull_request_number,
  pull_request_url, pull_request_state, is_draft, github_updated_at)
  select session_id, pg_temp.spr_id(2), pg_temp.spr_id(5), branch, number, url, state, draft, timestamptz '2026-10-01 00:00:00Z'
  from expected where kind = 'known number';
insert into public.session_pull_requests(session_id, workspace_id, branch_name)
  select session_id, pg_temp.spr_id(2), branch from expected where kind = 'branch only';

-- Publishes a canonical pull request the way the worker does: accept a checkpoint, then synchronize its PR.
do $$
declare link expected; created record; run uuid; claim uuid; retained text; operation public.session_pr_operations;
begin
  for link in select * from expected where kind = 'canonical' order by slot loop
    select * into strict created from public.create_session_with_first_job(pg_temp.spr_id(2), pg_temp.spr_id(3),
      'Session ' || link.slot, 'Publish', 'codex', 'gpt-5.5', null, null, pg_temp.spr_id(5), pg_temp.spr_id(6), array[pg_temp.spr_id(7)]);
    update public.agent_jobs set status = 'running', attempt_count = 1,
      git_continuity_release_revision = (select revision from public.get_git_continuity_release_state()) where id = created.job_id;
    run := public.start_session_job_attempt(created.job_id, 1, pg_temp.spr_id(7), 0, 'codex', 'gpt-5.5', 'project', 'wallie/source-' || link.slot);
    perform public.pin_session_job_git_input(created.job_id, 1, run, pg_temp.spr_id(5), 'main', repeat('a', 40));
    if not public.prepare_run_source_and_checkpoint_publication(run, pg_temp.spr_id(5), 'main', repeat('a', 40), repeat('b', 40), '',
      encode(extensions.digest('source'::bytea, 'sha256'), 'hex'), encode('source'::bytea, 'base64'), 0, 'Artifact') then
      raise exception 'Checkpoint preparation failed';
    end if;
    claim := public.claim_session_checkpoint_publication(run);
    select retained_ref into strict retained from public.session_checkpoint_publications where run_id = run;
    if not public.adopt_session_checkpoint_publication(run, claim, retained, repeat('b', 40)) then
      raise exception 'Checkpoint adoption failed';
    end if;
    claim := public.claim_session_pr_sync(created.session_id);
    select * into strict operation from public.session_pr_operations where claim_id = claim;
    if not public.finish_session_pr_sync(operation.id, claim, operation.desired_sha, operation.desired_fence_sha, link.number,
      link.url, 'open', link.draft, operation.desired_sha, '2026-10-01 00:00:00Z',
      public.begin_session_pr_sync_observation(operation.id, claim, link.number, link.url)) then
      raise exception 'Pull request synchronization failed';
    end if;
    update expected set session_id = created.session_id,
      session_number = (select number from public.sessions where id = created.session_id),
      branch = (select branch_name from public.session_pr_epochs where id = operation.epoch_id) where slot = link.slot;
  end loop;
end;
$$;

-- Delivers one pull_request webhook the way handleGitHubPullRequestEvent does for that branch.
create function pg_temp.deliver(link expected, p_state text, p_draft boolean, p_at timestamptz) returns boolean language plpgsql as $$
declare observation uuid;
begin
  if link.kind = 'canonical' then
    observation := public.begin_session_pr_observation(pg_temp.spr_id(2), pg_temp.spr_id(5), link.branch, link.number);
    return public.finish_session_pr_observation(observation, link.url, p_state, p_draft, repeat('b', 40), p_at);
  end if;
  return public.apply_github_pull_request_event(pg_temp.spr_id(2), pg_temp.spr_id(5), link.branch, link.number, link.url,
    p_state, p_draft, p_at, true);
end;
$$;

create temporary table observed(reader text, slot integer, round integer, shown jsonb, wanted jsonb) on commit drop;
do $$
declare link expected; round integer; next_state text; next_draft boolean; page jsonb; states text[];
begin
  -- Round 0 reads each pull request as it was opened; the first webhook has not bound the branch links yet.
  for round in 0..5 loop
    perform pg_temp.act_as('service_role');
    -- Merged is final, and a canonical pull request that closed is not reopened: no later event changes either.
    for link in select * from expected where round > 0 and state <> 'merged' order by md5(slot || ':' || round) loop
      states := case when link.kind = 'canonical' and link.state = 'closed' then array['closed', 'merged']
        else array['open', 'open', 'closed', 'merged'] end;
      next_state := states[1 + ('x' || substr(md5('state' || link.slot || ':' || round), 1, 6))::bit(24)::integer % array_length(states, 1)];
      next_draft := ('x' || substr(md5('draft' || link.slot || ':' || round), 1, 6))::bit(24)::integer % 2 = 0;
      -- A renamed repository changes the URL; a canonical pull request is pinned to its own.
      if link.kind <> 'canonical' then link.url := format('https://github.com/read/app-%s/pull/%s', round, link.number); end if;
      insert into observed values ('webhook', link.slot, round,
        to_jsonb(pg_temp.deliver(link, next_state, next_draft, timestamptz '2026-10-01 00:00:00Z' + round * interval '1 hour')), 'true');
      update expected set state = next_state, draft = next_draft, url = link.url where slot = link.slot;
    end loop;

    perform pg_temp.act_as('authenticated');
    page := public.get_session_list_page('pull-request-read', page_limit => 100);
    insert into observed
      select 'list', wanted.slot, round,
        (select jsonb_agg(jsonb_build_object('n', pr -> 'pullRequestNumber', 's', pr -> 'pullRequestState', 'u', pr -> 'pullRequestUrl', 'd', pr -> 'isDraft'))
          from jsonb_path_query(page, '$.sessions[*] ? (@.id == $id).pullRequests[*]', jsonb_build_object('id', wanted.session_id)) pr),
        jsonb_build_array(jsonb_build_object('n', wanted.number, 's', wanted.state, 'u', wanted.url, 'd', wanted.draft))
      from expected wanted where round > 0 or kind <> 'branch only';
    insert into observed
      select 'detail', wanted.slot, round,
        (select jsonb_agg(jsonb_build_object('n', pr -> 'pullRequestNumber', 'u', pr -> 'pullRequestUrl'))
          from jsonb_array_elements(public.get_session_detail_page('pull-request-read', wanted.session_number) #> '{session,pullRequests}') pr),
        jsonb_build_array(jsonb_build_object('n', wanted.number, 'u', wanted.url))
      from expected wanted where round > 0 or kind <> 'branch only';
  end loop;
end;
$$;

select is((select count(distinct slot) from observed where reader = 'webhook'), 18::bigint,
  'the generated webhooks reach every session''s pull request');

-- Fix: dc6b4d72 (#39)
create function pg_temp.mismatches(p_reader text) returns text language sql as $$
  select coalesce(string_agg(format('slot %s round %s shows %s, not %s', slot, round, coalesce(shown::text, 'nothing'), wanted), E'\n'
    order by round, slot), '') from (select * from observed where reader = p_reader and shown is distinct from wanted
    order by round, slot limit 3) wrong;
$$;
select is(pg_temp.mismatches('webhook'), '', 'every newer webhook for a session''s pull request updates its record');
select is(pg_temp.mismatches('list'), '', 'the session list shows the number, URL, state and draft flag of every session''s pull request as its publication or latest webhook left them');
select is(pg_temp.mismatches('detail'), '', 'the session page shows the number and URL of every session''s pull request as its publication or latest webhook left them');
select * from finish();
rollback;
