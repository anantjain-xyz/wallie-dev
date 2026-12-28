begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
\set creation_namespace 57120000
\ir fixtures/factory_machine_creation.psql

select public.issue_factory_machine_token(workspace_id,factory_id,pg_temp.creation_id(1),id,version,
  pg_temp.creation_id(31),repeat('a',64),'Creation transport','{sessions:create,sessions:read,sessions:cancel}') from creation_grant;

create function pg_temp.machine_mutation(
  p_operation public.factory_session_mutation_operation, p_key integer, p_payload jsonb,
  p_surface public.factory_command_surface default 'api'
) returns jsonb language plpgsql as $$
declare permit record; physical_request uuid := gen_random_uuid(); result jsonb;
begin
  select * into strict permit from public.admit_factory_command(pg_temp.creation_id(2),pg_temp.creation_factory_id(),'machine_token',
    pg_temp.creation_id(31),repeat('a',64),internal.session_mutation_scope(p_operation),physical_request,repeat('b',64),p_surface);
  if permit.status <> 'admitted' then raise exception 'Fixture admission failed: %', permit.status; end if;
  result := public.execute_factory_session_mutation(pg_temp.creation_id(2),pg_temp.creation_factory_id(),'machine_token',
    pg_temp.creation_id(31),repeat('a',64),physical_request,repeat('b',64),p_surface,permit.admission_id,permit.lease_id,
    p_operation,pg_temp.creation_id(p_key),p_payload);
  perform public.release_factory_command_admission(permit.admission_id,permit.lease_id);
  return result;
end;
$$;

create function pg_temp.machine_create(
  p_key integer, p_title text default 'Draft a proposal', p_repo uuid default pg_temp.creation_id(21),
  p_agent uuid default null, p_surface public.factory_command_surface default 'api'
) returns jsonb language sql as $$
  select pg_temp.machine_mutation('create',p_key,jsonb_build_object('title',p_title,'prompt','Read the request.',
    'agentId',coalesce(p_agent,(select id from creation_agent)),'repositoryId',p_repo,'draftSpecification',true),p_surface)
$$;

create function pg_temp.browser_create(
  p_key integer, p_draft boolean default true
) returns table(session_id uuid, session_number integer, workspace_slug text, job_id uuid, run_id uuid)
language sql as $$
  select * from public.create_session_command_once(pg_temp.creation_id(2),pg_temp.creation_id(3),pg_temp.creation_id(p_key),
    repeat('c',64),(select digest from original_definition),'Draft a proposal','Read the request.','codex','gpt-5.5','{}',
    session_github_repository_id=>pg_temp.creation_id(21),target_factory_id=>pg_temp.creation_factory_id(),draft_specification=>p_draft)
$$;

create temp table original_machine_create as select pg_temp.machine_create(101) receipt;
select ok((select receipt->>'replayed'='false' and receipt->>'receiptId' is not null from original_machine_create),
  'the machine caller gets a committed business receipt for its new session');
select ok((select (session.workspace_id, session.factory_id, session.github_repository_id, session.specification_stage_id) =
    (pg_temp.creation_id(2), pg_temp.creation_factory_id(), pg_temp.creation_id(21), pg_temp.creation_id(11))
  and session.creator_member_id is null and session.creator_service_principal_id=(select id from creation_principal)
  and job.requested_by_member_id is null and run.triggered_by_member_id is null
  and run.agent_id=(select id from creation_agent)
  from original_machine_create created
  join public.sessions session on session.id=(created.receipt->>'sessionId')::uuid
  join public.agent_jobs job on job.id=(created.receipt->>'jobId')::uuid
  join public.agent_runs run on run.id=(created.receipt->>'runId')::uuid),
  'an explicit non-default factory pins its writer, named agent and specification without fabricating a human actor');
select is((select row(run.requester_kind, run.requester_service_principal_id)::text
  from original_machine_create created join public.agent_runs run on run.id=(created.receipt->>'runId')::uuid),
  (select row('service', id)::text from creation_principal),
  'the first run names the service account that requested it');
select ok((select inputs.invoking_actor_member_id is null and inputs.credential_owner_member_id is null
  and (inputs.invoking_actor_service_principal_id, inputs.credential_owner_service_principal_id,
     inputs.execution_grant_id, inputs.execution_grant_version, inputs.budget_payer_member_id) =
    (approved.service_principal_id, approved.service_principal_id, approved.id, approved.version, approved.budget_payer_member_id)
  from public.session_factory_admission_inputs inputs cross join creation_grant approved
  where inputs.session_id=(select (receipt->>'sessionId')::uuid from original_machine_create)),
  'the durable worker receipt preserves independent service invoker, credential owner and human budget attribution');
select ok((select author_kind='service' and originating_member_id is null
    and originating_service_principal_id=(select id from creation_principal) and author_label='Named machine author'
    and body_md='Read the request.'
  from public.session_conversation_messages where session_id=(select (receipt->>'sessionId')::uuid from original_machine_create)),
  'the first conversation message names the service principal as author');

select results_eq($q$select session_id, job_id, run_id from pg_temp.browser_create(101)$q$,
  $q$select (receipt->>'sessionId')::uuid, (receipt->>'jobId')::uuid, (receipt->>'runId')::uuid from original_machine_create$q$,
  'equivalent browser command returns the original machine-created session and first execution');
select ok((select pg_temp.machine_create(101,'  Draft a proposal   ',p_surface=>'mcp') = receipt || '{"replayed":true}'::jsonb
  from original_machine_create), 'a new transport permit on a different surface recovers the same durable result');
select throws_ok($q$select pg_temp.machine_create(101,'Changed title')$q$, 'P0005', null,
  'the same business key rejects a changed intent');
select throws_ok($q$select pg_temp.browser_create(101,p_draft=>false)$q$, 'P0005', null,
  'changing the specification choice cannot replay the same cross-surface command');

create temp table original_browser_create as select * from pg_temp.browser_create(102);
create temp table replay_machine_create as select pg_temp.machine_create(102) receipt;
select ok((select (replayed.receipt->>'sessionId')::uuid=created.session_id and replayed.receipt->>'replayed'='true'
  from replay_machine_create replayed cross join original_browser_create created),
  'a machine caller can recover an equivalent browser-first receipt under the same exact grant');
select ok((select receipt.actor_member_id=pg_temp.creation_id(3) and receipt.actor_service_principal_id is null
    and message.author_kind='user'
  from internal.session_mutation_receipts receipt join public.session_conversation_messages message
    on (message.session_id, message.sequence)=(receipt.session_id,1)
  where receipt.request_id=pg_temp.creation_id(102)),
  'replay preserves original human provenance and prompt author');
select is((select count(*) from public.sessions where factory_id=pg_temp.creation_factory_id()),2::bigint,
  'two logical keys across transports create exactly two sessions');
select is((select count(*) from public.session_conversation_messages where factory_id=pg_temp.creation_factory_id()),2::bigint,
  'each canonical session has one initial prompt across replays');

select throws_ok($q$select pg_temp.machine_create(103,p_repo=>pg_temp.creation_id(22))$q$, 'PT422',
  'The requested repository is not the writable repository of the execution grant.',
  'read context cannot replace the exact writable repository');
select throws_ok($q$select pg_temp.machine_create(103,p_repo=>pg_temp.creation_id(999))$q$, 'PT422',
  'The requested repository is not the writable repository of the execution grant.',
  'an unknown repository gets the same refusal, so its existence is not revealed');
select throws_ok($q$select pg_temp.machine_create(103,p_agent=>pg_temp.creation_id(40))$q$, 'PT422', null,
  'a different agent cannot replace the factory’s pinned implementation agent');

select is((select row(run.requester_kind, run.requester_service_principal_id)::text
  from original_browser_create created join public.agent_runs run on run.id=created.run_id),
  row('human', null::uuid)::text, 'a session created in the browser has a human requester');

create function pg_temp.start_cancel_generation(p_job_id uuid, p_attempt integer) returns uuid language plpgsql as $$
begin
  update public.agent_jobs set status='running',attempt_count=p_attempt,
    git_continuity_release_revision=(select revision from public.get_git_continuity_release_state())
  where id=p_job_id;
  return public.start_session_job_attempt(p_job_id,p_attempt,pg_temp.creation_id(11),0,
    'codex','gpt-5.5','code','wallie/cancel-fixture-' || p_attempt);
end;
$$;
create function pg_temp.machine_cancel(p_key integer, p_session_id uuid, p_run_id uuid) returns jsonb language sql as $$
  select pg_temp.machine_mutation('cancel',p_key,jsonb_build_object('sessionId',p_session_id,'expectedRunId',p_run_id))
$$;
create function pg_temp.browser_cancel(p_key integer, p_session_id uuid, p_run_id uuid)
returns table(job_ids uuid[], run_ids uuid[], replayed boolean) language sql as $$
  select * from public.cancel_session_command_once(pg_temp.creation_id(2),pg_temp.creation_factory_id(),pg_temp.creation_id(3),
    p_session_id,pg_temp.creation_id(p_key),repeat('c',64),p_run_id)
$$;

-- A receiver subscribed to cancellations before the first one below.
create temp table cancel_subscription as select public.create_factory_event_subscription(pg_temp.creation_id(2),
  pg_temp.creation_factory_id(),pg_temp.creation_id(1),'Cancellations','https://events.example.test/cancel','machine_token',
  pg_temp.creation_id(31),'{session.canceled}','synthetic-encrypted-signer') id;
select ok((select public.confirm_factory_event_subscription(pg_temp.creation_id(2),pg_temp.creation_factory_id(),
    pg_temp.creation_id(1),subscription.id,repeat('c',64))
  from cancel_subscription subscription cross join lateral public.begin_factory_event_subscription_verification(
    pg_temp.creation_id(2),pg_temp.creation_factory_id(),pg_temp.creation_id(1),subscription.id,repeat('c',64))),
  'the cancellation receiver is verified');

create temp table stale_cancel_target as
  select session_id,job_id,pg_temp.start_cancel_generation(job_id,1) run_id from original_browser_create;
create temp table exact_cancel_target as
  select session_id,job_id,pg_temp.start_cancel_generation(job_id,2) run_id from original_browser_create;
select throws_ok($q$select pg_temp.machine_cancel(110,session_id,run_id) from stale_cancel_target$q$,
  'P0003','Session generation changed.','a stale machine cancellation cannot touch a newer attempt of the same job');
create temp table exact_machine_cancel as
  select pg_temp.machine_cancel(110,session_id,run_id) receipt from exact_cancel_target;
select ok((select receipt->'jobIds'=jsonb_build_array(target.job_id) and receipt->'runIds'=jsonb_build_array(target.run_id)
  and receipt->>'replayed'='false' and receipt->>'phaseStatus'='rejected'
  from exact_machine_cancel cross join exact_cancel_target target),
  'the exact machine request returns and parks only the active generation');
select results_eq($q$select canceled.* from exact_cancel_target target
    cross join lateral pg_temp.browser_cancel(110,target.session_id,target.run_id) canceled$q$,
  $q$select array[job_id],array[run_id],true from exact_cancel_target$q$,
  'browser retry recovers the exact machine cancellation even after the phase changes');
select throws_ok($q$select pg_temp.machine_cancel(110,session_id,run_id) from stale_cancel_target$q$,
  'P0005',null,'an accepted cancellation key conflicts with changed intent before checking lifecycle state');
select is((select count(*) from public.agent_run_messages message join exact_cancel_target target on target.run_id=message.agent_run_id
  where message.kind='worker_error' and message.message_md like '**Canceled:** %'),1::bigint,
  'machine first and browser replay record one cancellation diagnostic');
select ok((select receipt.actor_member_id is null and receipt.actor_service_principal_id=(select id from creation_principal)
  from internal.session_mutation_receipts receipt
  where receipt.operation='cancel' and receipt.request_id=pg_temp.creation_id(110)),
  'browser replay retains the original machine actor');

create temp table browser_first_cancel_target as select * from pg_temp.browser_create(104);
select results_eq($q$select canceled.* from browser_first_cancel_target target
    cross join lateral pg_temp.browser_cancel(111,target.session_id,target.run_id) canceled$q$,
  $q$select array[job_id],array[run_id],false from browser_first_cancel_target$q$,
  'browser can cancel first against a queued exact generation in the same approved factory');
select ok((select result->'jobIds'=jsonb_build_array(job_id) and result->'runIds'=jsonb_build_array(run_id) and result->>'replayed'='true'
  from browser_first_cancel_target cross join lateral pg_temp.machine_cancel(111,session_id,run_id) result),
  'machine replay recovers an exact browser-first cancellation');
select is((select count(*) from public.agent_run_messages message join browser_first_cancel_target target on target.run_id=message.agent_run_id
  where message.kind='worker_error' and message.message_md like '**Canceled:** %'),1::bigint,
  'browser first and machine replay also record one cancellation diagnostic');

select pg_temp.activate_creation(2,false);
select results_eq($q$select session_id,job_id,run_id from public.find_session_creation_command(
    pg_temp.creation_id(2),pg_temp.creation_id(3),pg_temp.creation_id(101),repeat('c',64),
    pg_temp.creation_factory_id(),draft_specification=>true)$q$,
  $q$select (receipt->>'sessionId')::uuid,(receipt->>'jobId')::uuid,(receipt->>'runId')::uuid from original_machine_create$q$,
  'an API-first browser replay can recover the original receipt before consulting a changed activation');
select throws_ok($q$select * from public.find_session_creation_command(
    pg_temp.creation_id(2),pg_temp.creation_id(3),pg_temp.creation_id(101),repeat('d',64),
    pg_temp.creation_factory_id(),draft_specification=>true)$q$,'P0005',null,
  'browser replay alias still requires the original browser request fingerprint');
select ok((select actor_member_id is null and actor_service_principal_id=(select id from creation_principal)
  from internal.session_mutation_receipts where operation='create' and request_id=pg_temp.creation_id(101)),
  'binding the browser replay alias preserves the original machine receipt actor');
select throws_ok($q$select pg_temp.machine_create(103)$q$, 'PT422', null,
  'new machine work never falls back to personal credentials when activation changes');
select results_eq($q$select * from pg_temp.browser_create(102)$q$, 'select * from original_browser_create',
  'exact original browser replay survives a later activation while its pinned grant stays live');
select ok((select pg_temp.machine_create(101) = receipt || '{"replayed":true}'::jsonb from original_machine_create),
  'exact machine replay also survives a later activation while its original grant stays live');

-- With activation 2 a browser session has no execution grant, so its
-- cancellation goes to session_cancellation_requests instead of
-- session_mutation_receipts. Receivers must get the same fields either way.
insert into public.user_codex_credentials(user_id,credential_type,encrypted_credential)
values (pg_temp.creation_id(1),'platform_api_key','synthetic-personal-credential');
create temp table grantless_cancel_target as select * from public.create_session_command_once(
  pg_temp.creation_id(2),pg_temp.creation_id(3),pg_temp.creation_id(105),repeat('c',64),
  (select revision.canonical_digest from public.factory_definition_activations activation
    join public.factory_definition_revisions revision on revision.id=activation.revision_id
    where activation.factory_id=pg_temp.creation_factory_id() and activation.activation_number=2),
  'Draft a proposal','Read the request.','codex','gpt-5.5','{}',
  session_github_repository_id=>pg_temp.creation_id(21),target_factory_id=>pg_temp.creation_factory_id());
select is((select count(*) from grantless_cancel_target target
    cross join lateral pg_temp.browser_cancel(112,target.session_id,target.run_id)),1::bigint,
  'a browser session without an execution grant can be canceled');
select results_eq($q$select 'no grant' from internal.session_cancellation_requests where workspace_id=pg_temp.creation_id(2)
    union all select 'grant' from internal.session_mutation_receipts
      where workspace_id=pg_temp.creation_id(2) and operation='cancel' order by 1$q$,
  $q$values ('grant'),('grant'),('no grant')$q$,'both cancellation records are in use');
select results_eq($q$select event.payload->>'sessionId',event.payload->>'runId' from internal.factory_outbound_events event
    where event.workspace_id=pg_temp.creation_id(2) and event.event_type='session.canceled' order by 1$q$,
  $q$select session_id::text,run_id::text from (select session_id,run_id from exact_cancel_target
    union all select session_id,run_id from browser_first_cancel_target
    union all select session_id,run_id from grantless_cancel_target) canceled order by 1$q$,
  'session.canceled names the canceled run for a machine cancel, a browser cancel and a cancel without a grant');

select public.revoke_factory_machine_token(pg_temp.creation_id(2),pg_temp.creation_factory_id(),pg_temp.creation_id(1),
  (select id from creation_grant),pg_temp.creation_id(31));
select is((select status::text from public.admit_factory_command(pg_temp.creation_id(2),pg_temp.creation_factory_id(),'machine_token',
  pg_temp.creation_id(31),repeat('a',64),'sessions:create',gen_random_uuid(),repeat('b',64),'api')),'unauthorized',
  'the old request credential cannot submit any further commands');

create function pg_temp.start_created_work() returns uuid language plpgsql as $$
declare receipt jsonb; job_id uuid; started uuid;
begin
  select created.receipt into strict receipt from original_machine_create created;
  job_id:= (receipt->>'jobId')::uuid;
  update public.agent_jobs set status='running',attempt_count=1,
    git_continuity_release_revision=(select revision from public.get_git_continuity_release_state())
  where id=job_id;
  started:= public.start_session_job_attempt(job_id,1,pg_temp.creation_id(11),0,
    'codex','gpt-5.5','code','wallie/machine-create-fixture');
  perform public.pin_session_job_git_input(job_id,1,started,pg_temp.creation_id(21),'main',repeat('a',40));
  update public.agent_runs set sandbox_provider='e2b',sandbox_connection_revision=pg_temp.creation_id(41) where id=started;
  if not public.pin_session_attempt_manifest(job_id,started,1,repeat('b',64),24,3,repeat('a',40),'[]','workerd',7,'high',null) then
    raise exception 'Fixture did not pin the original service-backed attempt.';
  end if;
  return started;
end;
$$;
create temp table owned_machine_run as select pg_temp.start_created_work() id;
select is((select resolved.encrypted_value from original_machine_create created cross join owned_machine_run run
  cross join lateral public.resolve_factory_run_credential(pg_temp.creation_id(2),(created.receipt->>'jobId')::uuid,run.id,1) resolved),
  'synthetic-worker-secret','the worker can resolve the original scoped service binding after transport token revocation');
select ok((select receipt.service_principal_id=(select id from creation_principal)
  and manifest.credential_owner_member_id is null
  from public.factory_run_credential_receipts receipt join public.session_attempt_manifests manifest using (run_id)
  where receipt.run_id=(select id from owned_machine_run)),
  'the exact attempt’s credential receipt remains attributable to the named service principal');

create function pg_temp.can_read_archived_benchmark_source() returns boolean language plpgsql as $$
declare readable boolean;
begin
  perform public.archive_factory(pg_temp.creation_id(2),pg_temp.creation_factory_id(),pg_temp.creation_id(1));
  select internal.can_read_factory_benchmark_source(source) into readable from public.sessions source
  join original_machine_create created on source.id = (created.receipt->>'sessionId')::uuid;
  raise exception using errcode = 'QE001', message = 'Restore the factory before revoking the grant.';
exception when sqlstate 'QE001' then
  return readable;
end;
$$;
select ok(pg_temp.can_read_archived_benchmark_source(),
  'archiving the factory preserves historical evidence access under the exact current source grant');
select public.revoke_factory_execution_grant(pg_temp.creation_id(2),pg_temp.creation_factory_id(),pg_temp.creation_id(1),
  (select id from creation_grant),(select version from creation_grant),'Test revocation');
select is((select internal.can_read_factory_benchmark_source(source) from public.sessions source
  join original_machine_create created on source.id = (created.receipt->>'sessionId')::uuid),false,
  'the original grant must still authorize private benchmark source evidence');
select throws_ok($q$select resolved.encrypted_value from original_machine_create created cross join owned_machine_run run
  cross join lateral public.resolve_factory_run_credential(pg_temp.creation_id(2),(created.receipt->>'jobId')::uuid,run.id,1) resolved$q$,
  '42501',null,'current execution grant revocation still fences worker credential release');
select throws_ok($q$select * from pg_temp.browser_create(102)$q$, '42501', null,
  'a revoked execution grant cannot recover the original browser response through the shared receipt');

select * from finish();
rollback;
