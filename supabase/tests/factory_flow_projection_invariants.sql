-- Progress rules for the flow projection queue: generated queues in which some factories fail.
-- Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
delete from internal.factory_flow_projection_dirty_sessions;

create function pg_temp.fpi_id(slot integer) returns uuid language sql immutable as $$
  select ('cc4e3c50-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
insert into auth.users(id, email) values (pg_temp.fpi_id(1), 'flow-invariants@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.fpi_id(2), 'flow-invariants', 'Flow invariants');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.fpi_id(3), pg_temp.fpi_id(2), pg_temp.fpi_id(1), 'human', 'owner');
create temp table scope as select slot, (public.create_factory(pg_temp.fpi_id(2), pg_temp.fpi_id(1), 'Factory ' || slot, 'factory-' || slot)).id as factory_id
from generate_series(1, 5) slot;
insert into public.pipelines(id, workspace_id, factory_id, name) select pg_temp.fpi_id(10 + slot), pg_temp.fpi_id(2), factory_id, 'Pipeline' from scope;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name)
select pg_temp.fpi_id(20 + slot), pg_temp.fpi_id(10 + slot), pg_temp.fpi_id(2), 1, 'build', 'Build' from scope;

create temp table failing(factory_id uuid);
create function pg_temp.fail_projection() returns trigger language plpgsql as $$
begin
  if exists (select 1 from failing where factory_id = new.factory_id) then raise exception 'Injected projection failure'; end if;
  return new;
end;
$$;
create trigger fail_projection before insert or update on internal.factory_flow_projection_sessions
  for each row execute function pg_temp.fail_projection();

-- Example n queues 0 to 4 sessions per factory in random order and fails a random set of factories. The worker
-- calls the RPC again and again; a call that raises leaves nothing behind, as in the worker.
create temp table outcome(example integer, factory_slot integer, fails boolean, queued integer, waiting integer, recorded boolean, recovered boolean);
do $$
declare example integer; report outcome[]; batch integer;
begin
  for example in 1..24 loop
    begin
      insert into public.sessions(id, workspace_id, factory_id, number, title, creator_member_id, pipeline_id, current_stage_id, created_at)
      select pg_temp.fpi_id(100 + slot * 10 + session), pg_temp.fpi_id(2), factory_id, slot * 10 + session, 'Session', pg_temp.fpi_id(3),
        pg_temp.fpi_id(10 + slot), pg_temp.fpi_id(20 + slot), now() - interval '1 hour'
      from scope cross join lateral generate_series(1, pg_temp.pick(example || 'sessions' || slot, 5)) session;
      update internal.factory_flow_projection_dirty_sessions set queued_at = now() - pg_temp.pick(example || 'queued' || session_id, 3000) * interval '1 second';
      insert into failing select factory_id from scope where pg_temp.pick(example || 'fails' || slot, 2) = 0;
      batch := 1 + pg_temp.pick('batch' || example, 5);
      for tick in 1..35 loop
        begin
          perform public.process_factory_flow_projection(batch);
        exception when others then null;
        end;
      end loop;
      select array_agg(row(example, slot, exists (select 1 from failing where failing.factory_id = scope.factory_id),
        pg_temp.pick(example || 'sessions' || slot, 5), (select count(*) from internal.factory_flow_projection_dirty_sessions dirty where dirty.factory_id = scope.factory_id),
        exists (select 1 from internal.factory_flow_projection_controls control where control.factory_id = scope.factory_id
          and control.failed_attempts > 0 and control.failed_at is not null and control.retry_after > control.failed_at), null)::outcome) into report from scope;
      -- Later the cause is fixed and the retry times have passed.
      delete from failing;
      update internal.factory_flow_projection_controls set failed_at = now() - interval '2 hours', retry_after = now() - interval '1 hour' where failed_at is not null;
      for tick in 1..35 loop perform public.process_factory_flow_projection(batch); end loop;
      report := array(select row(item.example, item.factory_slot, item.fails, item.queued, item.waiting, item.recorded,
        not exists (select 1 from internal.factory_flow_projection_dirty_sessions dirty join scope using (factory_id) where scope.slot = item.factory_slot))::outcome
        from unnest(report) item);
      raise exception 'undo' using errcode = 'ZZ001';
    exception when sqlstate 'ZZ001' then null;
    end;
    insert into outcome select * from unnest(report);
  end loop;
end;
$$;
-- Fix: cc4e3c50 (#708)
select is((select format('%s healthy factories, such as %s', count(*), min(format('factory %s of example %s with %s of %s sessions waiting', factory_slot, example, waiting, queued)))
  from outcome where not fails and waiting > 0 having count(*) > 0), null,
  'every factory whose projection works is brought up to date, whichever other factories fail and whatever the queue order');
select is((select format('%s failing factories, such as %s', count(*), min(format('factory %s of example %s: failure recorded %s, %s of %s sessions waiting',
    factory_slot, example, recorded, waiting, queued))) from outcome where (fails and queued > 0) is distinct from recorded or fails and waiting <> queued having count(*) > 0), null,
  'a factory whose projection fails has the failure and a retry time recorded and keeps its sessions queued');
select ok(bool_and(recovered) and count(*) filter (where fails and queued > 0) > 20 and count(*) filter (where not fails and queued > 0) > 20,
  'a factory that failed is brought up to date once its retry time has passed and the cause is gone') from outcome;
select * from finish();
rollback;
