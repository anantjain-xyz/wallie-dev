-- "Open for review now": a person allowed to approve the held stage can end an
-- active review-ready hold early. The release is recorded with the member and
-- a distinct outcome, serializes on the session lock, and refuses everyone the
-- approval rule refuses.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role='service_role';

\ir fixtures/review_hold.psql

create function pg_temp.rr_release(target_session uuid, member uuid)
returns text language sql as $$
  select public.release_session_review_hold(target_session,'b1b2c3d4-0001-4000-8000-000000000001',
    (select current_artifact_id from public.sessions where id=target_session),member);
$$;

-- Grants -------------------------------------------------------------------------------
select ok(not has_function_privilege('anon','public.release_session_review_hold(uuid,uuid,uuid,uuid)','EXECUTE')
  and not has_function_privilege('authenticated','public.release_session_review_hold(uuid,uuid,uuid,uuid)','EXECUTE')
  and has_function_privilege('service_role','public.release_session_review_hold(uuid,uuid,uuid,uuid)','EXECUTE'),
  'only the service role releases holds');
select ok((select relrowsecurity from pg_class where oid='public.session_review_hold_releases'::regclass)
  and has_table_privilege('authenticated','public.session_review_hold_releases','SELECT')
  and not has_table_privilege('authenticated','public.session_review_hold_releases','INSERT')
  and not has_table_privilege('service_role','public.session_review_hold_releases','INSERT'),
  'members read releases; only the definer RPC writes them');
select ok((select prosecdef and proconfig @> array['search_path=""']
  from pg_proc where oid='public.release_session_review_hold(uuid,uuid,uuid,uuid)'::regprocedure),
  'the release RPC is a definer with an empty search path');

select pg_temp.hold_pipeline('5e5e0000-0000-4000-8000-0000000000b1','Member release');
-- Owners and admins approve when no list is set and anyone-can-approve is off.
update public.pipeline_stages set anyone_can_approve=false
  where pipeline_id='5e5e0000-0000-4000-8000-0000000000b1';
select public.save_pipeline_review_ready_hold('b1b2c3d4-0001-4000-8000-000000000001',
  '5e5e0000-0000-4000-8000-0000000000b1','a1b2c3d4-0001-4000-8000-000000000001',0,true,1800);

create temp table rr_main as select pg_temp.hold_fixture('Open held review',
  '5e5e0000-0000-4000-8000-0000000000b1',repeat('b',40)) as session_id;
select ok((select pg_temp.hold_sync(session_id,7301) from rr_main),'canonical PR synchronizes');
select ok((select sync.review_hold_started_at is not null and sync.review_hold_released_at is null
  from rr_main f join public.session_pr_sync sync on sync.session_id=f.session_id),'the review gate is held');

-- Authorization: no approver list means owners and admins only.
select is(pg_temp.rr_release((select session_id from rr_main),'c1b2c3d4-0002-4000-8000-000000000002'),'forbidden',
  'a plain member cannot open the review when only owners and admins approve');
select is(pg_temp.rr_release((select session_id from rr_main),'c1b2c3d4-0003-4000-8000-000000000003'),'forbidden',
  'an agent member can never open the review');
select is(pg_temp.rr_release((select session_id from rr_main),gen_random_uuid()),'forbidden',
  'an unknown member cannot open the review');
select is(public.release_session_review_hold((select session_id from rr_main),gen_random_uuid(),
  (select current_artifact_id from public.sessions where id=(select session_id from rr_main)),
  'c1b2c3d4-0001-4000-8000-000000000001'),'not_held','another workspace cannot reach the session');
select is(public.release_session_review_hold((select session_id from rr_main),'b1b2c3d4-0001-4000-8000-000000000001',
  gen_random_uuid(),'c1b2c3d4-0001-4000-8000-000000000001'),'not_held','another artifact is not held');
select ok((select sync.review_hold_released_at is null and s.phase_status='in_progress'
  and not exists(select 1 from public.session_review_hold_releases r where r.session_id=s.id)
  from rr_main f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id),
  'refusals leave the hold untouched');
select throws_ok($$select public.release_session_review_hold(null,null,null,null)$$,'22023',null,
  'missing identities are rejected');

-- The owner may approve, so the owner may open the review now.
select is(pg_temp.rr_release((select session_id from rr_main),'c1b2c3d4-0001-4000-8000-000000000001'),'released',
  'the owner opens the held review');
select ok((select s.phase_status='awaiting_review' and sync.review_hold_outcome='released_by_member'
    and sync.review_hold_released_at is not null and sync.pending_review_artifact_id is null
  from rr_main f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id),
  'the hold closes with a distinct outcome and the gate is promoted');
select ok((select r.member_id='c1b2c3d4-0001-4000-8000-000000000001' and r.artifact_id=s.current_artifact_id
    and r.hold_started_at=sync.review_hold_started_at
  from rr_main f join public.sessions s on s.id=f.session_id join public.session_pr_sync sync on sync.session_id=s.id
  join public.session_review_hold_releases r on r.session_id=s.id),'the release records who opened the review');
select is((select count(*) from public.session_conversation_messages m join public.sessions s on s.id=m.session_id
  where m.session_id=(select session_id from rr_main) and m.kind='review_ready' and m.artifact_id=s.current_artifact_id),
  1::bigint,'the review-ready message is appended once');
select is(pg_temp.rr_release((select session_id from rr_main),'c1b2c3d4-0001-4000-8000-000000000001'),'not_held',
  'a second release is a no-op');
select is(public.settle_session_review_hold((select session_id from rr_main),
  (select current_artifact_id from public.sessions where id=(select session_id from rr_main)),'review_ready','[]'::jsonb,null),
  'not_held','a late reconciler settle finds no hold');
select throws_ok($$update public.session_review_hold_releases set member_id=member_id$$,'23514',null,
  'releases are immutable');

-- An explicit approver list is the rule: listed members may, owners not listed may not.
update public.pipeline_stages set approver_member_ids=array['c1b2c3d4-0002-4000-8000-000000000002'::uuid]
  where pipeline_id='5e5e0000-0000-4000-8000-0000000000b1';
create temp table rr_listed as select pg_temp.hold_fixture('Open held review by approver',
  '5e5e0000-0000-4000-8000-0000000000b1',repeat('c',40)) as session_id;
select ok((select pg_temp.hold_sync(session_id,7302) from rr_listed),'listed: canonical PR synchronizes');
select is(pg_temp.rr_release((select session_id from rr_listed),'c1b2c3d4-0001-4000-8000-000000000001'),'forbidden',
  'an owner outside the approver list cannot open the review');
select is(pg_temp.rr_release((select session_id from rr_listed),'c1b2c3d4-0002-4000-8000-000000000002'),'released',
  'a listed approver opens the review');

-- Anyone-can-approve stages let any active human member open the review.
update public.pipeline_stages set approver_member_ids='{}', anyone_can_approve=true
  where pipeline_id='5e5e0000-0000-4000-8000-0000000000b1';
create temp table rr_anyone as select pg_temp.hold_fixture('Open held review by anyone',
  '5e5e0000-0000-4000-8000-0000000000b1',repeat('d',40)) as session_id;
select ok((select pg_temp.hold_sync(session_id,7303) from rr_anyone),'anyone: canonical PR synchronizes');
update public.workspace_members set is_active=false where id='c1b2c3d4-0002-4000-8000-000000000002';
select is(pg_temp.rr_release((select session_id from rr_anyone),'c1b2c3d4-0002-4000-8000-000000000002'),'forbidden',
  'an inactive member cannot open the review');
update public.workspace_members set is_active=true where id='c1b2c3d4-0002-4000-8000-000000000002';
select is(pg_temp.rr_release((select session_id from rr_anyone),'c1b2c3d4-0002-4000-8000-000000000002'),'released',
  'any active human member opens the review when anyone can approve');

-- The release record is session scoped: a member reads it only with access to
-- the session's factory, not through workspace membership alone.
select is(pg_temp.hold_member_rows('public.session_review_hold_releases',(select session_id from rr_anyone),
  'c1b2c3d4-0002-4000-8000-000000000002'),1::bigint,'a member with access to the session''s factory reads its release');

-- Approval also requires a live grant on the session's factory; so does release.
create temp table rr_unscoped as select pg_temp.hold_fixture('Open held review without factory access',
  '5e5e0000-0000-4000-8000-0000000000b1',repeat('f',40)) as session_id;
select ok((select pg_temp.hold_sync(session_id,7305) from rr_unscoped),'unscoped: canonical PR synchronizes');
update public.factory_members set revoked_at=now()
  where member_id='c1b2c3d4-0002-4000-8000-000000000002'
    and factory_id=(select factory_id from public.sessions where id=(select session_id from rr_unscoped));
select is(pg_temp.rr_release((select session_id from rr_unscoped),'c1b2c3d4-0002-4000-8000-000000000002'),'forbidden',
  'a member without access to the session''s factory cannot open the review');
select ok((select sync.review_hold_released_at is null and not exists(select 1 from public.session_review_hold_releases r
    where r.session_id=sync.session_id)
  from public.session_pr_sync sync where sync.session_id=(select session_id from rr_unscoped)),
  'a refused release leaves the hold in place and records nothing');
select is(pg_temp.hold_member_rows('public.session_review_hold_releases',(select session_id from rr_anyone),
  'c1b2c3d4-0002-4000-8000-000000000002'),0::bigint,'a member without access to the session''s factory reads no release');
select is(pg_temp.hold_member_rows('public.session_review_hold_releases',(select session_id from rr_anyone),
  'c1b2c3d4-0001-4000-8000-000000000001'),1::bigint,'the workspace owner still reads the release');

-- A canceled session's hold cannot be released.
create temp table rr_canceled as select pg_temp.hold_fixture('Canceled held review',
  '5e5e0000-0000-4000-8000-0000000000b1',repeat('e',40)) as session_id;
select ok((select pg_temp.hold_sync(session_id,7304) from rr_canceled),'canceled: canonical PR synchronizes');
update public.sessions set archived_at=now() where id=(select session_id from rr_canceled);
select is(pg_temp.rr_release((select session_id from rr_canceled),'c1b2c3d4-0001-4000-8000-000000000001'),'not_held',
  'an archived session has no hold to release');

-- A release outlives the account of the member who made it.
create temp table rr_audit as select to_jsonb(release) - 'member_id' as body from public.session_review_hold_releases release
  where release.member_id='c1b2c3d4-0002-4000-8000-000000000002';
select isnt_empty('select * from rr_audit','the approver has released a hold');
select lives_ok($$delete from auth.users where id=(select user_id from public.workspace_members
  where id='c1b2c3d4-0002-4000-8000-000000000002')$$,'an account that released a hold can be deleted');
select set_eq($$select to_jsonb(release) - 'member_id' from public.session_review_hold_releases release where release.member_id is null$$,
  'select body from rr_audit','its releases stay, without the member');
select throws_ok($$update public.session_review_hold_releases set member_id=null where member_id is not null$$,'23514',null,
  'a release of a present member keeps that member');

select * from finish();
rollback;
