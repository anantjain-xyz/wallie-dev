-- Slack sends that stop before any provider write resume once the installation
-- or mapping recovers: a mapping change never fences the credential generation,
-- and a review card reserves a new action target under the current authority.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

\set op651_fixture_namespace 68210000
\ir fixtures/factory_automation_dry_run.psql
\ir fixtures/factory_workflow_checkpoint_evidence.psql

create function pg_temp.connect_slack(p_expected_generation bigint, p_token text)
returns table(installation_id uuid, generation bigint) language sql as $$
  select installed.* from op651_scope scope
  cross join lateral public.configure_slack_connector_installation(scope.workspace_id, scope.factory_id,
    pg_temp.op651_id(1), 'T68210001', 'Slack recovery fixture', 'A68210001', 'U68210001', p_expected_generation, p_token,
    array['app_mentions:read','chat:write','channels:read','channels:history','groups:read','groups:history']) installed
$$;
create temp table slack_scope as
select scope.*, installed.installation_id, installed.generation, mapped.resource_id, mapped.revision
from op651_scope scope
cross join lateral pg_temp.connect_slack(0, 'v2.AAAAAAAAAAAAAAAA.QQ.AAAAAAAAAAAAAAAAAAAAAA') installed
cross join lateral public.publish_connector_resource_mapping(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1),
  installed.installation_id, installed.generation, 'channel', 'C68210001', 0, true) mapped;
select public.link_connector_actor(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1), scope.installation_id,
  scope.generation, 'slack', 'T68210001', 'U68210002', 'human') from slack_scope scope;

create function pg_temp.set_mapping(p_expected_revision bigint, p_enabled boolean) returns bigint language sql as $$
  select published.revision from slack_scope scope
  cross join lateral public.publish_connector_resource_mapping(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1),
    scope.installation_id, (select installation.generation from internal.connector_installations installation
      where installation.id = scope.installation_id), 'channel', 'C68210001', p_expected_revision, p_enabled) published
$$;
create function pg_temp.make_due(p_delivery_id uuid) returns void language sql as $$
  update internal.connector_outbound_deliveries set next_action_at = clock_timestamp() where id = p_delivery_id
$$;
create function pg_temp.read_delivery(p_delivery_id uuid) returns jsonb language sql as $$
  select to_jsonb(delivery) from internal.connector_outbound_deliveries delivery where delivery.id = p_delivery_id
$$;

select is(public.enqueue_slack_connector_event('T68210001', 'A68210001', 'C68210001', 'Ev68210001', 'mention',
  '1732400000.000050', '1732400000.000050', '1732400000.000050', 'U68210002', '<@U68210001> Run the fixture.'),
  'queued', 'the Slack request is queued');
select is((select public.settle_slack_connector_event(queue_id, lease_id, 'verified', team_id, app_id, channel_id, bot_user_id)
  from public.claim_slack_connector_event(pg_temp.op651_id(11))), 'admitted', 'the request starts one session');

-- The mapping is disabled between the send permit and the adapter's credential read.
create temp table notice_claim as select * from public.claim_connector_outbound_delivery('slack');
select ok((select public.confirm_connector_outbound_authority(delivery_id, lease_id) from notice_claim),
  'the accepted notice is authorized');
select is(pg_temp.set_mapping(1, false), 2::bigint, 'an admin disables the mapping during the lease');
select is((select count(*) from notice_claim claim
  cross join lateral public.resolve_slack_connector_delivery(claim.delivery_id, claim.lease_id)), 0::bigint,
  'the adapter cannot read a credential through a disabled mapping');
select ok((select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'credential_unavailable') from notice_claim),
  'the notice waits for its authority');
select ok((select pg_temp.read_delivery(delivery_id) @> '{"status":"blocked","blocked_generation":null}' from notice_claim),
  'a mapping change is not recorded as a rejected credential generation');
select pg_temp.make_due(delivery_id) from notice_claim;
select is((select count(*) from public.claim_connector_outbound_delivery('slack')), 0::bigint,
  'the notice stays blocked while the mapping is disabled');
select is(pg_temp.set_mapping(2, true), 3::bigint, 'the admin enables the mapping again');
select pg_temp.make_due(delivery_id) from notice_claim;
create temp table resumed_notice as select * from public.claim_connector_outbound_delivery('slack');
select is((select delivery_id from resumed_notice), (select delivery_id from notice_claim),
  'the notice resumes under the same installation generation');
select public.confirm_connector_outbound_authority(delivery_id, lease_id) from resumed_notice;
select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'sent', '1732400000.000051') from resumed_notice;

-- The first review becomes ready and its card reserves an action target.
select public.set_git_continuity_release(true, revision, 'Slack recovery fixture')
from public.get_git_continuity_release_state() where not enabled;
select pg_temp.adopt_source_checkpoint(session.id, job.id)
from public.sessions session join public.agent_jobs job on job.session_id = session.id and job.status = 'queued'
where session.workspace_id = pg_temp.op651_id(11)
  and session.id = (select (pg_temp.read_delivery(delivery_id)->>'session_id')::uuid from notice_claim);
create temp table review_card as select delivery.id from internal.connector_outbound_deliveries delivery
where delivery.workspace_id = pg_temp.op651_id(11) and delivery.content->>'kind' = 'review_ready';
create temp table card_attempts(label text primary key, delivery_id uuid, lease_id uuid, target_id uuid,
  superseded boolean, generation bigint, mapping_revision bigint);
create function pg_temp.attempt_card(p_label text) returns void language plpgsql as $$
declare claim record;
begin
  perform pg_temp.make_due(id) from review_card;
  select * into claim from public.claim_connector_outbound_delivery('slack');
  perform public.confirm_connector_outbound_authority(claim.delivery_id, claim.lease_id);
  insert into card_attempts(label, delivery_id, lease_id, target_id, superseded)
  select p_label, claim.delivery_id, claim.lease_id, resolved.action_target_id, resolved.superseded
  from public.resolve_slack_connector_delivery(claim.delivery_id, claim.lease_id) resolved;
  update card_attempts attempt set (generation, mapping_revision) =
    (select target.installation_generation, target.mapping_revision
      from internal.slack_review_targets target where target.id = attempt.target_id)
  where attempt.label = p_label;
end;
$$;
select pg_temp.attempt_card('first');
select ok((select delivery_id = review_card.id and not superseded and (generation, mapping_revision) = (1, 3)
  from card_attempts cross join review_card where label = 'first'), 'the card reserves a target under the first installation');

-- Slack rejects the bot token before any write, then the owner reconnects.
select ok((select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'credential_unavailable')
  from card_attempts where label = 'first'), 'a revoked bot token parks the card');
select ok((select pg_temp.read_delivery(id) @> '{"status":"blocked","blocked_generation":1}' from review_card),
  'a provider rejection still fences the rejected installation generation');
select is((select generation from pg_temp.connect_slack(1, 'v2.BBBBBBBBBBBBBBBB.QQ.BBBBBBBBBBBBBBBBBBBBBB')), 2::bigint,
  'the owner reconnects Slack');
select pg_temp.attempt_card('reconnected');
select ok((select not superseded and (generation, mapping_revision) = (2, 3)
  from card_attempts where label = 'reconnected'),
  'the current review card reserves a new target under the reconnected installation');
select is((select resolved.action_target_id from card_attempts attempt
  cross join lateral public.resolve_slack_connector_delivery(attempt.delivery_id, attempt.lease_id) resolved
  where attempt.label = 'reconnected' and not resolved.superseded),
  (select target_id from card_attempts where label = 'reconnected'),
  'a later check in the same lease keeps the target rendered into the card');

-- A mapping edit between two attempts moves the target in the same way.
select ok((select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'not_sent')
  from card_attempts where label = 'reconnected'), 'the reconnected send stops before any write');
select is(pg_temp.set_mapping(3, false), 4::bigint, 'the mapping is disabled between attempts');
select is(pg_temp.set_mapping(4, true), 5::bigint, 'the mapping is enabled before the retry');
select pg_temp.attempt_card('remapped');
select ok((select not superseded and (generation, mapping_revision) = (2, 5)
  from card_attempts where label = 'remapped'), 'the retried card reserves a new target under the current mapping');

-- A card that may already be posted keeps the target its buttons were rendered with.
select ok((select public.settle_connector_outbound_delivery(delivery_id, lease_id, 'uncertain')
  from card_attempts where label = 'remapped'), 'the third send may have reached Slack');
select is((select generation from pg_temp.connect_slack(2, 'v2.CCCCCCCCCCCCCCCC.QQ.CCCCCCCCCCCCCCCCCCCCCC')), 3::bigint,
  'the owner reconnects Slack again');
select pg_temp.attempt_card('observed');
select ok((select observed.superseded and observed.target_id = remapped.target_id
  from card_attempts observed join card_attempts remapped on remapped.label = 'remapped' where observed.label = 'observed'),
  'an uncertain card is observed with its original target and never reserved again');

select * from finish();
rollback;
