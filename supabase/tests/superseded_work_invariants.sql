-- What may still happen to work after something else has replaced it, driven through the real RPCs.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

-- A started attempt whose source and artifact wait to be published.
create function pg_temp.publishing(title text) returns table(session_id uuid, job_id uuid, run_id uuid) language plpgsql as $$
begin
  session_id := pg_temp.new_session(title, null, pg_temp.fx(6));
  job_id := (pg_temp.claim(session_id)).id;
  run_id := pg_temp.start(session_id, 'wallie/' || session_id);
  perform public.pin_session_job_git_input(job_id, 1, run_id, pg_temp.fx(6), 'main', repeat('a', 40));
  if public.prepare_run_source_and_checkpoint_publication(run_id, pg_temp.fx(6), 'main', repeat('a', 40), repeat('b', 40), '',
      encode(sha256('source'), 'hex'), encode('source', 'base64'), 0, 'Generated artifact', null, 1, 1) is not true then
    raise exception 'The fixture did not prepare its publication.';
  end if;
  return next;
end;
$$;

-- Fix: 040f729c (#1136)
do $$
declare shape record; target record; claims integer; settled text; violations violation[] := '{}'; cases text[] := '{}';
begin
  for shape in select change, held from unnest(array['none', 'canceled', 'archived', 'job failed', 'run failed', 'attempt replaced', 'stage advanced',
      'newer artifact', 'branch changed', 'repository archived', 'installation suspended', 'workspace deleted']) change,
    unnest(array['waiting', 'being published', 'lease expired']) held loop
    begin
      target := pg_temp.publishing(shape::text);
      if shape.held <> 'waiting' then
        if public.claim_session_checkpoint_publication(target.run_id) is null then raise exception 'The fixture was not claimed.'; end if;
        if shape.held = 'lease expired' then
          update public.session_checkpoint_publications set lease_expires_at = now() - interval '1 second' where run_id = target.run_id;
        end if;
      end if;
      -- Direct writes stand for transitions that a guard refuses while the attempt is open.
      set local session_replication_role = replica;
      case shape.change
        when 'none' then null;
        when 'canceled' then update public.agent_jobs set status = 'canceled' where id = target.job_id;
        when 'archived' then update public.sessions set archived_at = now() where id = target.session_id;
        when 'job failed' then update public.agent_jobs set status = 'error' where id = target.job_id;
        when 'run failed' then update public.agent_runs set status = 'error' where id = target.run_id;
        when 'attempt replaced' then update public.agent_jobs set attempt_count = 2 where id = target.job_id;
        when 'stage advanced' then update public.sessions set current_stage_id = pg_temp.fx(12) where id = target.session_id;
        when 'newer artifact' then update public.sessions set current_artifact_version = 1 where id = target.session_id;
        when 'branch changed' then update public.agent_runs set branch_name = 'other' where id = target.run_id;
        when 'repository archived' then update public.github_repositories set is_archived = true where id = pg_temp.fx(6);
        when 'installation suspended' then update public.github_installations set suspended = true where id = pg_temp.fx(5);
        when 'workspace deleted' then update public.workspaces set deletion_requested_at = now() where id = pg_temp.fx(2);
      end case;
      set local session_replication_role = origin;
      perform public.claim_session_checkpoint_publication(target.run_id);
      select status into settled from public.session_checkpoint_publications where run_id = target.run_id;
      raise exception 'undo' using errcode = 'P0777';
    exception when sqlstate 'P0777' then null;
    end;
    cases := cases || shape::text;
    if settled is distinct from (case when shape.change = 'none' then 'claimed' else 'stale' end) then
      violations := violations || row('settle', shape::text, 'one claim left it ' || settled)::violation;
    end if;
  end loop;
  insert into violation select * from unnest(violations);
  insert into tried select 'settle', unnest(cases);
exception when others then insert into violation values ('settle', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'settle'$$,
  'one claim of a checkpoint publication that something has superseded settles it for good, and a current one stays claimable');

-- Fix: 24febae2 (#229)
do $$
declare shape record; target uuid; job public.agent_jobs; before jsonb; after jsonb; run uuid; violations violation[] := '{}'; cases text[] := '{}';
begin
  for shape in select status, run_status from unnest(enum_range(null::public.agent_job_status)) status,
    unnest(array['queued', 'canceled', 'missing']) run_status loop
    begin
      target := pg_temp.new_session('Start ' || shape::text);
      job := pg_temp.claim(target);
      -- The job changes between its claim and its start; the sweep saw a waiting run, or none yet.
      set local session_replication_role = replica;
      update public.agent_jobs set status = shape.status where id = job.id;
      if shape.run_status = 'missing' then delete from public.agent_runs where agent_job_id = job.id;
      else update public.agent_runs set status = shape.run_status::public.agent_run_status where agent_job_id = job.id; end if;
      set local session_replication_role = origin;
      before := pg_temp.stored(target);
      run := public.start_session_job_attempt(job.id, job.attempt_count, pg_temp.fx(11), 0, 'codex', 'gpt-5.5', 'project');
      after := pg_temp.stored(target);
      raise exception 'undo' using errcode = 'P0777';
    exception when sqlstate 'P0777' then null;
    end;
    cases := cases || shape::text;
    if (run is not null) <> (shape.status in ('started', 'running')) or (run is null and after is distinct from before) then
      violations := violations || row('start', shape::text, case when run is null then 'no run started' else 'a run started' end)::violation;
    end if;
  end loop;
  insert into violation select * from unnest(violations);
  insert into tried select 'start', unnest(cases);
exception when others then insert into violation values ('start', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'start'$$,
  'a claimed job starts a run exactly while it is still started or running; after any other change nothing starts and nothing is written');

select results_eq($$select rule, count(*) >= 15 from tried group by rule order by rule$$,
  $$values ('settle', true), ('start', true)$$, 'each rule was tried on every generated case');
select * from finish();
rollback;
