begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

-- ChatGPT device sign-in may run on any connected sandbox provider, not only the
-- workspace's active one; every other reservation guard still applies.
insert into auth.users(id,email) values
  ('c0de0000-0000-4000-8000-000000000001','codex-device-auth@example.test');
insert into public.workspaces(id,name,slug) values
  ('c0de0000-0000-4000-8000-000000000010','Codex sign-in fixture','codex-device-auth-fixture');
insert into public.workspace_sandbox_settings(workspace_id,active_provider)
values ('c0de0000-0000-4000-8000-000000000010','vercel')
on conflict (workspace_id) do update set active_provider = excluded.active_provider;
insert into public.workspace_e2b_sandbox_connections(workspace_id,encrypted_api_key,connection_revision) values
  ('c0de0000-0000-4000-8000-000000000010','fixture-ciphertext','c0de0000-0000-4000-8000-0000000000e2');
insert into public.workspace_daytona_sandbox_connections(workspace_id,encrypted_api_key,status,connection_revision) values
  ('c0de0000-0000-4000-8000-000000000010','fixture-ciphertext','error','c0de0000-0000-4000-8000-0000000000d1');

create function pg_temp.begin_flow(flow_suffix int, provider text, revision uuid) returns text
language sql as $$
  select public.begin_codex_device_auth_flow(
    ('c0de0000-0000-4000-8000-' || lpad(flow_suffix::text, 12, '0'))::uuid,
    'c0de0000-0000-4000-8000-000000000001',
    'c0de0000-0000-4000-8000-000000000010',
    provider,
    revision,
    now() + interval '10 minutes')
$$;

select is((select active_provider from public.workspace_sandbox_settings
  where workspace_id='c0de0000-0000-4000-8000-000000000010'),'vercel',
  'the fixture workspace keeps Vercel as its active provider');
select is(pg_temp.begin_flow(101,'e2b','c0de0000-0000-4000-8000-0000000000e2'),'started',
  'a connected provider that is not the active one can reserve a device sign-in flow');
select is((select sandbox_provider||':'||sandbox_connection_revision::text||':'||status
    from public.codex_device_auth_flows where id='c0de0000-0000-4000-8000-000000000101'),
  'e2b:c0de0000-0000-4000-8000-0000000000e2:starting',
  'the reserved flow records the exact provider and connection revision it runs on');

select is(pg_temp.begin_flow(102,'vercel','c0de0000-0000-4000-8000-0000000000a1'),'missing',
  'the active provider without a saved connection is still missing');
select is(pg_temp.begin_flow(103,'daytona','c0de0000-0000-4000-8000-0000000000d1'),'invalid',
  'a provider whose saved connection is not connected is still invalid');
select is(pg_temp.begin_flow(104,'e2b','c0de0000-0000-4000-8000-0000000000ff'),'stale',
  'a stale connection revision is still rejected');
select is(pg_temp.begin_flow(105,'modal','c0de0000-0000-4000-8000-0000000000e2'),'unsupported',
  'unknown providers are still unsupported');

insert into public.workspace_sandbox_connection_mutations(workspace_id,provider)
values ('c0de0000-0000-4000-8000-000000000010','e2b');
select is(pg_temp.begin_flow(106,'e2b','c0de0000-0000-4000-8000-0000000000e2'),'locked',
  'a connection update in progress still locks a non-active provider');
delete from public.workspace_sandbox_connection_mutations
where workspace_id='c0de0000-0000-4000-8000-000000000010';

select is((select count(*) from public.codex_device_auth_flows
    where workspace_id='c0de0000-0000-4000-8000-000000000010'),1::bigint,
  'rejected reservations create no flow rows');

update public.workspace_sandbox_settings set active_provider='e2b'
where workspace_id='c0de0000-0000-4000-8000-000000000010';
select is(pg_temp.begin_flow(107,'e2b','c0de0000-0000-4000-8000-0000000000e2'),'started',
  'the active provider can still reserve a device sign-in flow');
insert into public.workspace_vercel_sandbox_connections(workspace_id,encrypted_token,team_id,project_id,connection_revision)
values ('c0de0000-0000-4000-8000-000000000010','fixture-ciphertext','team_fixture','prj_fixture',
  'c0de0000-0000-4000-8000-0000000000a1');
select is(pg_temp.begin_flow(108,'vercel','c0de0000-0000-4000-8000-0000000000a1'),'started',
  'a previously active provider stays usable after the workspace default changes');

-- The active device flow still blocks changes to the provider it runs on.
select is(public.begin_sandbox_connection_mutation('c0de0000-0000-4000-8000-000000000010','e2b'),'active',
  'a device sign-in flow blocks mutations of the provider it runs on');
select is((select count(*) from public.workspace_sandbox_connection_mutations
    where workspace_id='c0de0000-0000-4000-8000-000000000010'),0::bigint,
  'the blocked mutation leaves no lock behind');

select * from finish();
rollback;
