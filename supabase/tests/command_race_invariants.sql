-- Rules that must hold whichever of two concurrent commands commits first. The fixtures are
-- committed so that two other connections can see them; the last block removes them.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();
delete from public.workspaces where slug like 'race-invariants-%';
delete from auth.users where email like 'race-invariants-%';
create function pg_temp.fx(slot integer) returns uuid language sql immutable as $$
  select ('1ace0000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
-- One workspace (1000 + slot) for each race, so no race sees what an earlier one left.
insert into auth.users(id, email) select pg_temp.fx(slot), 'race-invariants-' || slot || '@example.test' from generate_series(1, 2) slot;
insert into public.workspaces(id, slug, name) select pg_temp.fx(1000 + slot), 'race-invariants-' || slot, 'Race' from generate_series(1, 40) slot;
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
select pg_temp.fx(1000 + 1000 * member + slot), pg_temp.fx(1000 + slot), pg_temp.fx(member), 'human',
  (case member when 1 then 'owner' else 'member' end)::public.member_role from generate_series(1, 40) slot, generate_series(1, 2) member;
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.fx(4000 + slot), pg_temp.fx(1000 + slot), factory.id, 'Default', true
from generate_series(1, 40) slot join public.factories factory on factory.workspace_id = pg_temp.fx(1000 + slot) and factory.is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name)
select pg_temp.fx(4000 + 1000 * position + slot), pg_temp.fx(4000 + slot), pg_temp.fx(1000 + slot), position, 'stage-' || position, 'Stage'
from generate_series(1, 40) slot, generate_series(1, 2) position;
insert into public.workspace_vercel_sandbox_connections(workspace_id, encrypted_token, team_id, project_id)
select pg_temp.fx(1000 + slot), 'original', 'team', 'project' from generate_series(1, 40) slot;
insert into public.workspace_e2b_sandbox_connections(workspace_id, encrypted_api_key) select pg_temp.fx(1000 + slot), 'original' from generate_series(1, 40) slot;
insert into public.workspace_daytona_sandbox_connections(workspace_id, encrypted_api_key) select pg_temp.fx(1000 + slot), 'original' from generate_series(1, 40) slot;
commit;

begin;
set local client_min_messages = warning; -- dblink repeats each expected refusal as a notice
create temp table violation(rule text, example text, problem text);
create temp table raced(rule text, example text, first_error text, second_error text, waited boolean);
create temp sequence race_slot;
select extensions.dblink_connect(name, coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'))
from unnest(array['race_first', 'race_second']) name;
select extensions.dblink_exec(name, format('set application_name = %L; set statement_timeout = ''15s''; set "request.jwt.claim.role" = ''service_role''', name))
from unnest(array['race_first', 'race_second']) name;
-- Runs `first` and keeps it uncommitted until `second` waits for it or is done, then commits it.
create function pg_temp.race(rule text, example text, first text, second text) returns raced language plpgsql as $$
declare result raced; deadline timestamptz := clock_timestamp() + interval '10 seconds';
begin
  result := row(rule, example, null, null, false);
  perform extensions.dblink_exec('race_first', 'begin');
  if extensions.dblink_exec('race_first', format('do %L', format('begin %s; end;', first)), false) = 'ERROR' then
    result.first_error := split_part(extensions.dblink_error_message('race_first'), E'\n', 1);
  end if;
  perform extensions.dblink_send_query('race_second', format('do %L', format('begin %s; end;', second)));
  while extensions.dblink_is_busy('race_second') = 1 and not result.waited loop
    if clock_timestamp() > deadline then raise exception 'The second command neither waited nor finished.'; end if;
    perform pg_sleep(0.002);
    perform pg_stat_clear_snapshot();
    result.waited := exists (select 1 from pg_catalog.pg_stat_activity where application_name = 'race_second' and wait_event_type = 'Lock');
  end loop;
  perform extensions.dblink_exec('race_first', 'commit');
  perform * from extensions.dblink_get_result('race_second', false) as done(status text);
  if extensions.dblink_error_message('race_second') <> 'OK' then
    result.second_error := split_part(extensions.dblink_error_message('race_second'), E'\n', 1);
  end if;
  perform * from extensions.dblink_get_result('race_second', false) as done(status text);
  insert into raced select result.*;
  return result;
end;
$$;

-- Fix: aa017b59 (#557)
do $$
declare slot integer; done raced; removal_first boolean; edit text; removal text; kept uuid[];
begin
  foreach removal_first in array array[true, false] loop
    slot := nextval('race_slot');
    edit := format('if public.rewrite_default_pipeline(%L, ''Edited'', %L) ->> ''ok'' <> ''true'' then raise exception ''refused''; end if',
      pg_temp.fx(1000 + slot), jsonb_build_array(
        jsonb_build_object('id', pg_temp.fx(5000 + slot), 'slug', 'stage-1', 'name', 'One', 'approverMemberIds', array[pg_temp.fx(3000 + slot)])));
    removal := format('perform public.remove_workspace_member(%L, %L)', pg_temp.fx(3000 + slot), pg_temp.fx(1000 + slot));
    done := pg_temp.race('approver', case when removal_first then 'removal, edit' else 'edit, removal' end,
      case when removal_first then removal else edit end, case when removal_first then edit else removal end);
    select approver_member_ids into kept from public.pipeline_stages where id = pg_temp.fx(5000 + slot);
    if kept <> '{}' or exists (select 1 from public.workspace_members where id = pg_temp.fx(3000 + slot) and is_active) then
      insert into violation values ('approver', done.example, format('removed member left as approver: %s; errors: %s, %s', kept <> '{}', done.first_error, done.second_error));
    end if;
    -- The edit is refused only when the removal committed first.
    if done.first_error is not null or done.second_error is distinct from (case when removal_first then 'ERROR:  refused' end) then
      insert into violation values ('approver', done.example, format('unexpected outcome: %s, %s', done.first_error, done.second_error));
    end if;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'approver'$$,
  'whichever of a pipeline edit and a member removal commits first, the removed member approves no stage');

-- Fix: 40814b1e (#654)
do $$
declare slot integer; done raced; target text; save_first boolean; edit text; save text;
begin
  foreach save_first in array array[true, false] loop
    foreach target in array array['rework', 'land'] loop
      slot := nextval('race_slot');
      edit := format('perform public.rewrite_default_pipeline(%L, ''Edited'', %L)', pg_temp.fx(1000 + slot),
        jsonb_build_array(jsonb_build_object('id', pg_temp.fx(5000 + slot), 'slug', 'stage-1', 'name', 'One')));
      save := format('perform public.save_factory_linear_stage_routing(%L, %L, %L, %L, %L)', pg_temp.fx(1000 + slot),
        (select id from public.factories where workspace_id = pg_temp.fx(1000 + slot) and is_default), pg_temp.fx(1),
        case target when 'rework' then 'stage-2' else 'stage-1' end, case target when 'land' then 'stage-2' end);
      done := pg_temp.race('routing', target || case when save_first then ', save first' else ', edit first' end,
        case when save_first then save else edit end, case when save_first then edit else save end);
      insert into violation select 'routing', done.example, format('routing points to %s, which the pipeline edit archived', stage.slug)
      from public.factory_linear_stage_routing routing join public.pipeline_stages stage on stage.workspace_id = routing.workspace_id
        and stage.slug in (routing.rework_stage_slug, routing.land_stage_slug) and stage.archived_at is not null
      where routing.workspace_id = pg_temp.fx(1000 + slot);
      if done.first_error is not null or (save_first and done.second_error is not null)
        or not exists (select 1 from public.pipeline_stages where id = pg_temp.fx(6000 + slot) and archived_at is not null) then
        insert into violation values ('routing', done.example, concat('the edit did not archive the stage: ', done.first_error, done.second_error));
      end if;
    end loop;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'routing'$$,
  'whichever of a routing save and a pipeline edit commits first, routing never keeps a stage that the edit archived');

-- Fix: 9e530929 (#560)
do $$
declare slot integer; done raced; shape record; admission text; deletion text;
begin
  for shape in select * from unnest(array[true, false]) deletion_first, (values
      ('session', 'insert into public.sessions(workspace_id, factory_id, pipeline_id, current_stage_id, number, title)
        select workspace_id, factory_id, id, %4$L, 1, ''Late'' from public.pipelines where id = %3$L'),
      ('sandbox check', 'insert into public.sandbox_capability_checks(workspace_id) values (%1$L)'),
      ('Codex sign-in', 'insert into public.codex_device_auth_flows(user_id, workspace_id, sandbox_id, command_id, expires_at)
        values (%2$L, %1$L, ''late'', ''late'', now() + interval ''1 hour'')'),
      ('attachment', 'insert into public.session_attachments(workspace_id, original_filename, content_type, size_bytes, storage_path, expires_at)
        values (%1$L, ''late.png'', ''image/png'', 1, %1$L || ''/late.png'', now() + interval ''1 hour'')'),
      ('credential save', 'update public.workspace_e2b_sandbox_connections set encrypted_api_key = ''late'' where workspace_id = %1$L'),
      ('credential mutation', 'insert into public.workspace_sandbox_connection_mutations(workspace_id, provider) values (%1$L, ''e2b'')'),
      ('sandbox reservation', 'perform public.begin_workspace_resource_operation(%1$L, ''sandbox'', ''e2b'', '''', '''', now() + interval ''1 hour'',
        (select connection_revision from public.workspace_e2b_sandbox_connections where workspace_id = %1$L))'),
      ('upload reservation', 'perform public.begin_workspace_resource_operation(%1$L, ''upload'', '''', %1$L || ''/late.png'', ''workspace-avatars'', now() + interval ''1 hour'')')
    ) work(name, statement) loop
    slot := nextval('race_slot');
    admission := format(shape.statement, pg_temp.fx(1000 + slot), pg_temp.fx(1), pg_temp.fx(4000 + slot), pg_temp.fx(5000 + slot));
    deletion := format('perform public.begin_workspace_deletion(%L, %L, ''Race'')', pg_temp.fx(1000 + slot), pg_temp.fx(2000 + slot));
    done := pg_temp.race('deletion', shape.name, case when shape.deletion_first then deletion else admission end,
      case when shape.deletion_first then admission else deletion end);
    insert into violation select 'deletion', shape.name, problem from (values
      (shape.deletion_first and done.second_error is distinct from 'ERROR:  Workspace deletion is in progress.', 'admitted after deletion was requested ' || coalesce(done.second_error, '')),
      (not shape.deletion_first and not done.waited, 'deletion did not wait for the admission to commit'),
      (done.first_error is not null or not shape.deletion_first and done.second_error is not null, concat('failed: ', done.first_error, done.second_error))) found(bad, problem)
    where bad;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'deletion'$$,
  'work that overlaps a deletion request is either committed before the deletion starts or refused');

-- Fix: 9e530929 (#560)
do $$
declare slot integer; done raced; shape record; tab text; revision uuid; reserve text; change text; held uuid; stored uuid;
begin
  for shape in select * from unnest(array[true, false]) reservation_first, unnest(array['vercel', 'e2b', 'daytona']) provider, unnest(array['replace', 'delete']) edit loop
    slot := nextval('race_slot');
    tab := format('public.workspace_%s_sandbox_connections', shape.provider);
    execute format('select connection_revision from %s where workspace_id = %L', tab, pg_temp.fx(1000 + slot)) into revision;
    reserve := format('perform public.begin_workspace_resource_operation(%L, ''sandbox'', %L, '''', '''', now() + interval ''1 hour'', %L)',
      pg_temp.fx(1000 + slot), shape.provider, revision);
    change := case shape.edit when 'delete' then format('delete from %s where workspace_id = %L', tab, pg_temp.fx(1000 + slot))
      else format('update %s set %I = ''replaced'' where workspace_id = %L', tab, case shape.provider when 'vercel' then 'encrypted_token' else 'encrypted_api_key' end,
        pg_temp.fx(1000 + slot)) end;
    done := pg_temp.race('credential', concat_ws(' ', shape.provider, shape.edit, case when shape.reservation_first then 'after reservation' else 'before reservation' end),
      case when shape.reservation_first then reserve else change end, case when shape.reservation_first then change else reserve end);
    select connection_revision into held from public.workspace_resource_operations where workspace_id = pg_temp.fx(1000 + slot);
    execute format('select connection_revision from %s where workspace_id = %L', tab, pg_temp.fx(1000 + slot)) into stored;
    if held is not null and stored is distinct from held then
      insert into violation values ('credential', done.example, 'a reserved sandbox lost the credentials that can stop it');
    end if;
    if done.first_error is not null or done.second_error is null or (held is not null) <> shape.reservation_first then
      insert into violation values ('credential', done.example, format('not exactly the first command won: %s, %s', done.first_error, done.second_error));
    end if;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'credential' order by problem, example$$,
  'when a sandbox reservation and a credential change overlap, exactly the first wins and a reserved sandbox keeps its credentials');

select extensions.dblink_disconnect('race_first');
select extensions.dblink_disconnect('race_second');
delete from public.workspaces where slug like 'race-invariants-%';
delete from auth.users where email like 'race-invariants-%';
select * from finish();
commit;
