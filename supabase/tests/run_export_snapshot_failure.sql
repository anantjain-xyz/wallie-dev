begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- One workspace whose snapshot cannot finish, and one with nothing to export.
insert into public.workspaces(id, name, slug) values
  ('53820000-0004-4000-8000-000000000001', 'Small exports fixture', 'small-exports-fixture');
insert into public.workspace_members(workspace_id, user_id, kind, role) values
  ('53820000-0004-4000-8000-000000000001', 'a1b2c3d4-0002-4000-8000-000000000002', 'human', 'owner');

create function pg_temp.stall_export_snapshot() returns trigger language plpgsql as $$
begin
  if current_setting('test.export_snapshot', true) = 'slow' then perform pg_sleep(30); end if;
  if current_setting('test.export_snapshot', true) = 'broken' then raise exception 'snapshot failed'; end if;
  return new;
end;
$$;
create trigger stall_export_snapshot before insert on internal.run_export_entries
  for each row execute function pg_temp.stall_export_snapshot();

create temp table large as select * from public.request_run_export(
  'b1b2c3d4-0001-4000-8000-000000000001', 'a1b2c3d4-0001-4000-8000-000000000001', gen_random_uuid());
create temp table small as select * from public.request_run_export(
  '53820000-0004-4000-8000-000000000001', 'a1b2c3d4-0002-4000-8000-000000000002', gen_random_uuid());

-- PostgREST gives each claim a statement timeout, so a snapshot that is too
-- large is canceled inside the claim.
set local test.export_snapshot = 'slow';
set local statement_timeout = '500ms';
create temp table timed_out_claim as select * from public.claim_run_export();
set local statement_timeout = 0;
set local test.export_snapshot = 'broken';
select is((select count(*) from timed_out_claim), 0::bigint, 'a snapshot that times out claims nothing');
select is((select row(e.status, e.snapshot_at, e.lease_token, e.item_count)::text
  from public.run_exports e join large on large.id = e.id), row('queued', null::timestamptz, null::uuid, 0::bigint)::text,
  'the timed-out export stays queued without a lease or a partial snapshot');
select is((select count(*) from internal.run_export_entries e join large on large.id = e.export_id), 0::bigint,
  'the timed-out snapshot leaves no roster rows');
select cmp_ok((select e.ready_at from public.run_exports e join large on large.id = e.id), '>',
  clock_timestamp() + interval '4 minutes', 'the timed-out export waits before its next attempt');

create temp table small_claim as select * from public.claim_run_export();
select is((select export_id from small_claim), (select id from small),
  'the next claim reaches the export of another workspace');
select ok(public.complete_run_export(export_id, lease_token), 'the other export completes') from small_claim;

-- Any other snapshot error is recorded the same way, and the export recovers
-- when a later attempt succeeds.
update public.run_exports set ready_at = clock_timestamp() where id = (select id from large);
select lives_ok('select * from public.claim_run_export()', 'a snapshot error does not roll back the claim');
select cmp_ok((select e.ready_at from public.run_exports e join large on large.id = e.id), '>',
  clock_timestamp() + interval '9 minutes', 'the second failure waits longer');

savepoint before_last_attempt;
update public.run_exports set ready_at = clock_timestamp() where id = (select id from large);
set local test.export_snapshot = '';
select is((select export_id from public.claim_run_export()), (select id from large), 'a later attempt can succeed');
select cmp_ok((select e.item_count from public.run_exports e join large on large.id = e.id), '>', 0::bigint,
  'the successful attempt freezes the whole snapshot');
rollback to savepoint before_last_attempt;

update public.run_exports set ready_at = clock_timestamp() where id = (select id from large);
select is((select count(*) from public.claim_run_export()), 0::bigint, 'the last failed attempt claims nothing');
select is((select row(e.status, e.failure_code)::text from public.run_exports e join large on large.id = e.id),
  row('failed', 'build_timeout')::text, 'an export fails after its third snapshot failure');
select is((select export_id from public.list_run_export_cleanup(1)), (select id from large),
  'the failed export is eligible for cleanup');
select lives_ok($$select public.request_run_export(
  'b1b2c3d4-0001-4000-8000-000000000001', 'a1b2c3d4-0001-4000-8000-000000000001', gen_random_uuid())$$,
  'the owner can request a new export');

select * from finish();
rollback;
