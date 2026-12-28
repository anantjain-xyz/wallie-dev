begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

-- A sandbox check stops itself after 14 minutes (`SANDBOX_CAPABILITY_CHECK_LIMIT_MS`).
-- One whose process died stays `running`, so it stops holding the workspace's
-- connections once no live check could be that old.
insert into auth.users(id,email) values
  ('c4ec0000-0000-4000-8000-000000000001','sandbox-check-block@example.test');
insert into public.workspaces(id,name,slug) values
  ('c4ec0000-0000-4000-8000-000000000010','Sandbox check fixture','sandbox-check-block-fixture');
insert into public.workspace_sandbox_settings(workspace_id,active_provider,revision)
values ('c4ec0000-0000-4000-8000-000000000010','vercel',1)
on conflict (workspace_id) do update set active_provider = 'vercel', revision = 1;
insert into public.workspace_e2b_sandbox_connections(workspace_id,encrypted_api_key,status) values
  ('c4ec0000-0000-4000-8000-000000000010','fixture-ciphertext','connected');
insert into public.sandbox_capability_checks(id,workspace_id,status,sandbox_provider,checked_at) values
  ('c4ec0000-0000-4000-8000-000000000020','c4ec0000-0000-4000-8000-000000000010','running','e2b',now() - interval '14 minutes');

select is(public.begin_sandbox_connection_mutation('c4ec0000-0000-4000-8000-000000000010','e2b'),'active',
  'a check that can still be running holds the connection it uses');
select is(public.set_active_sandbox_provider('c4ec0000-0000-4000-8000-000000000010',1,'e2b',null),'active',
  'a check that can still be running holds the default provider');

update public.sandbox_capability_checks set checked_at = now() - interval '16 minutes'
where id = 'c4ec0000-0000-4000-8000-000000000020';

select is(public.set_active_sandbox_provider('c4ec0000-0000-4000-8000-000000000010',1,'e2b',null),'updated',
  'a check whose process died lets a manager change the default provider');
select matches(public.begin_sandbox_connection_mutation('c4ec0000-0000-4000-8000-000000000010','e2b'),'^[0-9a-f-]{36}$',
  'a check whose process died lets a manager change the connection it used');

select * from finish();
rollback;
