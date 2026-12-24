begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
select public.set_git_continuity_release(true, revision, 'Internal ref invariant fixture')
from public.get_git_continuity_release_state() where not enabled;

insert into internal.workspace_issue_counters as counters (workspace_id, last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid, coalesce(max(number), 0)
from public.sessions where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
on conflict (workspace_id) do update set last_issue_number = greatest(counters.last_issue_number, excluded.last_issue_number);

-- Runs one attempt from claim to adoption. The output is its input, or a new commit when output_sha is given.
create function pg_temp.publish(target_job uuid, output_sha text) returns void language plpgsql as $$
declare
  owner public.sessions; selected public.session_job_git_inputs; started uuid; claim uuid; retained text;
begin
  select session.* into strict owner from public.sessions session
    join public.agent_jobs job on job.session_id = session.id where job.id = target_job;
  update public.agent_jobs set status = 'running', attempt_count = 1,
    git_continuity_release_revision = (select revision from public.get_git_continuity_release_state()) where id = target_job;
  started := public.start_session_job_attempt(target_job, 1, owner.current_stage_id, owner.current_artifact_version,
    'codex', 'gpt-5.5', 'project', 'wallie/refs-' || target_job::text);
  select * into selected from public.session_job_git_inputs where job_id = target_job;
  perform public.pin_session_job_git_input(target_job, 1, started, '12b2c3d4-0001-4000-8000-000000000001',
    coalesce(selected.base_branch, 'main'), coalesce(selected.input_sha, repeat('a', 40)));
  select * into strict selected from public.session_job_git_inputs where job_id = target_job;
  output_sha := coalesce(output_sha, selected.input_sha);
  if not public.prepare_run_source_and_checkpoint_publication(started, selected.repository_id, selected.base_branch,
    selected.input_sha, output_sha, '',
    case when selected.input_sha <> output_sha then encode(extensions.digest('source'::bytea, 'sha256'), 'hex') else '' end,
    case when selected.input_sha <> output_sha then encode('source'::bytea, 'base64') else '' end,
    owner.current_artifact_version, 'Review this') then raise exception 'Source preparation failed'; end if;
  claim := public.claim_session_checkpoint_publication(started);
  select retained_ref into retained from public.session_checkpoint_publications where run_id = started;
  if not public.adopt_session_checkpoint_publication(started, claim, retained,
    case when retained is not null then output_sha end) then raise exception 'Adoption failed'; end if;
end;
$$;

-- Publishes the session's pull request and records that GitHub opened or updated it.
create function pg_temp.synchronize(target_session uuid, target_number integer) returns void language plpgsql as $$
declare claim uuid; packet public.session_pr_operations; url text; observation uuid;
begin
  claim := public.claim_session_pr_sync(target_session);
  if claim is null then return; end if;
  select * into strict packet from public.session_pr_operations where claim_id = claim;
  select 'https://github.com/' || repository_full_name || '/pull/' || target_number into url
    from public.session_pr_epochs where id = packet.epoch_id;
  observation := public.begin_session_pr_sync_observation(packet.id, claim, target_number, url);
  if not public.finish_session_pr_sync(packet.id, claim, packet.desired_sha, packet.desired_fence_sha,
    target_number, url, 'open', true, packet.desired_sha,
    '2026-11-05T00:00:00Z'::timestamptz + make_interval(secs => packet.target_generation::integer * 10), observation)
  then raise exception 'Pull request synchronization failed'; end if;
end;
$$;

-- Three attempts per session: every mix of attempts with and without new code,
-- where a pull request that is not left open ends, and then gets a successor.
create temp table fixture_sessions (id uuid primary key, writes boolean[], ending text);
do $$
declare
  mix integer; ending text; writes boolean[]; attempt integer; created record; job uuid; owner public.sessions;
  epoch uuid; number integer := 7000;
begin
  for mix, ending in select generated.mix, item.ending from generate_series(0, 7) generated(mix)
    cross join unnest(array['open', 'closed', 'merged']) item(ending)
  loop
    writes := array[mix & 1 > 0, mix & 2 > 0, mix & 4 > 0];
    select * into strict created from public.create_session_with_first_job('b1b2c3d4-0001-4000-8000-000000000001',
      'c1b2c3d4-0001-4000-8000-000000000001', 'Refs ' || mix || ' ' || ending, 'Write code', 'codex', 'gpt-5.5',
      null, null, '12b2c3d4-0001-4000-8000-000000000001', null);
    insert into fixture_sessions values (created.session_id, writes, ending);
    job := created.job_id;
    number := number + 1;
    for attempt in 1..3 loop
      perform pg_temp.publish(job, case when writes[attempt] then encode(extensions.digest(job::text, 'sha1'), 'hex') end);
      perform pg_temp.synchronize(created.session_id, number);
      select * into strict owner from public.sessions where id = created.session_id;
      exit when attempt = 3;
      select queued.job_id into strict job from public.reject_session_stage(owner.id, owner.workspace_id,
        owner.current_artifact_version, 'Again', 'codex', 'gpt-5.5', owner.current_stage_id, owner.current_artifact_id,
        'project', 'c1b2c3d4-0001-4000-8000-000000000001') queued;
    end loop;
    select current_epoch_id into epoch from public.session_pr_sync where session_id = created.session_id;
    if epoch is not null and ending <> 'open' then
      -- GitHub reports the end of the pull request.
      update public.session_pr_epochs set pr_state = ending where id = epoch;
      if public.authorize_session_pr_successor('a1b2c3d4-0001-4000-8000-000000000001', created.session_id, epoch,
        gen_random_uuid()) is null then raise exception 'No successor was authorized'; end if;
    end if;
  end loop;
end;
$$;

create temp table allocated as
  select 'checkpoint' as kind, session_id, retained_ref as ref, 'refs/wallie/checkpoints/' || run_id || '/' as expected
  from public.session_checkpoint_publications join fixture_sessions on id = session_id where retained_ref is not null
  union all
  -- An epoch stores a full ref, or the name of a branch.
  select case when epoch.epoch_number = 1 then 'fence' else 'successor fence' end, epoch.session_id,
    case when epoch.fence_branch like 'refs/%' then epoch.fence_branch else 'refs/heads/' || epoch.fence_branch end,
    'refs/wallie/fences/' || epoch.id
  from public.session_pr_epochs epoch join fixture_sessions on fixture_sessions.id = epoch.session_id;

select results_eq($$select kind, count(*) from allocated group by kind order by kind$$,
  $$select 'checkpoint', count(*) from fixture_sessions cross join unnest(writes) wrote where wrote
    union all select 'fence', count(*) from fixture_sessions where true = any(writes)
    union all select 'successor fence', count(*) from fixture_sessions where true = any(writes) and ending <> 'open'$$,
  'every attempt with new code allocates a checkpoint ref, and every first or successor pull request a fence ref');

-- Fix: 980924c5 (#623)
select is_empty($$select kind, ref from allocated where not starts_with(ref, expected) and kind = 'checkpoint'$$,
  'no allocated checkpoint ref is a branch in the customer repository');

-- Fix: 980924c5 (#623)
select is_empty($$select kind, ref from allocated where not starts_with(ref, expected) and kind = 'fence'$$,
  'no fence ref allocated for a first pull request is a branch in the customer repository');

-- Fix: 980924c5 (#623)
select is_empty($$select kind, ref from allocated where not starts_with(ref, expected) and kind = 'successor fence'$$,
  'no fence ref allocated for a successor pull request is a branch in the customer repository');

select * from finish();
rollback;
