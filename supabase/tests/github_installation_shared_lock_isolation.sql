-- One installation linked to two workspaces: a lock held on one workspace's
-- repository must not roll back or block the other workspace's PR automation
-- receipt. The busy workspace is reported and accepted on redelivery.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- Committed fixtures, so a second session can lock workspace B's rows.
insert into public.workspaces(id, name, slug) values
  ('4c121000-0000-4000-8000-0000000000a1', 'Shared installation lock A', 'shared-installation-lock-a'),
  ('4c121000-0000-4000-8000-0000000000b1', 'Shared installation lock B', 'shared-installation-lock-b');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type,
  target_name, permissions) values
  ('4c121000-0000-4000-8000-0000000000a5', '4c121000-0000-4000-8000-0000000000a1', 9901210001,
    'https://github.com/settings/installations/9901210001', 1, 'Organization', 'shared-lock-org', '{}'),
  ('4c121000-0000-4000-8000-0000000000b5', '4c121000-0000-4000-8000-0000000000b1', 9901210001,
    'https://github.com/settings/installations/9901210001', 1, 'Organization', 'shared-lock-org', '{}');
insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private,
  html_url, default_branch) values
  ('4c121000-0000-4000-8000-0000000000a6', '4c121000-0000-4000-8000-0000000000a1',
    '4c121000-0000-4000-8000-0000000000a5', 9901210002, 'shared-lock-repo', 'shared-lock-org/shared-lock-repo', true,
    'https://github.com/shared-lock-org/shared-lock-repo', 'main'),
  ('4c121000-0000-4000-8000-0000000000b6', '4c121000-0000-4000-8000-0000000000b1',
    '4c121000-0000-4000-8000-0000000000b5', 9901210002, 'shared-lock-repo', 'shared-lock-org/shared-lock-repo', true,
    'https://github.com/shared-lock-org/shared-lock-repo', 'main');
commit;
begin;
set local request.jwt.claim.role = 'service_role';

create function pg_temp.deliver_locked_pr() returns jsonb language sql as $$
  select public.ingest_factory_github_automation_pr(9901210001, 9901210002, '4c121000-0000-4000-8000-0000000000c1',
    990121000, 78, 'opened', 'open', false, '2026-12-13T09:00Z', 'main', 'contributor/locked', repeat('d', 40), 9901210002)
$$;
create function pg_temp.receipt_rows(receipt jsonb) returns table(workspace_id uuid, status text, replayed boolean)
language sql as $$
  select (item->>'workspaceId')::uuid, item->>'status', (item->>'replayed')::boolean
  from jsonb_array_elements(receipt->'receipts') item order by 1
$$;

select extensions.dblink_connect('shared_lock_holder', coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_exec('shared_lock_holder',
  'set application_name=''shared_lock_holder''; set statement_timeout=''15s''; set request.jwt.claim.role=''service_role''');
select extensions.dblink_exec('shared_lock_holder', 'begin');
select is((select id from extensions.dblink('shared_lock_holder', $q$
  select id from public.github_repositories where id = '4c121000-0000-4000-8000-0000000000b6' for update
$q$) as result(id uuid)), '4c121000-0000-4000-8000-0000000000b6'::uuid,
  'another session holds workspace B''s repository row');

create temp table locked_delivery as select pg_temp.deliver_locked_pr() as receipt;
select results_eq($$select * from pg_temp.receipt_rows((select receipt from locked_delivery))$$,
  $$values ('4c121000-0000-4000-8000-0000000000a1'::uuid, 'accepted', false),
    ('4c121000-0000-4000-8000-0000000000b1'::uuid, 'busy', false)$$,
  'workspace A gets its receipt while workspace B is reported busy');
select ok((select item->>'receiptId' is null and (item->>'occurrenceCount')::integer = 0
  from locked_delivery, jsonb_array_elements(receipt->'receipts') item
  where item->>'workspaceId' = '4c121000-0000-4000-8000-0000000000b1'),
  'a busy workspace has no receipt');
select results_eq($$
  select workspace_id, disposition from internal.github_automation_pr_deliveries
  where delivery_id = '4c121000-0000-4000-8000-0000000000c1'
$$, $$values ('4c121000-0000-4000-8000-0000000000a1'::uuid, 'accepted')$$,
  'only workspace A''s receipt is recorded while B is locked');

select extensions.dblink_exec('shared_lock_holder', 'rollback');
select results_eq($$select * from pg_temp.receipt_rows(pg_temp.deliver_locked_pr())$$,
  $$values ('4c121000-0000-4000-8000-0000000000a1'::uuid, 'accepted', true),
    ('4c121000-0000-4000-8000-0000000000b1'::uuid, 'accepted', false)$$,
  'a redelivery replays A''s receipt and accepts B once the lock is released');
select results_eq($$
  select workspace_id, disposition from internal.github_automation_pr_deliveries
  where delivery_id = '4c121000-0000-4000-8000-0000000000c1' order by workspace_id
$$, $$values ('4c121000-0000-4000-8000-0000000000a1'::uuid, 'accepted'),
  ('4c121000-0000-4000-8000-0000000000b1'::uuid, 'accepted')$$,
  'each workspace ends with exactly one receipt for the delivery');

select extensions.dblink_disconnect('shared_lock_holder');
select * from finish();
delete from public.workspaces where id in ('4c121000-0000-4000-8000-0000000000a1', '4c121000-0000-4000-8000-0000000000b1');
commit;
