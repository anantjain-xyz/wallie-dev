-- The session list and the board name stages as each session's published definition does,
-- which is what the session page shows. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

insert into auth.users(id, email) values (pg_temp.fx(90), 'pinned-stage-names-member@example.test');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.fx(91), pg_temp.fx(2), pg_temp.fx(90), 'human', 'member');

create temp table home as select id from public.factories where workspace_id = pg_temp.fx(2) and is_default;
insert into public.factories(id, workspace_id, name, slug, is_default) values
  (pg_temp.fx(50), pg_temp.fx(2), 'Published', 'published', false),
  (pg_temp.fx(51), pg_temp.fx(2), 'Unpublished', 'unpublished', false),
  (pg_temp.fx(52), pg_temp.fx(2), 'Without stages', 'without-stages', false);
insert into public.pipelines(id, workspace_id, factory_id, name, created_at) values
  (pg_temp.fx(60), pg_temp.fx(2), pg_temp.fx(50), 'Published pipeline', '2026-01-01'),
  (pg_temp.fx(61), pg_temp.fx(2), pg_temp.fx(51), 'Archived pipeline', '2026-01-01'),
  (pg_temp.fx(62), pg_temp.fx(2), pg_temp.fx(51), 'Current pipeline', '2026-01-02'),
  (pg_temp.fx(63), pg_temp.fx(2), pg_temp.fx(51), 'Later pipeline', '2026-01-03'),
  (pg_temp.fx(64), pg_temp.fx(2), pg_temp.fx(52), 'Pipeline without stages', '2026-01-01');
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, archived_at) values
  (pg_temp.fx(70), pg_temp.fx(61), pg_temp.fx(2), 1, 'gone', 'Gone', '2026-01-01'),
  (pg_temp.fx(71), pg_temp.fx(62), pg_temp.fx(2), 1, 'plan', 'Draft plan', null),
  (pg_temp.fx(72), pg_temp.fx(62), pg_temp.fx(2), 2, 'old', 'Old', '2026-01-01'),
  (pg_temp.fx(73), pg_temp.fx(63), pg_temp.fx(2), 1, 'later', 'Later', null);

-- Publishes stages given in order as [id slot, slug, name]. Like the real command, it first
-- reserves the ids that have no pipeline_stages row yet.
create function pg_temp.publish(factory uuid, pipeline uuid, stages jsonb) returns uuid language plpgsql as $$
declare body text; revision uuid; reserved jsonb;
begin
  select coalesce(jsonb_agg(pg_temp.fx((stage ->> 0)::integer)), '[]') into reserved from jsonb_array_elements(stages) stage
  where not exists (select 1 from public.pipeline_stages known where known.id = pg_temp.fx((stage ->> 0)::integer));
  body := jsonb_build_object('schemaVersion', 1, 'kind', 'serial', 'pipelineId', pipeline,
    'stages', (select jsonb_agg(jsonb_build_object('id', pg_temp.fx((stage ->> 0)::integer), 'slug', stage ->> 1,
      'name', stage ->> 2, 'description', 'About ' || (stage ->> 2), 'promptTemplateMd', 'Prompt', 'anyoneCanApprove', true,
      'approverMemberIds', '[]'::jsonb, 'previousStageIds', '[]'::jsonb) order by position)
      from jsonb_array_elements(stages) with ordinality item(stage, position)))::text;
  perform internal.materialize_factory_settings_draft(jsonb_populate_record(null::public.factory_definition_drafts,
    jsonb_build_object('workspace_id', pg_temp.fx(2), 'factory_id', factory, 'definition_json', body,
      'settings_metadata', jsonb_build_object('newStageIds', reserved))), pg_temp.fx(1));
  -- These definitions name only stages, so the repository checks do not apply.
  set local session_replication_role = replica;
  insert into public.factory_definition_revisions(workspace_id, factory_id, schema_version, definition_json, canonical_digest, created_by)
  values (pg_temp.fx(2), factory, 1, body, encode(sha256(convert_to(body, 'UTF8')), 'hex'), pg_temp.fx(1)) returning id into revision;
  insert into public.factory_definition_activations(workspace_id, factory_id, revision_id, activation_number, created_by)
  select pg_temp.fx(2), factory, revision, coalesce(max(activation_number), 0) + 1, pg_temp.fx(1)
  from public.factory_definition_activations where factory_id = factory;
  set local session_replication_role = origin;
  return revision;
end;
$$;
create function pg_temp.add_session(number integer, factory uuid, pipeline uuid, stage_slot integer, revision uuid,
  archived boolean default false) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  insert into public.sessions(id, workspace_id, factory_id, number, title, pipeline_id, current_stage_id, archived_at,
    factory_definition_provenance, factory_definition_revision_id, execute_pinned_definition)
  values (pg_temp.fx(100 + number), pg_temp.fx(2), factory, number, 'Session ' || number, pipeline, pg_temp.fx(stage_slot),
    case when archived then now() end, case when revision is null then 'legacy' else 'pinned' end, revision, revision is not null);
  insert into public.session_selected_stages(session_id, stage_id, workspace_id)
  values (pg_temp.fx(100 + number), pg_temp.fx(stage_slot), pg_temp.fx(2));
  set local session_replication_role = origin;
end;
$$;

-- The default factory renames Stage 1, then adds a stage in the middle and removes Stage 3.
create temp table revision(slot integer, id uuid);
insert into revision values (1, pg_temp.publish((select id from home), pg_temp.fx(4),
  '[[11, "stage-1", "Discovery"], [12, "stage-2", "Stage 2"], [13, "verify", "Verify"]]'));
insert into revision values (2, pg_temp.publish((select id from home), pg_temp.fx(4),
  '[[11, "stage-1", "Research"], [21, "security-check", "Security check"], [12, "stage-2", "Stage 2"]]'));
insert into revision values (3, pg_temp.publish(pg_temp.fx(50), pg_temp.fx(60),
  '[[31, "outline", "Outline"], [32, "ship", "Ship"]]'));
select pg_temp.add_session(1, (select id from home), pg_temp.fx(4), 11, (select id from revision where slot = 1));
select pg_temp.add_session(2, (select id from home), pg_temp.fx(4), 11, (select id from revision where slot = 2));
select pg_temp.add_session(3, (select id from home), pg_temp.fx(4), 21, (select id from revision where slot = 2));
select pg_temp.add_session(4, (select id from home), pg_temp.fx(4), 13, (select id from revision where slot = 1));
select pg_temp.add_session(5, (select id from home), pg_temp.fx(4), 11, null, true);

create function pg_temp.sign_in(user_slot integer) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.fx(user_slot), 'role', 'authenticated')::text, true)
$$;
select pg_temp.sign_in(1);
create function pg_temp.list_page(stage text default null, query text default null) returns jsonb
language sql set role = authenticated as $$
  select public.get_session_list_page('pipeline-invariants', stage_filter_slug => stage, search_query => query, sort_key => 'number')
$$;
create function pg_temp.lanes(factory uuid) returns table(name text, lane_position integer, archived boolean, sessions integer, slug text, description text)
language sql set role = authenticated as $$
  select lane ->> 'name', (lane ->> 'position')::integer, (lane ->> 'archived')::boolean, (lane ->> 'totalCount')::integer,
    lane ->> 'slug', lane ->> 'description'
  from jsonb_array_elements(public.get_filtered_pipeline_dashboard_page(pg_temp.fx(2), target_factory_id => factory) -> 'lanes')
    with ordinality item(lane, place) order by place
$$;

-- The list ------------------------------------------------------------------------------
select results_eq($$
  select (session ->> 'number')::integer, session ->> 'currentStageName', session ->> 'currentStageSlug',
    (session ->> 'currentStagePosition')::integer
  from jsonb_array_elements(pg_temp.list_page() -> 'sessions') session order by 1$$,
$$values (1, 'Discovery', 'stage-1', 1), (2, 'Research', 'stage-1', 1), (3, 'Security check', 'security-check', 2),
  (4, 'Verify', 'verify', 3), (5, 'Stage 1', 'stage-1', 1)$$,
  'the list names each stage as the definition its session runs, and as the live pipeline without one');
select is_empty($$
  select session ->> 'number' from jsonb_array_elements(pg_temp.list_page() -> 'sessions') session
  where not exists (
    select 1 from jsonb_array_elements(public.get_session_detail_page('pipeline-invariants',
      (session ->> 'number')::integer) #> '{session,pipeline,stages}') stage
    where (stage ->> 'id', stage ->> 'name', stage ->> 'slug', stage ->> 'position')
      = (session ->> 'currentStageId', session ->> 'currentStageName', session ->> 'currentStageSlug', session ->> 'currentStagePosition'))$$,
  'every list row names its stage as the session page does');
select results_eq($$
  select facet ->> 'slug', facet ->> 'name', (facet ->> 'count')::integer
  from jsonb_array_elements(pg_temp.list_page() -> 'stageFacets') facet order by 1$$,
$$values ('security-check', 'Security check', 1), ('stage-1', 'Research', 3), ('verify', 'Verify', 1)$$,
  'the stage filter offers published stages by name, using the newest name of a renamed one');
select results_eq($$
  select (session ->> 'number')::integer from jsonb_array_elements(pg_temp.list_page('security-check') -> 'sessions') session$$,
  array[3], 'the stage filter finds the sessions of a stage added by a publish');
select is(pg_temp.list_page('verify', 'nothing matches') -> 'stageFacets',
  '[{"count": 0, "name": "Verify", "position": 3, "slug": "verify"}]'::jsonb,
  'a selected published stage keeps its name when nothing matches');
select is(pg_temp.list_page('stage-4', 'nothing matches') -> 'stageFacets',
  '[{"count": 0, "name": "Stage 4", "position": 4, "slug": "stage-4"}]'::jsonb,
  'a selected stage of the live pipeline alone keeps its name when nothing matches');

-- The board -----------------------------------------------------------------------------
select results_eq($$select name, lane_position, sessions, slug, description from pg_temp.lanes((select id from home))
    where not archived or sessions > 0$$,
$$values ('Research', 1, 2, 'stage-1', 'About Research'), ('Security check', 2, 1, 'security-check', 'About Security check'),
  ('Stage 2', 3, 0, 'stage-2', 'About Stage 2'), ('Verify', 3, 1, 'verify', 'About Verify')$$,
  'the board shows the published stages in order, and a removed one while a session is in it');
select set_eq($$select name from pg_temp.lanes((select id from home)) where archived$$, array['Verify', 'Stage 4'],
  'stages that the published definition does not have are archived lanes');
select results_eq($$select name, lane_position, archived, sessions from pg_temp.lanes(pg_temp.fx(50))$$,
  $$values ('Outline', 1, false, 0), ('Ship', 2, false, 0)$$,
  'a published factory that is not the default shows its lanes before its first session');
select results_eq($$select name, lane_position, archived, sessions from pg_temp.lanes(pg_temp.fx(51))$$,
  $$values ('Draft plan', 1, false, 0), ('Old', 2, true, 0)$$,
  'an unpublished factory shows the first of its pipelines that has stages, and only that one');
select is_empty($$select name from pg_temp.lanes(pg_temp.fx(52))$$, 'a factory without stages has no lanes');

select results_eq($$
  select lane ->> 'name', card ->> 'number'
  from jsonb_array_elements(public.get_filtered_pipeline_dashboard_page(pg_temp.fx(2), pg_temp.fx(4), pg_temp.fx(13),
    target_factory_id => (select id from home)) -> 'lanes') lane, jsonb_array_elements(lane -> 'cards') card$$,
  $$values ('Verify', '4')$$, 'the next page of one lane names it the same way');
select pg_temp.sign_in(90);
select isnt_empty($$select name from pg_temp.lanes((select id from home))$$, 'a member sees the lanes of their factory');
select is_empty($$select name from pg_temp.lanes(pg_temp.fx(50))$$,
  'a member without access to a factory sees no lanes of it, published or not');

select * from finish();
rollback;
