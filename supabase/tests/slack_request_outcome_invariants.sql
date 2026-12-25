-- A mention is acknowledged to Slack before Wallie works on it, so whatever goes wrong afterwards
-- must end up where a person can see it. Driven through the real RPCs; everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();
\set op651_fixture_namespace 68730000
\ir fixtures/factory_automation_dry_run.psql

create temp table slack_scope as
select scope.*, approved.id as grant_id, approved.version as grant_version, installed.installation_id, installed.generation,
  mapped.resource_id, mapped.revision
from op651_scope scope cross join op651_grant approved
cross join lateral public.configure_slack_connector_installation(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1),
  'T68730001', 'Slack outcome fixture', 'A68730001', 'U68730001', 0, 'v2.AAAAAAAAAAAAAAAA.QQ.AAAAAAAAAAAAAAAAAAAAAA',
  array['app_mentions:read', 'channels:read', 'channels:history']) installed
cross join lateral public.publish_connector_resource_mapping(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1),
  installed.installation_id, installed.generation, 'channel', 'C68730001', 0, true) mapped;
-- The person who mentions Wallie is an ordinary member; the workspace owner manages the factory.
create temp table slack_person as
select public.link_connector_actor(workspace_id, factory_id, pg_temp.op651_id(2), installation_id, generation, 'slack',
  'T68730001', 'U68730002', 'human') as link_id from slack_scope;

create temp table outcome(change text, moment text, shown jsonb, claimable bigint);
do $$
declare scope record; shape record; claim record; acknowledged text; history jsonb; left_over bigint;
begin
  select * into strict scope from slack_scope;
  for shape in select change, moment from unnest(array['none', 'no active definition', 'grant revoked', 'identity unlinked',
      'member left the factory', 'mapping disabled', 'repository archived', 'channel unavailable', 'another channel verified',
      'too late', 'last attempt failed', 'temporary failure']) change,
    unnest(array['before the claim', 'after the claim']) moment loop
    begin
      acknowledged := public.enqueue_slack_connector_event('T68730001', 'A68730001', 'C68730001', 'Ev68730001', 'mention',
        '1732400000.000001', '1732400000.000001', null, 'U68730002', '<@U68730001> Do the work');
      if acknowledged <> 'queued' then raise exception 'The mention was not queued: %', acknowledged; end if;
      if shape.moment = 'after the claim' then
        select * into strict claim from public.claim_slack_connector_event(scope.workspace_id);
      end if;
      case shape.change
        when 'no active definition' then
          set local session_replication_role = replica;
          delete from public.factory_definition_activations where factory_id = scope.factory_id;
          set local session_replication_role = origin;
        when 'grant revoked' then perform public.revoke_factory_execution_grant(scope.workspace_id, scope.factory_id,
          pg_temp.op651_id(1), scope.grant_id, scope.grant_version);
        when 'identity unlinked' then perform public.revoke_connector_actor_link(scope.workspace_id, pg_temp.op651_id(2), link_id) from slack_person;
        when 'member left the factory' then perform public.revoke_factory_membership(scope.workspace_id, scope.factory_id,
          pg_temp.op651_id(1), pg_temp.op651_id(22));
        when 'mapping disabled' then perform public.publish_connector_resource_mapping(scope.workspace_id, scope.factory_id,
          pg_temp.op651_id(1), scope.installation_id, scope.generation, 'channel', 'C68730001', scope.revision, false);
        when 'repository archived' then update public.github_repositories set is_archived = true where id = pg_temp.op651_id(34);
        when 'too late' then update internal.slack_connector_event_receipts set deadline_at = clock_timestamp() where event_id = 'Ev68730001';
        when 'last attempt failed' then update internal.slack_connector_event_receipts set attempt_count = 6 where event_id = 'Ev68730001';
        else null;
      end case;
      if shape.moment = 'before the claim' then
        select * into claim from public.claim_slack_connector_event(scope.workspace_id);
      end if;
      if claim.kind = 'event' then
        perform public.settle_slack_connector_event(claim.queue_id, claim.lease_id,
          case when shape.change = 'channel unavailable' then 'unavailable'
            when shape.change in ('last attempt failed', 'temporary failure') then 'retry' else 'verified' end,
          claim.team_id, claim.app_id, case when shape.change = 'another channel verified' then 'C68730009' else claim.channel_id end,
          claim.bot_user_id);
      end if;
      history := public.list_factory_connector_deliveries(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1), scope.resource_id, 'ingress')
        -> 'deliveries';
      -- Long after its lease and any retry delay, only work that is still pending may be claimed again.
      update internal.slack_connector_event_receipts set lease_expires_at = lease_expires_at - interval '20 minutes',
        next_attempt_at = next_attempt_at - interval '20 minutes' where event_id = 'Ev68730001';
      select count(*) into left_over from public.claim_slack_connector_event(scope.workspace_id);
      raise exception 'undo' using errcode = 'P0777';
    exception when sqlstate 'P0777' then null;
    end;
    insert into outcome values (shape.change, shape.moment, history, left_over);
  end loop;
exception when others then
  insert into outcome values ('fixture: ' || sqlerrm);
end;
$$;

-- Fix: 4fee73f2 (#58)
select is_empty($$select change, moment, shown #>> '{0,status}' as status, shown #>> '{0,reason}' as reason, claimable from outcome
    where (jsonb_array_length(shown) = 1 and case change
      when 'none' then shown #>> '{0,status}' = 'admitted' and shown #>> '{0,sessionId}' is not null and claimable = 0
      when 'temporary failure' then shown #>> '{0,status}' = 'pending' and shown #>> '{0,nextAttemptAt}' is not null and claimable = 1
      else shown #>> '{0,status}' in ('denied', 'failed') and shown #>> '{0,reason}' is not null
        and shown #>> '{0,sessionId}' is null and claimable = 0 end) is not true$$,
  'whatever stops an acknowledged Slack mention, one attempt leaves its outcome in the connector history that a factory manager reads');
select is((select count(*) from outcome), 24::bigint, 'every obstacle was tried before and after the claim');

select * from finish();
rollback;
