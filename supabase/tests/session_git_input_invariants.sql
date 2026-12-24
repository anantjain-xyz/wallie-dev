-- Which commit and repository a job may start from, over generated review histories and every
-- state of a repository.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

create function pg_temp.commit_sha(seed text) returns text language sql immutable as $$ select md5(seed) || left(md5(seed || '-'), 8) $$;
create function pg_temp.queued_input(target uuid) returns public.session_job_git_inputs language sql as $$
  select input from public.session_job_git_inputs input join public.agent_jobs job on job.id = input.job_id
  where job.session_id = target and job.status = 'queued'
$$;
-- One attempt that checks out `input` and preserves `output`; it is published or fails.
create function pg_temp.attempt(target uuid, input text, output text, succeeds boolean) returns uuid language plpgsql as $$
declare job public.agent_jobs; run uuid; claimed uuid; retained text; source text := 'source of ' || output;
begin
  job := pg_temp.claim(target);
  run := pg_temp.start(target, 'wallie/generated-' || job.id || '-' || job.attempt_count);
  perform public.pin_session_job_git_input(job.id, job.attempt_count, run, pg_temp.fx(6), 'main', input);
  if succeeds then
    perform public.prepare_run_source_and_checkpoint_publication(run, pg_temp.fx(6), 'main', input, output, '',
      case when input <> output then encode(sha256(source::bytea), 'hex') else '' end,
      case when input <> output then encode(source::bytea, 'base64') else '' end,
      (select current_artifact_version from public.sessions where id = target), 'Artifact of ' || output);
    claimed := public.claim_session_checkpoint_publication(run);
    select retained_ref into retained from public.session_checkpoint_publications where run_id = run;
    if public.adopt_session_checkpoint_publication(run, claimed, retained, case when retained is not null then output end) is not true then
      raise exception 'The fixture did not adopt its checkpoint.';
    end if;
  else
    perform internal.prepare_session_source_delivery(run, pg_temp.fx(6), 'main', input, output, '',
      encode(sha256(source::bytea), 'hex'), encode(source::bytea, 'base64'));
    perform public.fail_session_job_attempt(job.id, job.attempt_count, 'Generated failure', true, 10, run);
  end if;
  return run;
end;
$$;

-- Fix: dd976473 (#577)
do $$
declare seed integer; target uuid; initial text; head text; output text; kind text; history text; chosen public.session_job_git_inputs;
begin
  for seed in 1..9 loop
    target := pg_temp.new_session('Git input ' || seed, null, pg_temp.fx(6));
    initial := pg_temp.commit_sha('base' || seed);
    head := initial;
    history := '';
    for step in 1..6 loop
      kind := (array['code', 'code', 'no code', 'failure'])[1 + pg_temp.pick(seed || 'output' || step, 4)];
      output := case kind when 'no code' then head else pg_temp.commit_sha(seed || 'commit' || step) end;
      if kind = 'failure' then
        perform pg_temp.attempt(target, head, output, false);
      else
        perform pg_temp.attempt(target, head, output, true);
        head := output;
        if pg_temp.pick(seed || 'decision' || step, 2) = 0 and (select current_stage_id from public.sessions where id = target) <> pg_temp.fx(14) then
          kind := kind || ' approved';
          perform pg_temp.approve(target);
        else
          kind := kind || ' rejected';
          begin
            perform pg_temp.reject(target, 'Revise');
          exception when others then
            insert into violation values ('input', concat_ws(', ', nullif(history, ''), kind), 'no next job: ' || sqlerrm);
            exit;
          end;
        end if;
      end if;
      history := concat_ws(', ', nullif(history, ''), kind);
      insert into tried values ('input', kind);
      chosen := pg_temp.queued_input(target);
      if chosen.input_sha is distinct from head or chosen.initial_base_sha is distinct from initial then
        insert into violation values ('input', history, format('the next job starts from %s', case chosen.input_sha when initial then 'the initial base' else coalesce(chosen.input_sha, 'nothing') end));
        exit;
      end if;
    end loop;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'input' order by problem like 'no next job%', length(example), example$$,
  'after any history of accepted code, results without code, failures, approvals and rejections, the next job starts from the last accepted commit');
select is((select count(distinct example) from tried where rule = 'input'), 5::bigint, 'every kind of result was followed by both decisions');

-- Every state a selected repository can be in. Only the first one may still be used.
insert into public.workspaces(id, slug, name) values (pg_temp.fx(50), 'git-input-other', 'Other');
insert into public.factories(id, workspace_id, name, slug, is_default) values (pg_temp.fx(51), pg_temp.fx(2), 'Other', 'other', false);
create temp table repository_state as
select archived, suspended, other_factory, other_workspace
from unnest(array[false, true]) archived, unnest(array[false, true]) suspended,
  unnest(array[false, true]) other_factory, unnest(array[false, true]) other_workspace;
create function pg_temp.set_repository(state repository_state) returns void language sql as $$
  update public.github_installations set suspended = state.suspended where id = pg_temp.fx(5);
  update public.github_repositories set is_archived = state.archived,
    workspace_id = pg_temp.fx(case when state.other_workspace then 50 else 2 end),
    factory_id = case when state.other_factory then pg_temp.fx(51) else (select id from public.factories where workspace_id = pg_temp.fx(2) and is_default) end
  where id = pg_temp.fx(6)
$$;

-- Fix: 45e0bb8d (#663)
do $$
declare admission text; state repository_state; target uuid; job public.agent_jobs; run uuid; action text; accepted text;
begin
  foreach admission in array array['live pipeline', 'published definition'] loop
    if admission = 'published definition' then
      perform pg_temp.publish_definition(array[pg_temp.fx(11), pg_temp.fx(12)], array['stage-1', 'stage-2']);
    end if;
    target := (select session_id from public.create_session_with_first_job(pg_temp.fx(2), pg_temp.fx(3), 'Repository', 'Generated', 'codex',
      'gpt-5.5', session_github_repository_id => pg_temp.fx(6)));
    job := pg_temp.claim(target);
    run := pg_temp.start(target, 'wallie/repository-' || job.id);
    for state in select * from repository_state loop
      foreach action in array array['pin the Git input of a job', 'create a session'] loop
        -- A live pipeline has no definition to admit; its session is stopped when the job pins its input.
        continue when action = 'create a session' and admission = 'live pipeline';
        begin
          -- The state changed after the repository was selected, whoever changed it.
          set local session_replication_role = replica;
          perform pg_temp.set_repository(state);
          set local session_replication_role = origin;
          begin
            if action = 'create a session' then
              perform public.create_session_with_first_job(pg_temp.fx(2), pg_temp.fx(3), 'Another', 'Generated', 'codex', 'gpt-5.5',
                session_github_repository_id => pg_temp.fx(6));
              accepted := 'accepted';
            else
              accepted := case when exists (select 1 from public.pin_session_job_git_input(job.id, 1, run, pg_temp.fx(6), 'main', repeat('a', 40)))
                then 'accepted' else 'ignored' end;
            end if;
          exception when others then
            accepted := 'refused';
          end;
          raise exception 'undo this state' using errcode = 'ZZ001';
        exception when sqlstate 'ZZ001' then null;
        end;
        insert into tried values ('repository', admission || ' ' || action || ' ' || accepted);
        if accepted is distinct from (case when state.archived or state.suspended or state.other_factory or state.other_workspace then 'refused' else 'accepted' end) then
          insert into violation values ('repository', format('%s, %s, %s', admission, action, to_jsonb(state)), accepted);
        end if;
      end loop;
    end loop;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'repository' order by example$$,
  'a job pins its Git input, and a published definition admits a session, only on an unarchived repository of its workspace and factory whose installation is not suspended');
select is((select count(distinct example) from tried where rule = 'repository'), 6::bigint, 'every action was both accepted and refused');

select * from finish();
rollback;
