-- A session being created while another connection saves the pipeline editor. The saves must
-- commit to be visible, so the fixture workspace is committed through dblink and deleted at the
-- end; the created sessions are always rolled back.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();

create function pg_temp.pri_id(slot integer) returns uuid language sql immutable as $$
  select ('11e1ba58-0003-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.remote(connection text, query text) returns text language plpgsql as $$
declare answer text;
begin
  select result into answer from extensions.dblink(connection, query) remote(result text);
  return answer;
end;
$$;
do $$
declare connection text;
begin
  foreach connection in array array['pri_editor', 'pri_creator'] loop
    perform extensions.dblink_connect(connection, coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
      'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
    perform pg_temp.remote(connection, 'select set_config(''request.jwt.claim.role'', ''service_role'', false)');
  end loop;
end;
$$;
create function pg_temp.remove_fixture() returns void language sql as $$
  select extensions.dblink_exec('pri_editor', format('delete from public.workspaces where id = %L', pg_temp.pri_id(1)));
  select extensions.dblink_exec('pri_editor', format('delete from auth.users where id = %L', pg_temp.pri_id(2)));
$$;
select pg_temp.remove_fixture();
select extensions.dblink_exec('pri_editor', format($fixture$
  insert into auth.users(id, email) values (%2$L, 'pipeline-race@example.test');
  insert into public.workspaces(id, slug, name) values (%1$L, 'pipeline-race-invariants', 'Pipeline race');
  insert into public.workspace_members(id, workspace_id, user_id, kind, role) values (%3$L, %1$L, %2$L, 'human', 'owner');
  insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
  select %4$L, workspace_id, id, 'Race', true from public.factories where workspace_id = %1$L and is_default;
  insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
  select ('11e1ba58-0003-4000-8000-' || lpad((10 + slot)::text, 12, '0'))::uuid, %4$L, %1$L, slot, 'stage-' || slot, 'Stage', 'Prompt'
  from generate_series(1, 3) slot
$fixture$, pg_temp.pri_id(1), pg_temp.pri_id(2), pg_temp.pri_id(3), pg_temp.pri_id(4)));

-- The save that leaves exactly these stages active.
create function pg_temp.save_query(kept integer[]) returns text language sql as $$
  select format('select public.rewrite_default_pipeline_with_approval_policy(%L, ''Race'', %L::jsonb)->>''ok''', pg_temp.pri_id(1),
    (select jsonb_agg(jsonb_build_object('id', pg_temp.pri_id(10 + slot), 'slug', 'stage-' || slot, 'name', 'Stage') order by slot)
      from unnest(kept) slot))
$$;
create temp table race(kept integer[], chosen integer[], by_pipeline boolean, waited boolean, created uuid, archived_stages text, refusal text);
do $$
declare shape record; creator_pid integer; answer race; busy boolean;
begin
  creator_pid := pg_temp.remote('pri_creator', 'select pg_backend_pid()')::integer;
  -- Every save that archives something, against every way to choose the session's stages.
  for shape in
    select kept, chosen, by_pipeline
    from (values (array[1]), (array[2]), (array[3]), (array[1, 2]), (array[1, 3]), (array[2, 3])) saved(kept)
    cross join (values (null::integer[]), (array[1, 2, 3]), (array[1]), (array[2, 3])) selection(chosen)
    cross join unnest(array[true, false]) by_pipeline
  loop
    answer := row(shape.kept, shape.chosen, shape.by_pipeline, false, null, null, null);
    perform extensions.dblink_exec('pri_editor', 'begin');
    if pg_temp.remote('pri_editor', pg_temp.save_query(shape.kept)) is distinct from 'true' then
      raise exception 'The fixture save was refused';
    end if;
    perform extensions.dblink_exec('pri_creator', 'begin');
    perform extensions.dblink_send_query('pri_creator', format(
      'select session_id::text from public.create_session_with_first_job(%L, %L, ''Race'', ''Generated'', ''codex'', ''gpt-5.5'',
        selected_pipeline_id => %L, selected_stage_ids => %L)', pg_temp.pri_id(1), pg_temp.pri_id(3),
      case when shape.by_pipeline then pg_temp.pri_id(4) end,
      (select array_agg(pg_temp.pri_id(10 + slot)) from unnest(shape.chosen) slot)));
    -- Let the creation run until it finishes or waits for the uncommitted save.
    for poll in 1..500 loop
      answer.waited := exists (select 1 from pg_catalog.pg_locks where pid = creator_pid and not granted);
      busy := extensions.dblink_is_busy('pri_creator') = 1;
      exit when answer.waited or not busy;
      perform pg_catalog.pg_sleep(0.01);
    end loop;
    perform extensions.dblink_exec('pri_editor', 'commit');
    begin
      select result into answer.created from extensions.dblink_get_result('pri_creator') remote(result uuid);
      perform * from extensions.dblink_get_result('pri_creator') remote(result text);
      answer.archived_stages := pg_temp.remote('pri_creator', format('select string_agg(stage.slug, '','' order by stage.slug)
        from public.session_selected_stages selected join public.pipeline_stages stage on stage.id = selected.stage_id
        where selected.session_id = %L and stage.archived_at is not null', answer.created));
    exception when others then
      answer.refusal := sqlstate;
      perform * from extensions.dblink_get_result('pri_creator', false) remote(result text);
    end;
    perform extensions.dblink_exec('pri_creator', 'rollback');
    insert into race select answer.*;
    if pg_temp.remote('pri_editor', pg_temp.save_query(array[1, 2, 3])) is distinct from 'true' then
      raise exception 'The fixture stages were not restored';
    end if;
  end loop;
exception when others then
  insert into race(refusal) values ('fixture: ' || sqlerrm);
end;
$$;

-- Fix: 11e1ba58 (#369)
select is_empty($$select kept, chosen, by_pipeline, archived_stages from race where archived_stages is not null$$,
  'a session created while a pipeline save commits never selects a stage that the save archived');
select is_empty($$select * from race where refusal is distinct from
    case when chosen <@ kept or (chosen is null and kept is not null) then null else 'P0003' end or not waited$$,
  'each racing creation waited, then used the remaining stages or was refused for naming an archived one');

do $$ begin perform extensions.dblink_exec('pri_editor', 'rollback'); exception when others then null; end; $$;
do $$ begin perform extensions.dblink_exec('pri_creator', 'rollback'); exception when others then null; end; $$;
select pg_temp.remove_fixture();
select extensions.dblink_disconnect('pri_editor'), extensions.dblink_disconnect('pri_creator');
select * from finish();
rollback;
