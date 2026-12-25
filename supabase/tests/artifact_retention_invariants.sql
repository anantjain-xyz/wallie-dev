-- Rules for the artifact a session points to while late workers finish, driven through the real RPCs.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

create function pg_temp.artifacts(target uuid) returns jsonb language sql as $$
  select coalesce(jsonb_object_agg(id, to_jsonb(artifact) order by id), '{}') from public.session_artifacts artifact
  where session_id = target
$$;

-- Fix: 8707ce9b (#408)
-- Two workers hold one job attempt. The first publishes; the late one then finishes in every way it can.
do $$
declare rounds integer; settled boolean; ending text; version_offset integer; target uuid; job public.agent_jobs; run uuid;
  other uuid; other_run uuid; expected integer; before jsonb; pointed uuid; accepted boolean; example text;
begin
  other := pg_temp.new_session('Another session');
  perform pg_temp.claim(other);
  other_run := pg_temp.start(other);
  for rounds, settled in select a, b from generate_series(0, 2) a, unnest(array[false, true]) b loop
    foreach ending in array array['publish', 'publish another run', 'fail', 'fail and retry', 'cancel'] loop
      for version_offset in -1..1 loop
        exit when ending !~ 'publish' and version_offset > -1;
        example := format('%s after %s rejections, settled %s, version %s', ending, rounds, settled, version_offset);
        target := pg_temp.new_session(example);
        for round in 1..rounds loop
          perform pg_temp.work_to_review(target);
          perform pg_temp.reject(target, 'Again');
        end loop;
        job := pg_temp.claim(target);
        run := pg_temp.start(target);
        select current_artifact_version into expected from public.sessions where id = target;
        if public.publish_session_job_attempt(job.id, job.attempt_count, run, expected, 'The winner') is not true then
          raise exception 'the winner did not publish: %', example;
        end if;
        if settled then perform public.complete_session_job_attempt(job.id, job.attempt_count, run); end if;
        before := pg_temp.artifacts(target);
        select current_artifact_id into pointed from public.sessions where id = target;

        accepted := false;
        case ending
          when 'publish' then
            accepted := public.publish_session_job_attempt(job.id, job.attempt_count, run, expected + version_offset, 'The loser');
          when 'publish another run' then
            accepted := public.publish_session_job_attempt(job.id, job.attempt_count, other_run, expected + version_offset, 'The loser');
          when 'fail' then perform public.fail_session_job_attempt(job.id, job.attempt_count, 'Generated', false, 0, run);
          when 'fail and retry' then perform public.fail_session_job_attempt(job.id, job.attempt_count, 'Generated', true, 0, run);
          when 'cancel' then perform public.cancel_session_job_attempts(target, pg_temp.fx(2), 'Generated');
        end case;
        insert into tried values ('retained', example);
        if accepted then insert into violation values ('retained', example, 'the late worker published'); end if;
        if pg_temp.artifacts(target) is distinct from before then
          insert into violation values ('retained', example, format('%s of %s artifacts are left',
            (select count(*) from public.session_artifacts where session_id = target), rounds + 1));
        elsif pointed is null or pointed is distinct from (select current_artifact_id from public.sessions where id = target) then
          insert into violation values ('retained', example, 'the session no longer points to the published artifact');
        end if;
      end loop;
    end loop;
  end loop;
exception when others then
  insert into violation values ('retained', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select example, problem from violation order by example$$,
  'a published artifact stays stored, unchanged and current however a late worker of the same attempt finishes');
select ok((select count(*) >= 50 from tried), 'the late worker was tried after many histories');

select * from finish();
rollback;
