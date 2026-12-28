-- Several people start the same session at the same moment. The first enqueue stays uncommitted
-- until the others wait for it, so the fixture workspace is committed through dblink and deleted
-- at the end.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();

create function pg_temp.sei_id(slot integer) returns uuid language sql immutable as $$
  select ('a3063915-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create temp table caller(place integer, connection text);
insert into caller select place, 'sei_' || place from generate_series(1, 4) place;
do $$
declare name text;
begin
  for name in select connection from caller loop
    perform extensions.dblink_connect(name, coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
      'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
    perform extensions.dblink_exec(name, format('set application_name = %L; set statement_timeout = ''15s''; set "request.jwt.claim.role" = ''service_role''', name));
  end loop;
end;
$$;
create function pg_temp.remove_fixture() returns void language sql as $$
  select extensions.dblink_exec('sei_1', format('delete from public.workspaces where id = %L', pg_temp.sei_id(1)));
  select extensions.dblink_exec('sei_1', format('delete from auth.users where id = %L', pg_temp.sei_id(2)));
$$;
select pg_temp.remove_fixture();
-- The connection reservation keeps the queue from claiming the jobs that the callers create.
select extensions.dblink_exec('sei_1', format($fixture$
  insert into auth.users(id, email) values (%2$L, 'enqueue-race@example.test');
  insert into public.workspaces(id, slug, name) values (%1$L, 'enqueue-race-invariants', 'Enqueue race');
  insert into public.workspace_members(id, workspace_id, user_id, kind, role) values (%3$L, %1$L, %2$L, 'human', 'owner');
  insert into public.workspace_sandbox_connection_mutations(workspace_id, provider, expires_at)
  select %1$L, provider, now() + interval '1 hour' from unnest(array['vercel', 'e2b', 'daytona']) provider;
  insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
  select %4$L, workspace_id, id, 'Race', true from public.factories where workspace_id = %1$L and is_default;
  insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
  values (%5$L, %4$L, %1$L, 1, 'stage-1', 'Stage', 'Prompt')
$fixture$, pg_temp.sei_id(1), pg_temp.sei_id(2), pg_temp.sei_id(3), pg_temp.sei_id(4), pg_temp.sei_id(5)));

-- An enqueue by the given caller, told apart by its trigger and requester.
create function pg_temp.enqueue(target uuid, place integer) returns text language sql as $$
  select format('select row_to_json(queued)::text from public.enqueue_session_job_with_run(%L, %L, %L, %L, %L, ''codex'', ''gpt-5.5'', %L) queued',
    target, pg_temp.sei_id(1), pg_temp.sei_id(5), case when place % 2 = 0 then pg_temp.sei_id(3) end,
    (array['assignment', 'manual_retry', 'manual_run', 'assignment'])[place], (array['project', 'code'])[1 + place / 3])
$$;

create temp table answer(race text, first_ending text, place integer, waited boolean, queued jsonb, refusal text);
create temp table outcome(race text, active jsonb, runs jsonb);
do $$
declare shape record; target uuid; who record; deadline timestamptz; ready boolean; reply text; answers jsonb;
begin
  for shape in select callers, first_ending, previous from generate_series(2, 4) callers, unnest(array['commit', 'rollback']) first_ending,
    unnest(array['canceled', 'error']) previous loop
    -- A committed session whose earlier work has ended.
    select result::uuid into target from extensions.dblink('sei_1', format('select session_id::text from public.create_session_with_first_job(%L, %L, ''Race'',
      ''Generated'', ''codex'', ''gpt-5.5'', selected_pipeline_id => %L)', pg_temp.sei_id(1), pg_temp.sei_id(3), pg_temp.sei_id(4))) remote(result text);
    perform extensions.dblink_exec('sei_1', format('begin; set local session_replication_role = replica;
      update public.agent_runs set status = %1$L, attempt_count = 1 where session_id = %2$L;
      update public.agent_jobs set status = %1$L, attempt_count = 1 where session_id = %2$L; commit', shape.previous, target));

    perform extensions.dblink_exec('sei_1', 'begin');
    for who in select * from caller where place <= shape.callers order by place loop
      perform extensions.dblink_send_query(who.connection, pg_temp.enqueue(target, who.place));
      deadline := clock_timestamp() + interval '10 seconds';
      loop
        perform pg_stat_clear_snapshot();
        ready := extensions.dblink_is_busy(who.connection) = 0;
        exit when ready or exists (select 1 from pg_catalog.pg_stat_activity where application_name = who.connection and wait_event_type = 'Lock');
        if clock_timestamp() > deadline then raise exception 'A caller neither waited nor finished.'; end if;
        perform pg_sleep(0.002);
      end loop;
      insert into answer values (shape::text, shape.first_ending, who.place, not ready);
      if who.place = 1 then
        select result into reply from extensions.dblink_get_result('sei_1') remote(result text);
        perform * from extensions.dblink_get_result('sei_1') remote(result text);
        update answer set queued = reply::jsonb where race = shape::text and place = 1;
      end if;
    end loop;
    perform extensions.dblink_exec('sei_1', shape.first_ending);
    for who in select * from caller where place between 2 and shape.callers order by place loop
      reply := null;
      select result into reply from extensions.dblink_get_result(who.connection, false) remote(result text);
      update answer set queued = reply::jsonb,
        refusal = nullif(split_part(extensions.dblink_error_message(who.connection), E'\n', 1), 'OK')
      where race = shape::text and place = who.place;
      perform * from extensions.dblink_get_result(who.connection, false) remote(result text);
    end loop;
    insert into outcome select shape::text,
      (select result::jsonb from extensions.dblink('sei_1', format('select coalesce(json_agg(id), ''[]'')::text from public.agent_jobs
        where session_id = %L and status in (''queued'', ''started'', ''running'')', target)) remote(result text)),
      (select result::jsonb from extensions.dblink('sei_1', format('select coalesce(json_agg(id), ''[]'')::text from public.agent_runs
        where session_id = %L and status in (''queued'', ''started'', ''running'')', target)) remote(result text));
  end loop;
exception when others then
  insert into answer(race, refusal) values ('fixture', sqlerrm);
end;
$$;

-- Fix: a3063915 (#59)
select is_empty($$select race, place, refusal, queued, active, runs from answer left join outcome using (race)
    where (first_ending = 'rollback' and place = 1) is not true and (refusal is not null
      or active is distinct from jsonb_build_array(queued -> 'job_id') or runs is distinct from jsonb_build_array(queued -> 'run_id'))$$,
  'however many callers enqueue one session at once, each that commits gets the same single active job and its single queued run');
select is_empty($$select race, count(*) from answer where (first_ending = 'rollback' and place = 1) is not true
    group by race having count(*) filter (where (queued ->> 'created')::boolean) is distinct from 1$$,
  'of the callers that commit, exactly one reports that it created the work');
select ok((select count(*) = 36 and bool_and(waited = (place > 1)) from answer), 'in every race the later callers waited for the first');

do $$ begin perform extensions.dblink_exec('sei_1', 'rollback'); exception when others then null; end; $$;
select pg_temp.remove_fixture();
select extensions.dblink_disconnect(connection) from caller;
select * from finish();
rollback;
