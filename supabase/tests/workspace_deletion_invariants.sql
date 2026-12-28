-- What a requested workspace deletion and a reserved sandbox block, checked for every way to start
-- work and every provider. The races between them are in command_race_invariants.sql.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

create temp table provider as select name from unnest(array['vercel', 'e2b', 'daytona']) name;
create function pg_temp.reserve(target text) returns uuid language plpgsql as $$
declare revision uuid;
begin
  execute format('select connection_revision from public.workspace_%s_sandbox_connections where workspace_id = %L', target, pg_temp.fx(2)) into revision;
  return public.begin_workspace_resource_operation(pg_temp.fx(2), 'sandbox', target, '', '', now() + interval '1 hour', revision);
end;
$$;
-- The error code of a statement whose effects are undone; null when it succeeds.
create function pg_temp.outcome(statement text, out code text, out message text) language plpgsql as $$
begin
  execute statement;
  raise exception 'Undo' using errcode = 'P0099';
exception when others then
  if sqlstate <> 'P0099' then
    code := sqlstate;
    message := sqlerrm;
  end if;
end;
$$;
create function pg_temp.copy_row(tab regclass, target uuid, changes jsonb) returns text language sql as $$
  select format('insert into %1$s select (jsonb_populate_record(source, %2$L::jsonb)).* from %1$s source where source.id = %3$L', tab,
    jsonb_build_object('id', gen_random_uuid()) || changes, target)
$$;

-- Each statement starts work or creates a resource that only the workspace can clean up.
create temp table waiting as select pg_temp.new_session('Waiting') as id;
create temp table reviewed as select pg_temp.new_session('Reviewed') as id;
select pg_temp.work_to_review(id) from reviewed;
create temp table started as select pg_temp.new_session('Started') as id;
select pg_temp.claim(id) from started;
select pg_temp.start(id) from started;
insert into public.workspace_vercel_sandbox_connections(workspace_id, encrypted_token, team_id, project_id) values (pg_temp.fx(2), 'original', 'team', 'project');
insert into public.workspace_e2b_sandbox_connections(workspace_id, encrypted_api_key) values (pg_temp.fx(2), 'original');
insert into public.workspace_daytona_sandbox_connections(workspace_id, encrypted_api_key) values (pg_temp.fx(2), 'original');
insert into public.bots(id, workspace_id, owner_member_id, name) values (pg_temp.fx(50), pg_temp.fx(2), pg_temp.fx(3), 'Fixture');
insert into public.sandbox_capability_checks(id, workspace_id, status) values (pg_temp.fx(51), pg_temp.fx(2), 'error');
insert into public.codex_device_auth_flows(id, user_id, workspace_id, sandbox_id, command_id, expires_at, status)
values (pg_temp.fx(52), pg_temp.fx(1), pg_temp.fx(2), 'sandbox', 'command', now() + interval '1 hour', 'error');
create temp table admission(tab text, change text, statement text);
insert into admission
select 'public.sessions', 'insert', format('insert into public.sessions(workspace_id, factory_id, pipeline_id, current_stage_id, number, title)
  select workspace_id, factory_id, id, %L, 100, ''Late'' from public.pipelines where id = %L', pg_temp.fx(11), pg_temp.fx(4)) union all
select 'public.sessions', 'update', format('update public.sessions set phase_status = ''in_progress'' where id = %L', id) from reviewed union all
select 'public.agent_jobs', 'insert', pg_temp.copy_row('public.agent_jobs', job.id, '{"status": "queued", "dedupe_key": "late", "finished_at": null}')
  from public.agent_jobs job join reviewed on reviewed.id = job.session_id union all
select 'public.agent_jobs', 'update', format('update public.agent_jobs set status = ''running'' where session_id = %L', id) from waiting union all
select 'public.agent_runs', 'insert', pg_temp.copy_row('public.agent_runs', run.id, '{"status": "queued", "attempt_count": 2}')
  from public.agent_runs run join reviewed on reviewed.id = run.session_id union all
select 'public.agent_runs', 'update', format('update public.agent_runs set status = ''running'' where session_id = %L', id) from started union all
select 'public.sandbox_capability_checks', 'insert', format('insert into public.sandbox_capability_checks(workspace_id) values (%L)', pg_temp.fx(2)) union all
select 'public.sandbox_capability_checks', 'update', format('update public.sandbox_capability_checks set status = ''running'' where id = %L', pg_temp.fx(51)) union all
select 'public.codex_device_auth_flows', 'insert', format('insert into public.codex_device_auth_flows(user_id, workspace_id, sandbox_id, command_id, expires_at)
  values (%L, %L, ''late'', ''late'', now() + interval ''1 hour'')', pg_temp.fx(1), pg_temp.fx(2)) union all
select 'public.codex_device_auth_flows', 'update', format('update public.codex_device_auth_flows set status = ''prompted'' where id = %L', pg_temp.fx(52)) union all
select 'public.session_attachments', 'insert', format('insert into public.session_attachments(workspace_id, uploaded_by_member_id, original_filename, content_type, size_bytes, storage_path, expires_at)
  values (%L, %L, ''late.png'', ''image/png'', 1, ''late.png'', now() + interval ''1 hour'')', pg_temp.fx(2), pg_temp.fx(3)) union all
select 'public.bots', 'insert', format('insert into public.bots(workspace_id, owner_member_id, name) values (%L, %L, ''Late'')', pg_temp.fx(2), pg_temp.fx(3)) union all
select 'public.bot_turns', 'insert', format('insert into public.bot_turns(bot_id, workspace_id, wake_reason) values (%L, %L, %L)', pg_temp.fx(50), pg_temp.fx(2),
  (enum_range(null::public.bot_turn_wake_reason))[1]) union all
select 'public.repository_onboarding_status', 'insert', format('insert into public.repository_onboarding_status(workspace_id, github_repository_id) values (%L, %L)',
  pg_temp.fx(2), pg_temp.fx(6)) union all
select 'public.workspace_sandbox_connection_mutations', 'insert', format('insert into public.workspace_sandbox_connection_mutations(workspace_id, provider)
  values (%L, %L)', pg_temp.fx(2), name) from provider union all
select 'storage.objects', 'insert into ' || bucket, format('insert into storage.objects(bucket_id, name) values (%L, %L)', bucket, pg_temp.fx(2) || '/late.png')
from unnest(array['workspace-avatars', 'session-attachments', 'session-source-checkpoints', 'session-validation-evidence',
  'factory-workflow-usage-recovery', 'bot-message-images']) bucket union all
select 'public.workspace_resource_operations', 'reserve ' || name, format('select pg_temp.reserve(%L)', name) from provider;

-- Fix: 9e530929 (#560)
insert into violation select 'admission', tab || ' ' || change, 'refused while the workspace is active: ' || (result).message
from (select *, pg_temp.outcome(statement) as result from admission) tried where (result).code is not null;
create temp table deletion as select public.begin_workspace_deletion(pg_temp.fx(2), pg_temp.fx(3), 'Pipeline invariants') as requested_at;
insert into violation select 'admission', tab || ' ' || change, coalesce('refused with ' || (result).message, 'accepted during deletion')
from (select *, pg_temp.outcome(statement) as result from admission) tried where (result).code is distinct from 'P0010';
select is_empty($$select * from violation order by problem, example$$,
  'every way to start work or reserve a resource is accepted in an active workspace and refused once its deletion was requested');
-- The list above must keep up with the schema.
select is_empty($$
  select relation.oid::regclass from pg_class relation where relation.relkind = 'r' and relation.oid::regclass::text not in (
      select tab::regclass::text from admission) and (
    exists (select 1 from pg_trigger where tgrelid = relation.oid and tgfoid = 'internal.guard_workspace_work_admission'::regproc)
    or relation.relnamespace in ('public'::regnamespace, 'internal'::regnamespace) and 2 = (select count(*) from pg_attribute
      where attrelid = relation.oid and attname in ('sandbox_id', 'status') and not attisdropped))
$$, 'every table that refuses work during deletion or tracks a live sandbox is among the ways tried');
update public.workspaces set deletion_requested_at = null where id = pg_temp.fx(2);

-- Fix: a15f480a (#624)
-- Fix: 9e530929 (#560)
do $$
declare shape record; held text; result record; expected boolean; statement text; tab text;
begin
  for shape in select reserved, edited, change, deleting from (
      select array(select name from unnest(array['vercel', 'e2b', 'daytona']) with ordinality held(name, bit)
        where mask & (1 << bit::integer - 1) > 0) as reserved from generate_series(0, 7) mask) reservations,
    (select name as edited from provider) edits, unnest(array['connect', 'save', 'rotate', 'disconnect']) change, unnest(array[false, true]) deleting
    where change <> 'connect' or edited <> all(reserved)
  loop
    tab := format('public.workspace_%s_sandbox_connections', shape.edited);
    expected := not shape.deleting and shape.edited <> all(shape.reserved);
    begin
      if shape.change = 'connect' then execute format('delete from %s where workspace_id = %L', tab, pg_temp.fx(2)); end if;
      foreach held in array shape.reserved loop perform pg_temp.reserve(held); end loop;
      if shape.deleting then perform public.begin_workspace_deletion(pg_temp.fx(2), pg_temp.fx(3), 'Pipeline invariants'); end if;
      statement := case shape.change
        when 'rotate' then format('update %s set %I = ''rotated'' where workspace_id = %L', tab,
          case shape.edited when 'vercel' then 'encrypted_token' else 'encrypted_api_key' end, pg_temp.fx(2))
        when 'disconnect' then format('delete from %s where workspace_id = %L', tab, pg_temp.fx(2))
        else format('insert into %s(workspace_id, %s) values (%L, ''new''%s) on conflict (workspace_id) do update set updated_at = now()', tab,
          case shape.edited when 'vercel' then 'encrypted_token, team_id, project_id' else 'encrypted_api_key' end, pg_temp.fx(2),
          case shape.edited when 'vercel' then ', ''team'', ''project''' else '' end) end;
      result := pg_temp.outcome(statement);
      raise exception 'Undo' using errcode = 'P0098';
    exception when sqlstate 'P0098' then null;
    end;
    insert into tried values (case when expected then 'changed' else 'kept' end, shape::text);
    if result.code is distinct from (case when expected then null else 'P0010' end) then
      insert into violation values ('credential', format('%s %s, reserved %s%s', shape.change, shape.edited, shape.reserved,
        case when shape.deleting then ', deleting' else '' end), coalesce(result.message, 'changed'));
    end if;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'credential' order by length(example), example$$,
  'provider credentials can change exactly when the workspace is active and that provider has no reserved sandbox');
select results_eq($$select rule, count(*) from tried group by rule order by rule$$, $$values ('changed', 48::bigint), ('kept', 120)$$,
  'every set of reserved providers was tried against every credential change');

-- Fix: 9e530929 (#560)
create temp table revision_seen as
select name, 1 as age, pg_temp.fx(0) as revision from provider with no data;
do $$
declare target text; current uuid; round integer;
begin
  for round in 1..3 loop
    for target in select name from provider loop
      execute format('update public.workspace_%s_sandbox_connections set %I = ''round-%s'' where workspace_id = %L returning connection_revision', target,
        case target when 'vercel' then 'encrypted_token' else 'encrypted_api_key' end, round, pg_temp.fx(2)) into current;
      insert into revision_seen values (target, 3 - round, current);
    end loop;
  end loop;
end;
$$;
select is_empty($$
  select provider.name, offered.name, offered.age, (result).message
  from provider cross join (select * from revision_seen union all values ('none', 0, null::uuid), ('unknown', 0, pg_temp.fx(99))) offered
  cross join lateral pg_temp.outcome(format('select public.begin_workspace_resource_operation(%L, ''sandbox'', %L, '''', '''', now() + interval ''1 hour'', %L)',
    pg_temp.fx(2), provider.name, offered.revision)) as result
  where (result).code is distinct from case when offered.name = provider.name and offered.age = 0 then null else 'P0011' end
$$, 'a sandbox can be reserved only with the revision of the credentials now stored for its provider');

select * from finish();
rollback;
