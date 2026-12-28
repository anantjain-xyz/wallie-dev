-- invariant-oracle: allow FrozenHasNoWork -- approves and archives linked sessions by a direct write while their first job is still queued
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();
\set op651_fixture_namespace 67310000
\ir fixtures/factory_automation_dry_run.psql

select public.set_git_continuity_release(true, revision, 'Isolated Linear outcomes fixture')
from public.get_git_continuity_release_state() where not enabled;

insert into public.workspace_secrets(id, workspace_id, key, encrypted_value)
values (pg_temp.op651_id(51), pg_temp.op651_id(11), 'LINEAR_API_KEY', 'linear-outcomes-fixture-ciphertext');

create temp table linear_outcome_scope as
select scope.*, installed.installation_id, installed.generation, mapped.resource_id, mapped.revision as mapping_revision
from op651_scope scope
cross join lateral public.configure_connector_installation(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1),
  'linear', pg_temp.op651_id(52)::text, pg_temp.op651_id(52)::text, 0, pg_temp.op651_id(51), 1) installed
cross join lateral public.publish_connector_resource_mapping(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1),
  installed.installation_id, installed.generation, 'team', pg_temp.op651_id(53)::text, 0, true) mapped;

select public.link_connector_actor(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1), scope.installation_id,
  scope.generation, 'linear', pg_temp.op651_id(52)::text, pg_temp.op651_id(56)::text, 'human')
from linear_outcome_scope scope;
select public.configure_linear_issue_discovery(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1),
  scope.resource_id, 0, scope.mapping_revision, array[pg_temp.op651_id(54)], true)
from linear_outcome_scope scope;

create function pg_temp.read_linear_write_config() returns jsonb language sql as $$
  select public.read_linear_connector_outbound_config(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1), scope.resource_id)
  from linear_outcome_scope scope
$$;
create function pg_temp.configure_linear_write(
  p_expected_revision bigint, p_comments_enabled boolean, p_team integer default null, p_from integer default null,
  p_to integer default null, p_mapping_revision bigint default 1, p_owner integer default 1
) returns bigint language sql as $$
  select public.configure_linear_connector_outbound(scope.workspace_id, scope.factory_id, pg_temp.op651_id(p_owner),
    scope.resource_id, p_expected_revision, p_mapping_revision, p_comments_enabled,
    case when p_team is not null then pg_temp.op651_id(p_team) end,
    case when p_from is not null then pg_temp.op651_id(p_from) end,
    case when p_to is not null then pg_temp.op651_id(p_to) end)
  from linear_outcome_scope scope
$$;
create function pg_temp.linear_outcome_issue(p_slot integer, p_span text default null, p_invalid_span boolean default false)
returns jsonb language sql as $$
  select jsonb_build_object(
    'id', pg_temp.op651_id(p_slot), 'identifier', 'OUT-' || p_slot, 'title', 'Private Linear title',
    'description', 'Private Linear task description',
    'url', 'https://linear.app/fixture/issue/OUT-' || p_slot || '/test-issue',
    'team_id', pg_temp.op651_id(53), 'project_id', pg_temp.op651_id(57), 'state_id', pg_temp.op651_id(54),
    'creator_id', pg_temp.op651_id(56), 'label_ids', '[]'::jsonb, 'previous_identifiers', '[]'::jsonb
  ) || case when p_span is null then '{}'::jsonb else jsonb_build_object(
    'origin_span_id', p_span, 'origin_span_started_at', timestamptz '2026-10-02T12:00:00Z',
    'origin_issue_updated_at', case when p_invalid_span then timestamptz '2026-10-01T12:00:00Z'
      else timestamptz '2026-10-03T12:00:00Z' end)
  end
$$;
create function pg_temp.admit_linear_outcomes(p_cursor bigint, p_input jsonb) returns integer language sql as $$
  select public.commit_linear_issue_discovery_page(scope.workspace_id, scope.factory_id, scope.resource_id,
    1, scope.generation, scope.mapping_revision, p_cursor, pg_temp.op651_id(52), pg_temp.op651_id(56), p_input, null)
  from linear_outcome_scope scope
$$;
create function pg_temp.linear_outcome_session(p_slot integer) returns uuid language sql stable as $$
  select session_id from internal.linear_issue_discovery_receipts where issue_id = pg_temp.op651_id(p_slot)
$$;

select is(pg_temp.read_linear_write_config(),
  '{"revision":0,"mappingRevision":1,"commentsEnabled":false,"statusMapping":null}'::jsonb,
  'a mapped resource defaults to no Linear write permission');
select ok(not has_function_privilege('authenticated',
    'public.configure_linear_connector_outbound(uuid,uuid,uuid,uuid,bigint,bigint,boolean,uuid,uuid,uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.resolve_linear_connector_delivery(uuid,uuid,uuid,bigint)', 'execute')
  and has_function_privilege('service_role', 'public.resolve_linear_connector_delivery(uuid,uuid,uuid,bigint)', 'execute')
  and not has_table_privilege('service_role', 'internal.linear_connector_notice_targets', 'select'),
  'browser users cannot configure writes or read transport credential material');
select throws_ok($$select pg_temp.configure_linear_write(0,true,p_owner=>2)$$, '42501', null,
  'a regular workspace member cannot opt into Linear writes');
select throws_ok($$select pg_temp.configure_linear_write(0,true,53,54)$$, '22023', null,
  'partial status configuration cannot authorize a provider transition');
select throws_ok($$select pg_temp.configure_linear_write(0,true,99,54,55)$$, '22023', null,
  'a team resource cannot authorize a status mapping for another team');
select is(pg_temp.admit_linear_outcomes(0,jsonb_build_array(pg_temp.linear_outcome_issue(101))), 1,
  'an admitted issue remains supported without an observed provider span');
select is((select count(*) from internal.connector_outbound_deliveries where session_id = pg_temp.linear_outcome_session(101)),
  0::bigint, 'historical sessions do not write until the owner opts in');
select is(pg_temp.configure_linear_write(0,true,53,54,55), 1::bigint,
  'the workspace owner opts into comments and one exact terminal status mapping');
select ok(pg_temp.read_linear_write_config() @> jsonb_build_object('revision', 1, 'mappingRevision', 1,
  'commentsEnabled', true, 'statusMapping', jsonb_build_object('teamId', pg_temp.op651_id(53),
    'fromStateId', pg_temp.op651_id(54), 'toStateId', pg_temp.op651_id(55))),
  'readback exposes the saved bounded mapping and its revision');
select throws_ok($$select pg_temp.configure_linear_write(0,true,53,54,55)$$, 'PT409', null,
  'an old configuration revision does not replace current authority');
select throws_ok($$select pg_temp.configure_linear_write(1,true,p_mapping_revision=>2)$$, 'PT409', null,
  'an old resource snapshot does not acquire authority');

select is(pg_temp.admit_linear_outcomes(1, jsonb_build_array(pg_temp.linear_outcome_issue(102, 'original-span-102'),
  pg_temp.linear_outcome_issue(103, 'invalid-span', true))), 2, 'verified discovery admits both exact issue IDs');
select is((select origin_span_id from internal.linear_issue_discovery_receipts where issue_id = pg_temp.op651_id(102)),
  'original-span-102', 'the canonical discovery receipt retains the original provider span');
select is((select origin_span_started_at from internal.linear_issue_discovery_receipts where issue_id = pg_temp.op651_id(102)),
  timestamptz '2026-10-02T12:00:00Z', 'the original state entry time is frozen at admission');
select is((select origin_span_id from internal.linear_issue_discovery_receipts where issue_id = pg_temp.op651_id(103)),
  null::text, 'an incoherent span is omitted without removing the linked session');
select is(pg_temp.admit_linear_outcomes(2, jsonb_build_array(pg_temp.linear_outcome_issue(102, 'later-span'))), 0,
  'repeat discovery cannot replace the admitted issue or its origin span');
select is((select origin_span_id from internal.linear_issue_discovery_receipts where issue_id = pg_temp.op651_id(102)),
  'original-span-102', 'later provider state-span snapshots cannot rewrite the origin');
select is((select count(*) from internal.connector_outbound_deliveries where logical_key = 'linear:accepted'
  and workspace_id = pg_temp.op651_id(11)), 2::bigint, 'each newly linked eligible issue queues one initial progress comment');
select ok(not exists (select 1 from internal.connector_outbound_deliveries where workspace_id = pg_temp.op651_id(11)
  and content::text ilike '%private linear%'), 'provider payloads exclude private Linear intake content');

create function pg_temp.focus_linear_notice(p_slot integer, p_key text) returns void language sql as $$
  update internal.connector_outbound_deliveries delivery set next_action_at =
    case when (delivery.session_id, delivery.logical_key) = (pg_temp.linear_outcome_session(p_slot), p_key)
      then clock_timestamp() else clock_timestamp() + interval '1 hour' end
  where delivery.workspace_id = pg_temp.op651_id(11) and delivery.status in ('queued', 'unknown', 'blocked')
$$;
select pg_temp.focus_linear_notice(102, 'linear:accepted');
create temp table first_linear_claim as select * from public.claim_connector_outbound_delivery('linear');
select is((select count(*) from first_linear_claim claim cross join lateral public.resolve_linear_connector_delivery(
  claim.delivery_id, claim.lease_id, claim.credential_ref, claim.credential_material_revision)), 0::bigint,
  'the resolver requires the exact pre-transport authorization');
select ok((select public.confirm_connector_outbound_authority(delivery_id, lease_id) from first_linear_claim),
  'the connector outbox grants a current send permit');
select is((select count(*) from first_linear_claim claim cross join lateral public.resolve_linear_connector_delivery(
  claim.delivery_id, claim.lease_id, claim.credential_ref, claim.credential_material_revision + 1)), 0::bigint,
  'a substituted credential revision cannot expose the key');
select ok(exists (select 1 from first_linear_claim claim cross join lateral public.resolve_linear_connector_delivery(
  claim.delivery_id, claim.lease_id, claim.credential_ref, claim.credential_material_revision) target
  where target.issue_id = pg_temp.op651_id(102) and target.external_tenant_id = pg_temp.op651_id(52)
    and target.resource_kind = 'team' and target.resource_external_id = pg_temp.op651_id(53)
    and target.origin_state_id = pg_temp.op651_id(54) and target.origin_team_id = pg_temp.op651_id(53)
    and target.origin_project_id = pg_temp.op651_id(57) and target.origin_span_id = 'original-span-102'
    and target.encrypted_api_key = 'linear-outcomes-fixture-ciphertext'
    and target.credential_material_revision = 1 and target.may_send),
  'the authorized lease resolves the exact issue, scope, origin and current credential');
select ok((select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'uncertain') from first_linear_claim),
  'a possible Linear write is retained for exact observation');

insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
select pg_temp.op651_id(301), session.workspace_id, session.id, session.current_stage_id, stage.slug, 1,
  to_jsonb('Private artifact contents'::text)
from public.sessions session join public.pipeline_stages stage on stage.id = session.current_stage_id
where session.id = pg_temp.linear_outcome_session(102);
update public.sessions session set phase_status = 'awaiting_review', current_artifact_id = pg_temp.op651_id(301),
  current_artifact_version = 1, artifact_review_revision = 5 where session.id = pg_temp.linear_outcome_session(102);
select ok(exists (select 1 from internal.connector_outbound_deliveries delivery join public.sessions session on session.id = delivery.session_id
  join public.pipeline_stages stage on stage.id = session.current_stage_id where delivery.content @> jsonb_build_object(
    'kind', 'review_ready', 'sessionId', session.id, 'workspaceSlug', 'op651-67310000', 'sessionNumber', session.number,
    'reviewTarget', jsonb_build_object('stageId', stage.id, 'stageSlug', stage.slug, 'artifactId', pg_temp.op651_id(301),
    'artifactVersion', 1, 'reviewRevision', 5, 'clarificationId', null))
  and delivery.content::text not ilike '%private artifact%'),
  'the review comment freezes the exact artifact link without transmitting artifact text');

create temp table original_linear_review as
select id, content, deadline_at from internal.connector_outbound_deliveries
where session_id = pg_temp.linear_outcome_session(102)
  and logical_key = 'linear:review:' || pg_temp.op651_id(301)::text;
select internal.queue_linear_connector_notice(session, 'linear:review:' || artifact.id::text,
  'review_ready', 'Do not replace the frozen reply.', artifact)
from public.sessions session join public.session_artifacts artifact on artifact.id = session.current_artifact_id
where session.id = pg_temp.linear_outcome_session(102);
select results_eq($$select id, content, deadline_at from internal.connector_outbound_deliveries
  where session_id = pg_temp.linear_outcome_session(102)
    and logical_key = 'linear:review:' || pg_temp.op651_id(301)::text$$,
  $$select id, content, deadline_at from original_linear_review$$,
  'requeueing a live Linear review notice preserves its original receipt, payload and deadline');

-- Final approval normally sets the terminal state and archives the linked session together.
update public.sessions set phase_status = 'approved', archived_at = clock_timestamp() where id in (
  pg_temp.linear_outcome_session(101), pg_temp.linear_outcome_session(102), pg_temp.linear_outcome_session(103));
select is((select count(*) from internal.connector_outbound_deliveries where workspace_id = pg_temp.op651_id(11)
  and content->>'kind' = 'outcome' and operation = 'reply'), 3::bigint,
  'archiving on final approval queues immutable outcomes, including for a prior session with no span');
select is((select count(*) from internal.connector_outbound_deliveries where workspace_id = pg_temp.op651_id(11)
  and operation = 'linear_status'), 1::bigint,
  'only the final approved session with the verified originating span and explicit mapping may transition');

select pg_temp.focus_linear_notice(102, 'linear:accepted');
create temp table linear_old_observation as select * from public.claim_connector_outbound_delivery('linear');
select ok((select current.kind = 'observing' and current.delivery_id = first.delivery_id
  from linear_old_observation current cross join first_linear_claim first),
  'an older maybe-written progress comment becomes observation-only');
select public.confirm_connector_outbound_authority(delivery_id, lease_id) from linear_old_observation;
select ok(exists (select 1 from linear_old_observation claim cross join lateral public.resolve_linear_connector_delivery(
  claim.delivery_id, claim.lease_id, claim.credential_ref, claim.credential_material_revision) target
  where not target.may_send and target.issue_id = pg_temp.op651_id(102)),
  'obsolete progress cannot be written while its exact unknown outcome remains observable');
select ok((select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'found', 'old-progress-comment')
  from linear_old_observation), 'an exact old observation can settle without changing the approved session');

select pg_temp.focus_linear_notice(103, 'linear:accepted');
create temp table linear_stale_send as select * from public.claim_connector_outbound_delivery('linear');
select public.confirm_connector_outbound_authority(delivery_id, lease_id) from linear_stale_send;
select ok(exists (select 1 from linear_stale_send claim cross join lateral public.resolve_linear_connector_delivery(
  claim.delivery_id, claim.lease_id, claim.credential_ref, claim.credential_material_revision) target
  where not target.may_send and claim.kind = 'sending'),
  'a stale never-written progress reply cannot overwrite the newer final outcome');
select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'rejected') from linear_stale_send;

select pg_temp.focus_linear_notice(101, 'linear:approved');
create temp table linear_archived_outcome as select * from public.claim_connector_outbound_delivery('linear');
select public.confirm_connector_outbound_authority(delivery_id, lease_id) from linear_archived_outcome;
select ok(exists (select 1 from linear_archived_outcome claim cross join lateral public.resolve_linear_connector_delivery(
  claim.delivery_id, claim.lease_id, claim.credential_ref, claim.credential_material_revision) target
  where claim.operation = 'reply' and target.may_send and target.issue_id = pg_temp.op651_id(101)),
  'archived final approval remains eligible to publish the linked outcome comment');
select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'sent', 'approved-outcome-comment')
from linear_archived_outcome;

select pg_temp.focus_linear_notice(102, 'linear:approved-status');
create temp table linear_status_claim as select * from public.claim_connector_outbound_delivery('linear');
select public.confirm_connector_outbound_authority(delivery_id, lease_id) from linear_status_claim;
select ok(exists (select 1 from linear_status_claim claim cross join lateral public.resolve_linear_connector_delivery(
  claim.delivery_id, claim.lease_id, claim.credential_ref, claim.credential_material_revision) target
  where claim.operation = 'linear_status' and target.may_send
    and target.from_state_id = pg_temp.op651_id(54) and target.to_state_id = pg_temp.op651_id(55)),
  'the archived approved session can use only the explicitly configured status mapping');
select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'uncertain') from linear_status_claim;
select is(pg_temp.configure_linear_write(1,false), 2::bigint, 'an owner revokes comments and automatic status transitions');

select pg_temp.focus_linear_notice(102, 'linear:approved-status');
create temp table linear_status_observation as select * from public.claim_connector_outbound_delivery('linear');
select public.confirm_connector_outbound_authority(delivery_id, lease_id) from linear_status_observation;
select ok(exists (select 1 from linear_status_observation claim cross join lateral public.resolve_linear_connector_delivery(
  claim.delivery_id, claim.lease_id, claim.credential_ref, claim.credential_material_revision) target
  where claim.kind = 'observing' and not target.may_send and target.to_state_id = pg_temp.op651_id(55)),
  'revocation prevents status sends without erasing historical unknown observation authority');
select ok((select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'found', pg_temp.op651_id(55)::text)
  from linear_status_observation), 'a known status outcome can be recorded without a second update');

select pg_temp.focus_linear_notice(102, 'linear:approved:' || pg_temp.op651_id(301)::text);
create temp table linear_revoked_outcome as select * from public.claim_connector_outbound_delivery('linear');
select public.confirm_connector_outbound_authority(delivery_id, lease_id) from linear_revoked_outcome;
select ok(exists (select 1 from linear_revoked_outcome claim cross join lateral public.resolve_linear_connector_delivery(
  claim.delivery_id, claim.lease_id, claim.credential_ref, claim.credential_material_revision) target
  where not target.may_send and claim.kind = 'sending'), 'revocation also fences an unwritten final comment');
select is((select count(*) from public.sessions where workspace_id = pg_temp.op651_id(11) and phase_status = 'approved' and archived_at is not null),
  3::bigint, 'reply and status delivery leave every approved Wallie session intact');

-- Moving the issue to Rework runs an approved session again, so one session can complete twice.
\ir fixtures/factory_workflow_checkpoint_evidence.psql
select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'rejected') from linear_revoked_outcome;
select is(pg_temp.configure_linear_write(2,true,53,54,55), 3::bigint, 'the owner opts into Linear writes again');
select is(pg_temp.admit_linear_outcomes(3, jsonb_build_array(pg_temp.linear_outcome_issue(104, 'original-span-104'))), 1,
  'another issue starts a session');
create function pg_temp.publish_and_approve_linear(p_version integer) returns text language plpgsql as $$
declare queued uuid; result text;
begin
  select id into strict queued from public.agent_jobs
  where session_id = pg_temp.linear_outcome_session(104) and status = 'queued';
  perform pg_temp.adopt_source_checkpoint(pg_temp.linear_outcome_session(104), queued, p_version - 1);
  perform pg_temp.approve_branch(pg_temp.linear_outcome_session(104));
  select phase_status::text into strict result from public.sessions where id = pg_temp.linear_outcome_session(104);
  return result;
end;
$$;
create function pg_temp.linear_notices(p_slot integer, p_kind text)
returns setof internal.connector_outbound_deliveries language sql as $$
  select * from internal.connector_outbound_deliveries
  where session_id = pg_temp.linear_outcome_session(p_slot) and content->>'kind' = p_kind
$$;
select is(pg_temp.publish_and_approve_linear(1), 'approved', 'the first artifact completes the session');
create temp table first_linear_outcome as select id, logical_key from pg_temp.linear_notices(104, 'outcome');
select is((select count(*) from first_linear_outcome), 1::bigint, 'the first completion queues one outcome');
insert into public.workspace_linear_routing(workspace_id) values (pg_temp.op651_id(11)) on conflict do nothing;
select public.save_factory_linear_stage_routing(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1), stage.slug)
from linear_outcome_scope scope join public.sessions session on session.id = pg_temp.linear_outcome_session(104)
join public.pipeline_stages stage on stage.id = session.current_stage_id;
select is((select moved.outcome from public.sessions session
  join public.workspace_linear_routing routing on routing.workspace_id = session.workspace_id
  cross join lateral public.apply_observed_linear_session_transition(session.workspace_id, jsonb_build_object(
    'sessionId', session.id, 'linkedIssueId', session.linear_issue_id, 'issueId', pg_temp.op651_id(104),
    'spanId', 'rework-span', 'startedAt', clock_timestamp(), 'issueUpdatedAt', clock_timestamp() + interval '1 second',
    'stateId', pg_temp.op651_id(58), 'teamId', pg_temp.op651_id(53), 'projectId', pg_temp.op651_id(57)),
    session.updated_at, routing.updated_at, 'Rework', false, 'codex', 'gpt-5.5', 'code') moved
  where session.id = pg_temp.linear_outcome_session(104)), 'routed', 'Linear Rework runs the approved session again');
select is(pg_temp.publish_and_approve_linear(2), 'approved', 'the reworked artifact completes the session again');
select is((select count(*) from pg_temp.linear_notices(104, 'review_ready')), 2::bigint,
  'each artifact announces its own review');
select is((select count(*) from pg_temp.linear_notices(104, 'outcome')), 2::bigint,
  'each completion queues its own outcome');
select is((select count(*) from pg_temp.linear_notices(104, 'linear_status')), 1::bigint,
  'a repeated completion does not queue another move of the original Linear state');
select pg_temp.focus_linear_notice(104, (select second.logical_key from pg_temp.linear_notices(104, 'outcome') second
  where second.id not in (select id from first_linear_outcome)));
create temp table second_linear_outcome as select * from public.claim_connector_outbound_delivery('linear');
select public.confirm_connector_outbound_authority(delivery_id, lease_id) from second_linear_outcome;
select ok(exists (select 1 from second_linear_outcome claim cross join lateral public.resolve_linear_connector_delivery(
  claim.delivery_id, claim.lease_id, claim.credential_ref, claim.credential_material_revision) target
  where claim.operation = 'reply' and target.may_send and target.issue_id = pg_temp.op651_id(104)),
  'the second outcome is sent to the same issue');

-- Switching the mapped team off suspends its write rules. Switching it on resumes them.
create function pg_temp.switch_linear_team(p_enabled boolean) returns void language sql as $$
  update linear_outcome_scope scope set mapping_revision = (select mapped.revision
    from public.publish_connector_resource_mapping(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1),
      scope.installation_id, scope.generation, 'team', pg_temp.op651_id(53)::text, scope.mapping_revision, p_enabled) mapped)
$$;
create temp table saved_linear_writes as select pg_temp.read_linear_write_config() - 'mappingRevision' as config;
select ok(config @> '{"revision":3,"commentsEnabled":true}'::jsonb and config->'statusMapping' <> 'null'::jsonb,
  'comments and the status change are saved before the switch') from saved_linear_writes;
select pg_temp.switch_linear_team(false);
select is(pg_temp.read_linear_write_config(),
  '{"revision":3,"mappingRevision":2,"commentsEnabled":false,"statusMapping":null}'::jsonb,
  'the settings report the write rules as off while the team is off');
select internal.queue_linear_connector_notice(session, 'linear:while-off', 'outcome', 'Nothing is queued while off.')
from public.sessions session where session.id = pg_temp.linear_outcome_session(104);
select is((select count(*) from pg_temp.linear_notices(104, 'outcome') where logical_key = 'linear:while-off'), 0::bigint,
  'a team that is off queues no Linear notice');
select pg_temp.switch_linear_team(true);
select is(pg_temp.read_linear_write_config(), config || jsonb_build_object('mappingRevision', 3),
  'switching the team on keeps the saved write rules') from saved_linear_writes;
select is(pg_temp.admit_linear_outcomes(4, jsonb_build_array(pg_temp.linear_outcome_issue(105, 'original-span-105'))), 1,
  'discovery resumes after the team is switched on');
select is((select count(*) from pg_temp.linear_notices(105, 'progress')), 1::bigint,
  'comments resume with discovery, without saving the write rules again');
update public.sessions set phase_status = 'approved', archived_at = clock_timestamp()
where id = pg_temp.linear_outcome_session(105);
select is((select count(*) from pg_temp.linear_notices(105, 'linear_status')), 1::bigint,
  'the status change after final approval resumes too');
select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'rejected') from second_linear_outcome;
select pg_temp.focus_linear_notice(105, 'linear:approved-status');
create temp table resumed_linear_status as select * from public.claim_connector_outbound_delivery('linear');
select public.confirm_connector_outbound_authority(delivery_id, lease_id) from resumed_linear_status;
select ok(exists (select 1 from resumed_linear_status claim cross join lateral public.resolve_linear_connector_delivery(
  claim.delivery_id, claim.lease_id, claim.credential_ref, claim.credential_material_revision) target
  where claim.operation = 'linear_status' and target.may_send and target.issue_id = pg_temp.op651_id(105)),
  'the resumed status change is authorized under the new mapping revision');

select * from finish();
rollback;
