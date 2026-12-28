-- What started a session: automations and Sentry incidents are named in the
-- throughput source, and each origin's loop guard sees the other origin's
-- sessions (docs/architecture/factory-monitoring-incidents.md).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
\set op651_fixture_namespace 66950000
\ir fixtures/factory_guarded_delivery.psql

select pg_temp.delivery_sync(session_id) from delivery_checkpoint;
select pg_temp.delivery_ready(session_id) from delivery_checkpoint;
select pg_temp.approve_branch(session_id) from delivery_checkpoint;
select pg_temp.delivery_observe_merge(repeat('c', 40));
select pg_temp.delivery_prepare(250, 'timeout');
select pg_temp.delivery_claim(250);
select pg_temp.delivery_report(260, 250, 1, 'timeout', 'succeeded', repeat('c', 40));

select public.approve_factory_monitoring_binding(scope.workspace_id, scope.factory_id, pg_temp.op651_id(1),
  pg_temp.op651_id(270), source.source_id, pg_temp.op651_id(271), '98765', repeat('x', 64), 60)
from op651_scope scope cross join delivery_sources source where source.name = 'timeout';
select public.record_factory_monitoring_signal(pg_temp.op651_id(270), pg_temp.op651_id(271), '98765',
  lpad('1', 32, '0'), '751', pg_temp.op651_id(250), 'timeout', repeat('c', 40), clock_timestamp(), repeat('a', 64));
create temp table incident_session as
select (public.admit_next_factory_monitoring_incident()->>'sessionId')::uuid as id;
select isnt(id, null, 'fixture: a deployment error starts an incident session') from incident_session;

create temp table loop_rule as
select scope.workspace_id, scope.factory_id, (draft.value->>'automationId')::uuid as automation_id,
  (draft.value->>'draftRevisionId')::uuid as revision_id
from op651_scope scope
join internal.factory_monitoring_bindings binding on binding.id = pg_temp.op651_id(270)
-- The binding holds the assignment of the current factory definition.
cross join lateral (select pg_temp.create_dry_run_automation(101,
  pg_temp.dry_run_definition('schedule') || binding.assignment) as value) draft;
select public.publish_factory_automation(workspace_id, factory_id, pg_temp.op651_id(1), automation_id, revision_id) from loop_rule;
select public.configure_factory_automation_admission(workspace_id, factory_id, pg_temp.op651_id(1), automation_id, 0, false, 10)
from loop_rule;
create function pg_temp.admit_occurrence(p_key text, p_cause uuid default null) returns jsonb language plpgsql as $$
begin
  perform public.record_factory_automation_occurrence(workspace_id, factory_id, automation_id, revision_id, 'schedule', p_key,
    '{"kind":"schedule","scheduledFor":"2026-11-23T09:00:00-08:00"}'::jsonb, p_cause) from loop_rule;
  return public.admit_next_factory_automation_occurrence();
end;
$$;
create temp table automation_session as select (pg_temp.admit_occurrence('uncaused')->>'sessionId')::uuid as id;
select isnt(id, null, 'fixture: a scheduled event starts an automation session') from automation_session;

select is((select attribution.source from internal.factory_request_attribution attribution cross join incident_session
  where attribution.session_id = incident_session.id), 'incident', 'an incident names itself as the source of its session');
select is((select attribution.source from internal.factory_request_attribution attribution cross join automation_session
  where attribution.session_id = automation_session.id), 'automation', 'an automation names itself as the source of its session');
select ok(not exists (
  select 1 from internal.factory_request_attribution attribution
  where attribution.session_id in (select id from incident_session union select id from automation_session)
    and attribution.command_admission_id is not null
), 'neither claims to be an API or MCP command');

create temp table recursive_admission as select pg_temp.admit_occurrence('caused-by-incident', id) as value from incident_session;
select is(value->>'reason', 'recursive_event', 'an event caused by an incident session cannot start an automation')
from recursive_admission;
select is(value->>'sessionId', null, 'and creates no session') from recursive_admission;

select ok(internal.factory_monitoring_cause_allowed(rule.workspace_id, rule.factory_id, automation_session.id),
  'an error in work an automation started can still open the first incident')
from loop_rule rule cross join automation_session;
-- Before the guard above, an incident session's event could start one.
alter table internal.factory_automation_occurrences disable trigger preserve_factory_automation_occurrence;
update internal.factory_automation_occurrences occurrence set causal_session_id = incident_session.id
from incident_session cross join automation_session where occurrence.session_id = automation_session.id;
alter table internal.factory_automation_occurrences enable trigger preserve_factory_automation_occurrence;
select ok(not internal.factory_monitoring_cause_allowed(rule.workspace_id, rule.factory_id, automation_session.id),
  'work an automation started because of an incident cannot open another incident')
from loop_rule rule cross join automation_session;
select ok(not internal.factory_monitoring_cause_allowed(rule.workspace_id, rule.factory_id, incident_session.id),
  'an incident session still cannot open another incident')
from loop_rule rule cross join incident_session;
select ok(internal.factory_monitoring_cause_allowed(rule.workspace_id, rule.factory_id, checkpoint.session_id),
  'a session a person started can open an incident')
from loop_rule rule cross join delivery_checkpoint checkpoint;

select * from finish();
rollback;
