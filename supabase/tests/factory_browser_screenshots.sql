begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

\ir fixtures/factory_browser_evidence.psql

create function pg_temp.capture_plan() returns jsonb language sql immutable as $$
  select '{"version":2,"commands":[{"key":"tests","command":"pnpm test","timeoutSeconds":60,"reports":[]}],"browser":[
    {"key":"open","path":"/fixtures/open","timeoutSeconds":5,"interactions":[],"regionTestId":"main",
      "excludedTestIds":["private"],"evidence":[{"kind":"screenshot","required":true}]},
    {"key":"review","path":"/fixtures/review","timeoutSeconds":5,"interactions":[],"regionTestId":"main",
      "excludedTestIds":[],"evidence":[{"kind":"screenshot","required":true}]}]}'::jsonb;
$$;
create temp table screenshot_runs as
select label,run.* from (values ('complete'),('partial'),('revoked')) fixture(label)
cross join lateral pg_temp.browser_run('Screenshot run ' || label) run;
create function pg_temp.run_id(p_label text default 'complete') returns uuid language sql stable as $$
  select run_id from screenshot_runs where label=p_label;
$$;
create function pg_temp.scope_id() returns text language sql stable as $$select id::text || '/capture' from browser_tool$$;
create function pg_temp.browser_path(p_run_id uuid,p_asset_id uuid) returns text language sql immutable as $$
  select pg_temp.browser_id(1)::text || '/' || p_run_id::text || '/browser/' || p_asset_id::text || '.png';
$$;
create function pg_temp.reserve_screenshot(p_run_id uuid,p_asset_id uuid) returns uuid language sql as $$
  select public.begin_workspace_resource_operation(pg_temp.browser_id(1),'upload','',pg_temp.browser_path(p_run_id,p_asset_id),
    'session-validation-evidence',clock_timestamp()+interval '5 minutes');
$$;
create function pg_temp.store_screenshot(p_run_id uuid,p_asset_id uuid,p_size integer default 120)
returns void language sql as $$
  insert into storage.objects(bucket_id,name,metadata) values ('session-validation-evidence',pg_temp.browser_path(p_run_id,p_asset_id),
    jsonb_build_object('size',p_size,'mimetype','image/png'));
$$;
create function pg_temp.receipt(p_key text,p_asset_slot integer,p_size integer default 120) returns jsonb language sql immutable as $$
  select jsonb_build_object('key',p_key,'kind','screenshot','path','/fixtures/' || p_key,'policy','isolated-fixture-v1',
    'status','captured','browserSessionId',pg_temp.browser_id(7,p_asset_slot),'manifest',jsonb_build_object(
      'assetId',pg_temp.browser_id(8,p_asset_slot),'sizeBytes',p_size,'contentType','image/png','sha256',repeat('d',64)));
$$;
create function pg_temp.submit_browser(
  p_run_id uuid,p_records jsonb,p_transfers jsonb,p_scope text default pg_temp.scope_id()
) returns public.session_browser_verification_receipts language sql as $$
  select public.record_session_browser_screenshot_verification(p_run_id,1,repeat('b',40),repeat('c',40),
    p_records,p_transfers,p_scope);
$$;

select ok(public.authorize_session_browser_screenshot(pg_temp.run_id(),1,repeat('b',40),repeat('c',40),pg_temp.scope_id()),
  'a currently owned exact run with the approved operation may invoke the trusted runtime');
select is(public.authorize_session_browser_screenshot(pg_temp.run_id(),1,repeat('b',40),repeat('c',40),
  replace(pg_temp.scope_id(),'/capture','/not-approved')),false,'a different operation cannot authorize capture');
select throws_ok($$select public.authorize_session_browser_screenshot(pg_temp.run_id(),2,repeat('b',40),repeat('c',40),pg_temp.scope_id())$$,
  '23514',null,'capture authorization cannot move to a different attempt');
select throws_ok($$select public.authorize_session_browser_screenshot(pg_temp.run_id(),1,repeat('b',40),repeat('e',40),pg_temp.scope_id())$$,
  '23514',null,'capture authorization cannot move to a different validation tree');
select throws_ok($$select pg_temp.store_screenshot(pg_temp.run_id(),pg_temp.browser_id(8))$$,
  '23514',null,'the browser namespace cannot accept uploads without an active cleanup reservation');
select throws_ok($$insert into storage.objects(bucket_id,name,metadata) values ('session-validation-evidence',
  pg_temp.browser_id(1)::text || '/' || pg_temp.run_id()::text || '/' || pg_temp.browser_id(8)::text,
  '{"mimetype":"image/png","size":120}')$$,'23514',null,'command paths cannot store trusted PNG evidence');
select throws_ok($$select internal.record_session_validation_evidence(pg_temp.run_id(),repeat('b',40),repeat('c',40),'[]',jsonb_build_array(
  jsonb_build_object('id',pg_temp.browser_id(8),'key','tests/log','kind','screenshot','required',false,
    'storagePath',pg_temp.browser_id(1)::text || '/' || pg_temp.run_id()::text || '/' || pg_temp.browser_id(8)::text,
    'sha256',repeat('d',64),'contentType','image/png','sizeBytes',120)))$$,
  '23514','Invalid durable validation asset.','the command writer cannot register raw PNG as evidence');

select pg_temp.reserve_screenshot(pg_temp.run_id(),pg_temp.browser_id(8));
select pg_temp.reserve_screenshot(pg_temp.run_id(),pg_temp.browser_id(8,2));
select throws_ok($$select pg_temp.reserve_screenshot(pg_temp.run_id(),pg_temp.browser_id(8))$$,
  '23505',null,'one upload path has only one cleanup owner');
select throws_ok($$select pg_temp.store_screenshot(pg_temp.run_id(),pg_temp.browser_id(8),1048577)$$,
  '23514',null,'oversized screenshot storage metadata is rejected');
select pg_temp.store_screenshot(pg_temp.run_id(),pg_temp.browser_id(8));
create temp table complete_inputs as select jsonb_build_array(pg_temp.receipt('open',1),pg_temp.receipt('review',2)) as records,
  pg_temp.transfers(pg_temp.run_id()) as transfers;
select throws_ok($$select public.record_session_browser_verification(pg_temp.run_id(),1,repeat('b',40),repeat('c',40),
  (select records from complete_inputs))$$,'23514',null,'the legacy outcome writer cannot mint positive captures');
select throws_ok($$select pg_temp.submit_browser(pg_temp.run_id(),jsonb_set(records,'{0,path}','"/wrong"'),transfers)
  from complete_inputs$$,'23514',null,'a receipt cannot retarget the isolated page');
select throws_ok($$select pg_temp.submit_browser(pg_temp.run_id(),jsonb_set(records,'{0,manifest,contentType}','"image/svg+xml"'),transfers)
  from complete_inputs$$,'23514',null,'only bounded PNG manifests can claim screenshot success');
select throws_ok($$select pg_temp.submit_browser(pg_temp.run_id(),records,transfers,null) from complete_inputs$$,
  '42501',null,'upload metadata alone cannot substitute for live runtime approval');
insert into storage.objects(bucket_id,name,metadata)
values ('session-validation-evidence',pg_temp.browser_path(pg_temp.run_id(),pg_temp.browser_id(8,2)),
  '{"mimetype":"image/png"}');
select throws_ok($$select pg_temp.submit_browser(pg_temp.run_id(),records,transfers) from complete_inputs$$,
  '23514',null,'a staged storage placeholder cannot complete the receipt or transfer');
select is((select count(*) from public.session_browser_verification_assets),0::bigint,'a partial transaction retains no asset metadata');
select is((select count(*) from public.session_browser_verification_receipts),0::bigint,'a partial transaction retains no successful receipt');
select is(jsonb_array_length(pg_temp.transfers(pg_temp.run_id())),2,'failed transfer leaves both reservations for cleanup');
update storage.objects set metadata='{"size":120,"mimetype":"image/png"}'
where name=pg_temp.browser_path(pg_temp.run_id(),pg_temp.browser_id(8,2));
create temp table retained_receipt as select result.* from complete_inputs cross join lateral
  pg_temp.submit_browser(pg_temp.run_id(),records,transfers) result;
select is((select records from retained_receipt),(select records from complete_inputs),'both planned capture outcomes are durable');
select is((select count(*) from public.session_browser_verification_assets where run_id=pg_temp.run_id()),2::bigint,
  'two captures own exactly two PNG assets');
select is(jsonb_array_length(pg_temp.transfers(pg_temp.run_id())),0,'the same transaction transfers both cleanup reservations');
select is((select (pg_temp.submit_browser(pg_temp.run_id(),records,transfers)).created_at from complete_inputs),
  (select created_at from retained_receipt),'an exact replay reuses the receipt after reservations are consumed');
select throws_ok($$select pg_temp.reserve_screenshot(pg_temp.run_id(),pg_temp.browser_id(8))$$,'23514',null,
  'an already retained path cannot acquire a new cleanup operation');
select throws_ok($$update storage.objects set metadata=jsonb_set(metadata,'{size}','121')
  where name=pg_temp.browser_path(pg_temp.run_id(),pg_temp.browser_id(8))$$,'23514',null,
  'a delayed metadata write cannot replace a transferred object');
select throws_ok($$update public.session_browser_verification_assets set size_bytes=0$$,'23514',null,
  'asset metadata stays immutable even with table-owner rights');

select pg_temp.reserve_screenshot(pg_temp.run_id('partial'),pg_temp.browser_id(8,3));
select pg_temp.store_screenshot(pg_temp.run_id('partial'),pg_temp.browser_id(8,3));
select pg_temp.submit_browser(pg_temp.run_id('partial'),jsonb_build_array(pg_temp.receipt('open',3),
  '{"key":"review","kind":"screenshot","path":"/fixtures/review","policy":"isolated-fixture-v1",
   "status":"failed","reason":"capture_failed"}'::jsonb),pg_temp.transfers(pg_temp.run_id('partial')));
select is((select records->1->>'status' from public.session_browser_verification_receipts where run_id=pg_temp.run_id('partial')),
  'failed','a failed required capture remains explicitly nonpassing next to a valid capture');
select is((select count(*) from public.session_browser_verification_assets where run_id=pg_temp.run_id('partial')),1::bigint,
  'a failed capture owns no asset');

select ok(public.authorize_session_browser_screenshot(pg_temp.run_id('revoked'),1,repeat('b',40),repeat('c',40),pg_temp.scope_id()),
  'the grant is live before capture starts');
select pg_temp.reserve_screenshot(pg_temp.run_id('revoked'),pg_temp.browser_id(8,4));
select pg_temp.store_screenshot(pg_temp.run_id('revoked'),pg_temp.browser_id(8,4));
select public.revoke_factory_execution_grant(workspace_id,factory_id,pg_temp.browser_id(0),id,version,'Revoked while capturing')
from browser_grant;
select throws_ok($$select pg_temp.submit_browser(pg_temp.run_id('revoked'),jsonb_build_array(pg_temp.receipt('open',4),
  '{"key":"review","kind":"screenshot","path":"/fixtures/review","policy":"isolated-fixture-v1",
   "status":"failed","reason":"capture_failed"}'::jsonb),pg_temp.transfers(pg_temp.run_id('revoked')))$$,
  '42501',null,'tool approval revoked between capture and transfer prevents publication');
select is(jsonb_array_length(pg_temp.transfers(pg_temp.run_id('revoked'))),1,'revoked capture leaves the upload for cleanup');

grant select on screenshot_runs to authenticated;
set local role authenticated;
set local request.jwt.claim.role='authenticated';
set local request.jwt.claim.sub='58400000-0000-4000-8000-000000000001';
select is((select count(*) from public.session_browser_verification_assets where run_id=pg_temp.run_id()),2::bigint,
  'the exact authorized session reviewer can inspect durable metadata');
select is((select count(*) from storage.objects where name=pg_temp.browser_path(pg_temp.run_id(),pg_temp.browser_id(8))),
  0::bigint,'the reviewer uses the authorized proxy and cannot directly access or sign screenshot Storage');
select is((select count(*) from storage.objects where name=pg_temp.browser_path(pg_temp.run_id('revoked'),pg_temp.browser_id(8,4))),
  0::bigint,'unpublished uploaded pixels remain private even to the workspace owner');
select throws_ok($$select public.authorize_session_browser_screenshot(pg_temp.run_id(),1,repeat('b',40),repeat('c',40),'untrusted')$$,
  '42501',null,'browser clients cannot invoke the trusted capture authorization');
set local request.jwt.claim.sub='58400000-0000-4000-8000-000000000002';
select is((select count(*) from public.session_browser_verification_assets),0::bigint,'another workspace cannot inspect screenshot manifests');
select is((select count(*) from storage.objects where bucket_id='session-validation-evidence'),0::bigint,
  'another workspace cannot read stored screenshot bytes');
reset role;

select * from finish();
rollback;
