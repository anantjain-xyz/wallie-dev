-- How GitHub pull request events change what Wallie stores, over generated histories, delivery
-- orders and links.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

insert into public.workspaces(id, slug, name) values (pg_temp.fx(7), 'pull-request-invariants', 'Other workspace');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
values (pg_temp.fx(8), pg_temp.fx(7), 1067003, 'https://github.test/installations/3', 1, 'Organization', 'Other', '{}');
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private, html_url) values
  (pg_temp.fx(20), pg_temp.fx(2), pg_temp.fx(5), 1067020, 'sibling', 'fixture/sibling', true, 'https://github.test/sibling'),
  (pg_temp.fx(21), pg_temp.fx(7), pg_temp.fx(8), 1067021, 'foreign', 'other/foreign', true, 'https://github.test/foreign');
create temp table linked as select pg_temp.new_session('Own', null, pg_temp.fx(6)) as own,
  pg_temp.new_session('Sibling', null, pg_temp.fx(20)) as sibling, pg_temp.new_session('No repository') as none;
insert into public.repository_onboarding_status(workspace_id, github_repository_id, setup_branch_name, setup_pr_number)
values (pg_temp.fx(2), pg_temp.fx(6), 'wallie/setup', 7);

create type pg_temp.snapshot as (state text, draft boolean, seen_at timestamptz);
create function pg_temp.link(target uuid, repository uuid, number integer) returns void language sql as $$
  delete from public.session_pull_requests where workspace_id = pg_temp.fx(2);
  insert into public.session_pull_requests(session_id, workspace_id, github_repository_id, branch_name, pull_request_number)
  values (target, pg_temp.fx(2), repository, 'wallie/change', number)
$$;
create function pg_temp.apply(event pg_temp.snapshot, branch text, number integer, repository uuid default pg_temp.fx(6),
  head_matches boolean default true) returns boolean language sql as $$
  select public.apply_github_pull_request_event(pg_temp.fx(2), repository, branch, number, 'https://github.test/pull/' || number,
    event.state, event.draft, event.seen_at, head_matches)
$$;
-- What the webhook does with one event: apply it and, if it conflicts with a state of the same
-- second, read the pull request again from GitHub.
create function pg_temp.deliver(event pg_temp.snapshot, newest pg_temp.snapshot, branch text, number integer) returns void language plpgsql as $$
declare observation uuid;
begin
  perform pg_temp.apply(event, branch, number);
  observation := public.begin_github_pull_request_observation(pg_temp.fx(2), pg_temp.fx(6), branch, number, event.state, event.draft, event.seen_at);
  if observation is not null then
    perform public.finish_github_pull_request_observation(pg_temp.fx(2), pg_temp.fx(6), branch, number, 'https://github.test/pull/' || number,
      newest.state, newest.draft, newest.seen_at, observation);
  end if;
end;
$$;

-- Fix: 6ad52846 (#561)
do $$
declare seed integer; history pg_temp.snapshot[]; size integer; newest pg_temp.snapshot; delivery integer[]; stored text; at timestamptz; state text;
begin
  for seed in 1..60 loop
    -- Generated history, oldest first: closes, reopens and draft changes, some within one second,
    -- and in half of the histories a merge at the end.
    size := 2 + pg_temp.pick(seed || 'size', 2);
    history := '{}';
    at := '2026-10-10 00:00:00Z';
    for step in 1..size loop
      at := at + pg_temp.pick(seed || 'time' || step, 3) * interval '1 second';
      state := case when step = size and seed % 2 = 0 then 'merged' when pg_temp.pick(seed || 'state' || step, 2) = 0 then 'open' else 'closed' end;
      history := history || row(state, pg_temp.pick(seed || 'draft' || step, 2) = 0, at)::pg_temp.snapshot;
    end loop;
    newest := history[size];
    insert into tried select 'history', newest.state || case when at = history[size - 1].seen_at then ' in the second of the event before' else ' later' end;
    -- Every order of the events, each with one event delivered twice.
    for delivery in
      with recursive arrangement(steps) as (
        select '{}'::integer[] union all
        select steps || step from arrangement, generate_series(1, size) step where step <> all(steps)
      ) select steps || steps[1 + pg_temp.pick(seed || steps::text, size)] from arrangement where cardinality(steps) = size
    loop
      perform pg_temp.link(linked.own, pg_temp.fx(6), 42) from linked;
      update public.repository_onboarding_status set setup_pr_state = null, setup_pr_updated_at = null, status = 'pr_open', conflict_report = '[]'
      where github_repository_id = pg_temp.fx(6);
      perform pg_temp.deliver(history[step], newest, 'wallie/change', 42) from unnest(delivery) with ordinality sent(step, position) order by position;
      perform pg_temp.deliver(history[step], newest, 'wallie/setup', 7) from unnest(delivery) with ordinality sent(step, position) order by position;
      select (pull_request_state, is_draft, github_updated_at)::text into stored from public.session_pull_requests where workspace_id = pg_temp.fx(2);
      if stored is distinct from newest::text then
        insert into violation values ('newest', format('%s in order %s', history, delivery), 'session shows ' || stored);
      end if;
      select (setup_pr_state, setup_pr_updated_at)::text into stored from public.repository_onboarding_status where github_repository_id = pg_temp.fx(6);
      if stored is distinct from (newest.state, newest.seen_at)::text then
        insert into violation values ('newest', format('%s in order %s', history, delivery), 'setup shows ' || stored);
      end if;
    end loop;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'newest' order by length(example), example, problem$$,
  'in whatever order and however often the events of a pull request arrive, its session and its repository setup end with the newest state');
select is((select count(distinct example) from tried where rule = 'history'), 6::bigint, 'histories ended open, closed and merged, with and without a tie');

-- Fix: 6ad52846 (#561)
do $$
declare shape record; applied boolean; stored integer; expected boolean;
begin
  for shape in
    select owner.*, event.*, number, branch, head_matches
    from linked cross join lateral (values ('own, repository on session only', own, null::uuid, pg_temp.fx(6)), ('own', own, pg_temp.fx(6), pg_temp.fx(6)),
        ('sibling, repository on session only', sibling, null, pg_temp.fx(20)), ('sibling', sibling, pg_temp.fx(20), pg_temp.fx(20)),
        ('no repository', none, null, null)) owner(link_name, session_id, link_repository, repository),
      (values ('own', pg_temp.fx(6)), ('sibling', pg_temp.fx(20)), ('foreign', pg_temp.fx(21)), ('unknown', pg_temp.fx(99)), ('missing', null)) event(event_name, event_repository),
      unnest(array[null, 42, 43]) number, unnest(array['wallie/change', 'wallie/other']) branch, unnest(array[true, false]) head_matches
  loop
    -- A link that has its number always has its repository.
    continue when shape.number is not null and shape.link_repository is null;
    perform pg_temp.link(shape.session_id, shape.link_repository, shape.number);
    expected := shape.repository = shape.event_repository and case when shape.number is null
      then shape.head_matches and shape.branch = 'wallie/change' else shape.number = 42 end;
    applied := pg_temp.apply(row('open', false, now())::pg_temp.snapshot, shape.branch, 42, shape.event_repository, shape.head_matches);
    select pull_request_number into stored from public.session_pull_requests where session_id = shape.session_id;
    insert into tried values ('link', coalesce(expected, false)::text);
    if applied is distinct from coalesce(expected, false) or stored is distinct from (case when expected then 42 else shape.number end) then
      insert into violation values ('link', format('link %s #%s, event %s %s, head repository %s', shape.link_name, coalesce(shape.number::text, '-'),
        shape.event_name, shape.branch, case when shape.head_matches then 'matches' else 'differs' end), format('applied %s, stored #%s', applied, stored));
    end if;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'link' order by example$$,
  'an event reaches a session only through its own repository and pull request number, or, before the number is known, when repository, head repository and branch all match');
select ok((select count(*) filter (where example = 'true') > 5 and count(*) filter (where example = 'false') > 100 from tried where rule = 'link'),
  'matching and non-matching events were both tried');

select * from finish();
rollback;
