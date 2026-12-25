-- Who may act on a session: every state of the actor's workspace and factory membership is tried
-- against the RPCs that replay a creation receipt or record an approval. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.sai_id(slot integer) returns uuid language sql immutable as $$
  select ('a4bd3fdc-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values (pg_temp.sai_id(1), 'access-owner@example.test'), (pg_temp.sai_id(2), 'access-actor@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.sai_id(3), 'session-access-invariants', 'Session access');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.sai_id(4), pg_temp.sai_id(3), pg_temp.sai_id(1), 'human', 'owner'),
  (pg_temp.sai_id(5), pg_temp.sai_id(3), pg_temp.sai_id(2), 'human', 'member');
create temp table scope(slot integer primary key, factory_id uuid);
insert into scope select 1, id from public.factories where workspace_id = pg_temp.sai_id(3) and is_default;
insert into scope select 2, id from public.create_factory(pg_temp.sai_id(3), pg_temp.sai_id(1), 'Additional', 'additional');
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.sai_id(10 + slot), pg_temp.sai_id(3), factory_id, 'Pipeline ' || slot, slot = 1 from scope;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md, anyone_can_approve)
select pg_temp.sai_id(20 + 2 * slot + step), pg_temp.sai_id(10 + slot), pg_temp.sai_id(3), step, 'stage-' || step, 'Stage ' || step, 'Prompt', true
from scope cross join generate_series(1, 2) step;

-- One session per factory and stage kind, created by the actor and waiting for review.
create temp table target(slot integer primary key, kind text, factory_slot integer, session_id uuid);
insert into target select row_number() over (), kind, scope.slot, pg_temp.sai_id((30 + row_number() over ())::integer)
from scope cross join unnest(array['specification', 'ordinary', 'final']) kind;
create temp table revision as
select slot, gen_random_uuid() as id, jsonb_build_object('schemaVersion', 1, 'kind', 'serial', 'sandboxProvider', 'e2b',
  'pipelineId', pg_temp.sai_id(10 + slot), 'repositoryId', null, 'executionPolicyRevisionId', null, 'deliveryPolicyRevisionId', null,
  'skillIds', '[]'::jsonb, 'toolIds', '[]'::jsonb, 'operatingRulesMd', '', 'operatingRuleStageIds', '[]'::jsonb,
  'agent', jsonb_build_object('provider', 'codex', 'model', 'gpt-5.5', 'effort', null, 'concurrencyLimit', 1, 'stallTimeoutMs', 900000,
    'maxRetries', 3, 'maxTurns', 5),
  'stages', (select jsonb_agg(jsonb_build_object('id', id, 'slug', slug, 'name', name, 'description', '', 'promptTemplateMd', 'Prompt',
    'anyoneCanApprove', true, 'previousStageIds', '[]'::jsonb, 'approverMemberIds', '[]'::jsonb) order by position)
    from public.pipeline_stages where pipeline_id = pg_temp.sai_id(10 + slot)))::text as definition
from scope;
insert into public.factory_definition_revisions(id, workspace_id, factory_id, schema_version, definition_json, canonical_digest, created_by)
select id, pg_temp.sai_id(3), factory_id, 1, definition, encode(sha256(convert_to(definition, 'UTF8')), 'hex'), pg_temp.sai_id(1)
from revision join scope using (slot);
insert into public.factory_members(workspace_id, factory_id, member_id, role) select pg_temp.sai_id(3), factory_id, pg_temp.sai_id(5), 'member' from scope
on conflict do nothing;
-- Only a pinned session can draft a specification.
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, creator_member_id, pipeline_id, current_stage_id,
  specification_stage_id, execute_pinned_definition, factory_definition_provenance, factory_definition_revision_id)
select session_id, pg_temp.sai_id(3), factory_id, target.slot, 'Session ' || target.slot, 'Prompt', pg_temp.sai_id(5), pg_temp.sai_id(10 + factory_slot), stage.id,
  case kind when 'specification' then stage.id end, kind = 'specification', case kind when 'specification' then 'pinned' else 'legacy' end,
  case kind when 'specification' then revision.id end
from target join scope on scope.slot = factory_slot join revision on revision.slot = factory_slot
cross join lateral (select pg_temp.sai_id(21 + 2 * factory_slot) as id) stage;
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
select session_id, pg_temp.sai_id(3), pg_temp.sai_id(20 + 2 * factory_slot + step) from target cross join generate_series(1, 2) step
where step = 1 or kind <> 'final' on conflict do nothing;
insert into public.session_artifacts(session_id, workspace_id, stage_id, stage_slug, version, artifact_json)
select session_id, pg_temp.sai_id(3), pg_temp.sai_id(21 + 2 * factory_slot), 'stage-1', 1, to_jsonb('Generated artifact'::text) from target;
update public.sessions session set phase_status = 'awaiting_review', current_artifact_id = artifact.id, current_artifact_version = 1
from public.session_artifacts artifact where artifact.session_id = session.id and session.workspace_id = pg_temp.sai_id(3);
insert into internal.session_creation_requests(workspace_id, creator_member_id, request_id, request_hash, session_id, job_id, run_id)
select pg_temp.sai_id(3), pg_temp.sai_id(5), pg_temp.sai_id(90 + slot), repeat('a', 64), session_id, gen_random_uuid(), gen_random_uuid() from target;

create temp table actor_state as
select role, is_active, membership, is_active and (role in ('owner', 'admin') or membership in ('member', 'manager', 'granted again')) as has_access
from unnest(array['owner', 'admin', 'member']) role cross join unnest(array[true, false]) is_active
cross join unnest(array['never', 'member', 'manager', 'revoked', 'granted again']) membership;
create function pg_temp.set_actor(state actor_state, factory uuid) returns void language plpgsql as $$
begin
  delete from public.factory_members where member_id = pg_temp.sai_id(5);
  if state.membership in ('revoked', 'granted again') then
    insert into public.factory_members(workspace_id, factory_id, member_id, role, revoked_at)
    values (pg_temp.sai_id(3), factory, pg_temp.sai_id(5), 'manager', now());
  end if;
  if state.membership in ('member', 'manager', 'granted again') then
    insert into public.factory_members(workspace_id, factory_id, member_id, role)
    values (pg_temp.sai_id(3), factory, pg_temp.sai_id(5), case state.membership when 'manager' then 'manager' else 'member' end);
  end if;
  update public.workspace_members set role = state.role::public.member_role, is_active = state.is_active where id = pg_temp.sai_id(5);
end;
$$;

create temp table attempt(action text, slot integer, role text, is_active boolean, membership text, has_access boolean, done boolean, refusal text);
do $$
declare state actor_state; item record; action text; done boolean; refusal text;
begin
  for state in select * from actor_state loop
    for item in select target.*, scope.factory_id, session.current_stage_id, session.current_artifact_id, session.artifact_review_revision
      from target join scope on scope.slot = factory_slot join public.sessions session on session.id = session_id loop
      foreach action in array array['find', 'create', 'approve'] loop
        done := false; refusal := null;
        begin
          perform pg_temp.set_actor(state, item.factory_id);
          if action = 'find' then
            perform 1 from public.find_session_creation_command(pg_temp.sai_id(3), pg_temp.sai_id(5), pg_temp.sai_id(90 + item.slot), repeat('a', 64),
              item.factory_id, draft_specification => item.kind = 'specification') replay where replay.session_id = item.session_id;
          elsif action = 'create' then
            perform 1 from public.create_session_command_once(pg_temp.sai_id(3), pg_temp.sai_id(5), pg_temp.sai_id(90 + item.slot), repeat('a', 64), '',
              'Retry', 'Retry', 'codex', 'gpt-5.5', '{}', target_factory_id => item.factory_id, draft_specification => item.kind = 'specification') replay
            where replay.session_id = item.session_id;
          else
            perform 1 from public.approve_session_stage(item.session_id, pg_temp.sai_id(3), item.current_stage_id, item.current_artifact_id, 1,
              pg_temp.sai_id(5), 'codex', 'gpt-5.5', 'project', item.artifact_review_revision);
            perform 1 from public.session_stage_approval_receipts receipt
            where receipt.session_id = item.session_id and receipt.approved_by_member_id = pg_temp.sai_id(5);
          end if;
          done := found;
          raise exception 'undo' using errcode = 'ZZ001';
        exception when sqlstate 'ZZ001' then null; when others then refusal := sqlerrm;
        end;
        insert into attempt values (action, item.slot, state.role, state.is_active, state.membership, state.has_access, done, refusal);
      end loop;
    end loop;
  end loop;
end;
$$;
create temp view violation as
select action, format('%s, %s stage, factory %s: %s %s with membership %s %s %s', action, kind, factory_slot,
  case when is_active then 'active' else 'inactive' end, role, membership, case when done then 'was allowed' else 'was refused:' end, refusal) as example
from attempt join target using (slot)
where done is distinct from has_access or refusal not in ('The service execution invoker no longer has factory access.');

-- Fix: a4bd3fdc (#673)
select is((select format('%s violations, such as: %s', count(*), min(example)) from violation where action = 'find' having count(*) > 0), null,
  'looking up a creation receipt returns the session only to an actor who has access to its factory now');
select is((select format('%s violations, such as: %s', count(*), min(example)) from violation where action = 'create' having count(*) > 0), null,
  'repeating a creation request returns the session only to an actor who has access to its factory now');
-- Fix: 20e13186 (#681)
select is((select format('%s violations, such as: %s', count(*), min(example)) from violation where action = 'approve' having count(*) > 0), null,
  'an approval is recorded only for an active human who has access to the session factory, whatever the stage kind');
select * from finish();
rollback;
