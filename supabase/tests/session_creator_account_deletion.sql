-- Supabase Auth deletes users on a connection without a JWT role claim, so this
-- file sets none either.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

create function pg_temp.scd_id(slot integer) returns uuid language sql immutable as $$
  select ('5cd00000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values
  (pg_temp.scd_id(1), 'session-creator-owner@example.test'),
  (pg_temp.scd_id(2), 'session-creator-leaver@example.test');
insert into public.workspaces(id, slug, name)
values (pg_temp.scd_id(10), 'session-creator-fixture', 'Session creator fixture');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.scd_id(11), pg_temp.scd_id(10), pg_temp.scd_id(1), 'human', 'owner'),
  (pg_temp.scd_id(12), pg_temp.scd_id(10), pg_temp.scd_id(2), 'human', 'member');
insert into public.pipelines(id, workspace_id, name)
values (pg_temp.scd_id(20), pg_temp.scd_id(10), 'Creator pipeline');
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name)
values (pg_temp.scd_id(21), pg_temp.scd_id(20), pg_temp.scd_id(10), 1, 'build', 'Build');
set local request.jwt.claim.role = 'service_role';
insert into public.sessions(id, workspace_id, number, title, prompt_md, creator_member_id, pipeline_id, current_stage_id)
values (pg_temp.scd_id(30), pg_temp.scd_id(10), 1, 'Created by a member', 'Build it.', pg_temp.scd_id(12),
  pg_temp.scd_id(20), pg_temp.scd_id(21));
set local request.jwt.claim.role = '';

select throws_ok(
  'update public.sessions set creator_member_id = null where id = pg_temp.scd_id(30)',
  '42501', 'creator_member_id is immutable after insert',
  'the creator cannot be cleared while the member exists');
select throws_ok(
  'update public.sessions set creator_member_id = pg_temp.scd_id(11) where id = pg_temp.scd_id(30)',
  '42501', 'creator_member_id is immutable after insert',
  'the creator cannot be changed to another member');

-- A member hidden by row security is not a deleted member, so the check must
-- hold even if browsers are one day granted updates and see the other rows.
grant update on public.sessions to authenticated;
create policy scd_update on public.sessions for all to authenticated using (true) with check (true);
create policy scd_read on public.pipelines for select to authenticated using (true);
create policy scd_read on public.pipeline_stages for select to authenticated using (true);
grant execute on function pg_temp.scd_id(integer) to authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"5cd00000-0000-4000-8000-000000000099"}', true);
set local role authenticated;
select throws_ok(
  'update public.sessions set creator_member_id = null where id = pg_temp.scd_id(30)',
  '42501', 'creator_member_id is immutable after insert',
  'the creator cannot be cleared by a user who cannot see the member');
reset role;
select set_config('request.jwt.claims', '', true);

select lives_ok(
  'delete from auth.users where id = pg_temp.scd_id(2)',
  'a user who created a session can be deleted');
select is(
  (select row(creator_member_id, title)::text from public.sessions where id = pg_temp.scd_id(30)),
  row(null::uuid, 'Created by a member')::text,
  'the session stays, without a creator');
select * from finish();
rollback;
