-- When the final approval of a session with a code delivery policy may pass, over generated
-- histories of readiness decisions and GitHub refreshes. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

select revision > 0 as policy_saved from public.save_delivery_policy(pg_temp.fx(2), pg_temp.fx(4), pg_temp.fx(1), 0, jsonb_build_object('version', 1,
  'deliveryMode', 'code', 'requiredChecks', jsonb_build_array('CI'), 'minimumApprovals', 1, 'requireCodeOwnerReview', false,
  'requireResolvedThreads', true, 'requiredEvidence', jsonb_build_array('tests'), 'freshnessSeconds', 3600,
  'requireArtifactApprovalForDelivery', true));

-- A session of one stage whose accepted commit is on a synchronized pull request.
create temp table delivery as select pg_temp.new_session('Delivery', array[pg_temp.fx(11)], pg_temp.fx(6)) as id;
do $$
declare target uuid := (select id from delivery); job public.agent_jobs; run uuid; claimed uuid; retained text; sync public.session_pr_operations;
begin
  job := pg_temp.claim(target);
  run := pg_temp.start(target, 'wallie/delivery');
  perform public.pin_session_job_git_input(job.id, 1, run, pg_temp.fx(6), 'main', repeat('a', 40));
  perform public.prepare_run_source_and_checkpoint_publication(run, pg_temp.fx(6), 'main', repeat('a', 40), repeat('b', 40), '',
    encode(sha256('source'::bytea), 'hex'), encode('source'::bytea, 'base64'), 0, 'Delivered artifact');
  claimed := public.claim_session_checkpoint_publication(run);
  select retained_ref into retained from public.session_checkpoint_publications where run_id = run;
  perform public.adopt_session_checkpoint_publication(run, claimed, retained, repeat('b', 40));
  perform public.claim_session_pr_sync(target);
  select * into strict sync from public.session_pr_operations where session_id = target and status = 'claimed';
  if public.finish_session_pr_sync(sync.id, sync.claim_id, sync.desired_sha, sync.desired_fence_sha, 505, 'https://github.com/fixture/generated/pull/505',
    'open', false, sync.desired_sha, now(), public.begin_session_pr_sync_observation(sync.id, sync.claim_id, 505,
      'https://github.com/fixture/generated/pull/505')) is not true then raise exception 'The fixture did not synchronize its pull request.'; end if;
end;
$$;
create function pg_temp.refresh() returns void language plpgsql as $$
declare claimed jsonb;
begin
  perform public.enqueue_session_pr_refresh(pg_temp.fx(2), (select id from delivery));
  claimed := public.claim_github_pr_refresh(pg_temp.fx(2));
  if public.finish_github_pr_refresh((select id from delivery), (claimed ->> 'claim_token')::uuid, repeat('b', 40), repeat('a', 40),
    jsonb_build_object('version', 1, 'githubAccess', 'available', 'checks', 'passed', 'reviews', 'passed', 'threads', 'passed',
      'mergeability', 'passed', 'protection', 'verified', 'blockers', '[]'::jsonb, 'pr', jsonb_build_object('number', 505, 'state', 'open',
      'draft', false, 'headSha', repeat('b', 40), 'baseSha', repeat('a', 40), 'updatedAt', now()))) is not true then
    raise exception 'The fixture did not refresh its pull request.';
  end if;
end;
$$;
-- What the evaluator records: a decision about the latest GitHub observation, or about `observation`.
create function pg_temp.decide(state text, observation uuid default null) returns void language sql as $$
  select public.record_pr_verification_result((public.record_pr_verification_observation(github.workspace_id, github.session_id,
    github.policy_revision_id, github.repository_id, github.repository_full_name, github.pr_epoch_id, github.pr_number, github.head_sha,
    github.base_sha, github.checkpoint_run_id, github.artifact_review_revision, 'readiness',
    jsonb_build_object('githubAccess', 'available', 'checks', 'passed', 'reviews', 'passed', 'evidence', 'passed', 'threads', 'passed',
      'sourceObservationId', coalesce(observation, github.id)), now())).id, decide.state::public.pr_readiness_state, '[]')
  from public.session_pr_refresh_queue queue join public.session_pr_verification_observations github on github.id = queue.last_observation_id
  where queue.session_id = (select id from delivery)
$$;
select pg_temp.refresh();

-- Every history of one or two events, and longer generated ones. Code delivery cannot be 'not_applicable'.
create temp table event as select row_number() over () as place, name from unnest(
  enum_range(null::public.pr_readiness_state)::text[] || array['ready for an older observation', 'refresh']) name
where name <> 'not_applicable';
create temp table history as
select array[name] as events from event
union select array[earlier.name, later.name] from event earlier, event later
union select array(select case when pg_temp.pick(seed || 'ready' || step, 2) = 0 then 'ready'
    else (select name from event where place = 1 + pg_temp.pick(seed || 'event' || step, 8)) end from generate_series(1, 3 + seed % 4) step)
  from generate_series(1, 40) seed;

-- Fix: 452ddf5a (#644)
do $$
declare generated record; event text; newest text; outcome text;
begin
  for generated in select events from history loop
    newest := null;
    begin
      foreach event in array generated.events loop
        if event = 'refresh' then
          perform pg_temp.refresh();
          newest := null;
        else
          perform pg_temp.decide(split_part(event, ' for ', 1), case when event like '% for %' then pg_temp.fx(99) end);
          newest := event;
        end if;
      end loop;
      begin
        outcome := case when pg_temp.approve((select id from delivery)) = 1 then 'approved' else 'nothing approved' end;
      exception when others then
        outcome := sqlstate;
      end;
      raise exception 'undo this history' using errcode = 'ZZ001';
    exception when sqlstate 'ZZ001' then
      insert into tried values ('gate', outcome);
      if outcome is distinct from (case when newest = 'ready' then 'approved' else 'PT428' end) then
        insert into violation values ('gate', array_to_string(generated.events, ', '), outcome);
      end if;
    end;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'gate' order by length(example), example$$,
  'after any history of decisions and refreshes, the final approval passes exactly when the newest current decision is ready');
select is((select count(distinct example) from tried where rule = 'gate'), 2::bigint, 'some histories were approved and some were refused');

select * from finish();
rollback;
