-- A repository keeps its row and GitHub's numeric ID when it is renamed. Sessions
-- that started under the old name carry on: the name saved with their Git lineage
-- is history, and every later step uses the connected repository's current name.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role='service_role';
\ir fixtures/canonical_pr.psql

\set workspace '''b1b2c3d4-0001-4000-8000-000000000001'''
\set member '''c1b2c3d4-0001-4000-8000-000000000001'''
\set repository '''12b2c3d4-0001-4000-8000-000000000001'''

-- Runs one step on its own, so a refused step shows its reason and the next still runs.
create function pg_temp.step(statement text) returns text language plpgsql as $$
declare result text;
begin
  execute statement into result;
  return coalesce(result,'null');
exception when others then return sqlstate||': '||sqlerrm;
end;
$$;
create function pg_temp.rename_repository(p_full_name text) returns void language sql as $$
  update public.github_repositories set full_name=p_full_name,name=split_part(p_full_name,'/',2),
    html_url='https://github.com/'||p_full_name where id='12b2c3d4-0001-4000-8000-000000000001';
$$;
create temp table rename_cases(label text primary key,session_id uuid,job_id uuid,pr_number integer);
create function pg_temp.new_case(p_label text,p_number integer) returns void language plpgsql as $$
declare created record;
begin
  select * into strict created from public.create_session_with_first_job('b1b2c3d4-0001-4000-8000-000000000001',
    'c1b2c3d4-0001-4000-8000-000000000001',p_label,'Keep going after a rename','codex','gpt-5.5',null,null,
    '12b2c3d4-0001-4000-8000-000000000001',null);
  insert into rename_cases values(p_label,created.session_id,created.job_id,p_number);
end;
$$;
create function pg_temp.current_run(p_label text) returns uuid language sql as $$
  select r.id from public.agent_runs r join rename_cases c on c.job_id=r.agent_job_id
    where c.label=p_label and r.status='running';
$$;
create function pg_temp.request_changes(p_label text) returns void language plpgsql as $$
declare owner public.sessions; queued record;
begin
  select s.* into strict owner from public.sessions s join rename_cases c on c.session_id=s.id where c.label=p_label;
  select * into strict queued from public.reject_session_stage(owner.id,owner.workspace_id,owner.current_artifact_version,
    'Revise it','codex','gpt-5.5',owner.current_stage_id,owner.current_artifact_id,'project',
    'c1b2c3d4-0001-4000-8000-000000000001');
  update rename_cases set job_id=queued.job_id where label=p_label;
end;
$$;
-- The worker's publication of the canonical pull request, with the URL GitHub answers with.
create function pg_temp.sync(p_label text,p_url_name text) returns text language plpgsql as $$
declare fixture rename_cases; claim uuid; op public.session_pr_operations; url text;
begin
  select * into strict fixture from rename_cases where label=p_label;
  update public.session_pr_sync set next_attempt_at=clock_timestamp()-interval '1 second'
    where session_id=fixture.session_id and status='error';
  claim:=public.claim_session_pr_sync(fixture.session_id);
  if claim is null then return (select status||' '||last_error_code from public.session_pr_sync where session_id=fixture.session_id); end if;
  select * into strict op from public.session_pr_operations where claim_id=claim;
  url:='https://github.com/'||p_url_name||'/pull/'||fixture.pr_number;
  if not public.finish_session_pr_sync(op.id,claim,op.desired_sha,op.desired_fence_sha,fixture.pr_number,url,'open',false,
    op.desired_sha,clock_timestamp(),public.begin_session_pr_sync_observation(op.id,claim,fixture.pr_number,url)) then return 'not finished'; end if;
  return (select status from public.session_pr_sync where session_id=fixture.session_id);
end;
$$;
create function pg_temp.pr_urls(p_label text) returns text[] language sql as $$
  select array[epoch.pr_url,link.pull_request_url] from rename_cases c
    join public.session_pr_sync sync using(session_id) join public.session_pr_epochs epoch on epoch.id=sync.current_epoch_id
    left join public.session_pull_requests link on link.session_id=c.session_id where c.label=p_label;
$$;

create temp table policy as select * from public.save_delivery_policy(:workspace,
  (select id from public.pipelines where workspace_id=:workspace and is_default),'a1b2c3d4-0001-4000-8000-000000000001',0,
  '{"version":1,"deliveryMode":"code","requiredChecks":["CI"],"minimumApprovals":1,"requireCodeOwnerReview":false,
    "requireResolvedThreads":true,"requiredEvidence":["tests"],"freshnessSeconds":3600,"requireArtifactApprovalForDelivery":true}');

-- Sessions at four points of their work when the repository is renamed.
select pg_temp.new_case('open pull request',701);
select pg_temp.new_case('next job queued',702);
select pg_temp.new_case('agent running',703);
select pg_temp.new_case('pull request pending',704);
create temp table old_name as select full_name from public.github_repositories where id=:repository;
do $$
declare fixture rename_cases;
begin
  for fixture in select * from rename_cases order by pr_number loop
    perform pg_temp.pr_start(fixture.job_id);
    if fixture.label='agent running' then continue; end if;
    perform pg_temp.pr_publish(fixture.job_id,pg_temp.current_run(fixture.label),repeat('b',40));
    if fixture.label='pull request pending' then continue; end if;
    if pg_temp.sync(fixture.label,(select full_name from old_name))<>'synced' then raise exception 'Fixture sync failed'; end if;
  end loop;
  perform pg_temp.request_changes('next job queued');
end;
$$;
create temp table saved_lineage as
  select session_id,repository_id,repository_full_name from public.session_git_roots where session_id in (select session_id from rename_cases);

-- The refresh of a member who reloads the connected repositories, then another
-- repository of the same workspace taking over the freed name.
select pg_temp.rename_repository('renamed-org/new-name');
update public.github_repositories set full_name=(select full_name from old_name)
  where id='12b2c3d4-0002-4000-8000-000000000002';

-- Execution: the next job, a running agent's output, and checkpoint adoption.
select is(pg_temp.step($$select pg_temp.pr_start(job_id) is not null from rename_cases where label='next job queued'$$),
  'true','a job queued before the rename starts and binds its Git input to the renamed repository');
select is(pg_temp.step(format($$select pg_temp.pr_publish(job_id,%L,repeat('c',40)) is not null from rename_cases where label='next job queued'$$,
  pg_temp.current_run('next job queued'))),'true','the output of the next job is saved and accepted');
select is(pg_temp.step(format($$select pg_temp.pr_publish(job_id,%L,repeat('b',40)) is not null from rename_cases where label='agent running'$$,
  pg_temp.current_run('agent running'))),'true','an agent that ran during the rename keeps its output');

-- Publication: the first pull request of a session, and one that is already open.
select is(pg_temp.step($$select pg_temp.sync('pull request pending','renamed-org/new-name')$$),'synced',
  'the first pull request opens in the renamed repository');
select is(pg_temp.step($$select pg_temp.sync('next job queued','renamed-org/new-name')$$),'synced',
  'an open pull request receives the next version');
select is(pg_temp.pr_urls('next job queued'),array_fill('https://github.com/renamed-org/new-name/pull/702'::text,array[2]),
  'the saved links follow the rename');

-- The webhook's observation of a pull request that was opened under the old name.
create temp table observation as select public.begin_session_pr_observation(:workspace,:repository,epoch.branch_name,701) as id
  from rename_cases join public.session_pr_epochs epoch using(session_id) where label='open pull request';
select is(pg_temp.step(format($$select public.finish_session_pr_observation(%L,
  'https://github.com/other/app/pull/701','open',false,repeat('b',40),clock_timestamp())$$,(select id from observation))),
  '22023: Invalid canonical PR snapshot.','a pull request of another repository is refused');
select is(pg_temp.step(format($$select public.finish_session_pr_observation(%L,
  'https://github.com/renamed-org/new-name/pull/999','open',false,repeat('b',40),clock_timestamp())$$,(select id from observation))),
  '22023: Invalid canonical PR snapshot.','another pull request of the renamed repository is refused');
select is(pg_temp.step(format($$select public.finish_session_pr_observation(%L,
  'https://github.com/renamed-org/new-name/pull/701','open',false,repeat('b',40),clock_timestamp())$$,(select id from observation))),
  'true','a webhook for the renamed repository updates the pull request');
select is(pg_temp.pr_urls('open pull request'),array_fill('https://github.com/renamed-org/new-name/pull/701'::text,array[2]),
  'the webhook moves the saved links to the new name');
select is(pg_temp.pr_failure_state($$update public.session_pr_epochs set pr_url='https://github.com/other/app/pull/701' where pr_number=701$$),
  '23514','a saved pull request still cannot move to another repository');
select is(pg_temp.pr_failure_state($$update public.session_pr_epochs set pr_number=999 where pr_number=701$$),
  '23514','a saved pull request still cannot change its number');

-- Readiness and merge read GitHub under the current name.
select is(pg_temp.step($$select pg_temp.sync('open pull request','renamed-org/new-name')$$),'synced','the observed pull request settles');
select public.enqueue_session_pr_refresh(:workspace,session_id) from rename_cases where label='open pull request';
update public.session_pr_refresh_queue set next_attempt_at=clock_timestamp()+interval '1 hour'
  where session_id<>(select session_id from rename_cases where label='open pull request');
create temp table refresh as select public.claim_github_pr_refresh(:workspace) as claim;
select is((select claim->>'repository_full_name' from refresh),'renamed-org/new-name','checks are read from the renamed repository');
select is(pg_temp.step(format($$select public.finish_github_pr_refresh((select session_id from rename_cases where label='open pull request'),
  %L,repeat('b',40),repeat('a',40),'{"githubAccess":"available","checks":"passed"}')$$,(select claim->>'claim_token' from refresh))),
  'true','checks read under the new name are recorded');
create temp table decision as
  select public.record_pr_verification_observation(observed.workspace_id,observed.session_id,observed.policy_revision_id,
    observed.repository_id,observed.repository_full_name,observed.pr_epoch_id,observed.pr_number,observed.head_sha,observed.base_sha,
    observed.checkpoint_run_id,observed.artifact_review_revision,'readiness',
    '{"githubAccess":"available","checks":"passed","reviews":"passed","evidence":"passed","threads":"passed"}',clock_timestamp()) as saved
  from public.session_pr_verification_observations observed where observed.source='github' and observed.pr_number=701;
create temp table ready as select result.id from decision
  cross join lateral public.record_pr_verification_result((saved).id,'ready','[]') result;
select is((select is_current from public.session_pr_verification_currentness join ready using(id)),true,
  'a readiness result of the renamed repository is current');

-- Lineage is history, and identity is still the repository row.
select results_eq($$select session_id,repository_id,repository_full_name from public.session_git_roots
    where session_id in (select session_id from rename_cases) order by session_id$$,
  'select * from saved_lineage order by session_id','the saved lineage keeps the name it was recorded with');
select is((select count(*) from public.session_pr_sync join rename_cases using(session_id) where last_error_code='repository_unavailable'),
  0::bigint,'no session reports the repository as unavailable');
select pg_temp.request_changes('pull request pending');
update public.agent_jobs set status='running',attempt_count=1,
  git_continuity_release_revision=(select revision from public.get_git_continuity_release_state())
  where id=(select job_id from rename_cases where label='pull request pending');
create temp table other_repository as select public.start_session_job_attempt(job.id,1,owner.current_stage_id,
    owner.current_artifact_version,'codex','gpt-5.5','project','wallie/other-repository') as run_id,job.id as job_id
  from rename_cases fixture join public.agent_jobs job on job.id=fixture.job_id
  join public.sessions owner on owner.id=fixture.session_id where fixture.label='pull request pending';
select is((select pg_temp.pr_failure_state(format($$select public.pin_session_job_git_input(%L,1,%L,
    '12b2c3d4-0002-4000-8000-000000000002','main',repeat('b',40))$$,job_id,run_id)) from other_repository),'23514',
  'the repository that took the old name is not the session''s repository');

select * from finish();
rollback;
