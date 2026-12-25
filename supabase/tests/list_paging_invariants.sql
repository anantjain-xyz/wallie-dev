-- Rules for the paged and bounded lists behind the Board, Runs, Improvements and workflow history,
-- compared with plain reads of generated rows. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.lpi_id(slot integer) returns uuid language sql immutable as $$
  select ('77aba72d-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
insert into auth.users(id, email) values (pg_temp.lpi_id(1), 'list-paging@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.lpi_id(2), 'list-paging-invariants', 'List paging');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.lpi_id(3), pg_temp.lpi_id(2), pg_temp.lpi_id(1), 'human', 'owner');
create temp table home as select id as factory_id from public.factories where workspace_id = pg_temp.lpi_id(2);
insert into public.pipelines(id, workspace_id, factory_id, name) select pg_temp.lpi_id(4), pg_temp.lpi_id(2), factory_id, 'Pipeline' from home;
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name)
select pg_temp.lpi_id(10 + stage), pg_temp.lpi_id(2), pg_temp.lpi_id(4), stage, 'stage-' || stage, 'Stage ' || stage from generate_series(1, 3) stage;

-- 90 sessions over three stages. Many share an update time, and some are archived.
create temp table board as
select slot, pg_temp.lpi_id(1000 + slot) as id, 1 + pg_temp.pick('stage' || slot, 3) as stage, pg_temp.pick('archived' || slot, 10) = 0 as archived,
  (array['awaiting_review', 'in_progress', 'approved', 'rejected'])[1 + pg_temp.pick('phase' || slot, 4)] as phase,
  format('%s the %s %s', (array['Fix', 'Add', 'Remove'])[1 + pg_temp.pick('verb' || slot, 3)], (array['100% ratio', 'export_page', 'Sign-in'])[1 + pg_temp.pick('noun' || slot, 3)], slot) as title,
  case when slot % 3 = 0 then 'OP-' || (300 + slot) end as linear_id, case when slot % 4 = 0 then 500 + slot end as pull_request,
  timestamptz '2026-01-01' + pg_temp.pick('updated' || slot, 12) * interval '1 hour' as updated_at,
  pg_temp.pick('runs' || slot, 6) as runs
from generate_series(1, 90) slot;
-- Only reads are under test, so the guard on review artifacts is off for these rows.
set local session_replication_role = replica;
insert into public.sessions(id, workspace_id, factory_id, pipeline_id, current_stage_id, number, title, phase_status, linear_issue_id, creator_member_id, archived_at, updated_at)
select id, pg_temp.lpi_id(2), factory_id, pg_temp.lpi_id(4), pg_temp.lpi_id(10 + stage), slot, title, phase::public.pipeline_phase_status, linear_id, pg_temp.lpi_id(3),
  case when archived then now() end, updated_at from board cross join home;
insert into public.session_pull_requests(workspace_id, session_id, branch_name, pull_request_number, pull_request_url)
select pg_temp.lpi_id(2), id, 'branch-' || slot, pull_request, 'https://github.com/fixture/repository/pull/' || pull_request from board where pull_request is not null;
set local session_replication_role = origin;
-- Runs of any stage, state and job attempt, created in any order, some at the same moment.
create temp table run_case as
select id as session_id, slot, number, pg_temp.lpi_id(10000 + slot * 10 + number) as run_id, pg_temp.pick(slot || 'run stage' || number, 4) as stage,
  (array['success', 'error', 'canceled', 'running', 'queued'])[1 + pg_temp.pick(slot || 'run status' || number, 5)] as status,
  1 + pg_temp.pick(slot || 'job attempt' || number, 3) as job_attempt, timestamptz '2026-01-02' + pg_temp.pick(slot || 'created' || number, 5) * interval '1 minute' as created_at
from board cross join lateral generate_series(1, runs) number;
insert into public.agent_runs(id, workspace_id, session_id, stage_id, run_type, model_provider, model_name, status, attempt_count, created_at)
select run_id, pg_temp.lpi_id(2), session_id, case when stage > 0 then pg_temp.lpi_id(10 + stage) end, 'project', 'codex', 'gpt-5.5', status::public.agent_run_status, job_attempt, created_at from run_case;


-- What the card shows: a failed latest run, else a rejection already being reworked, else the phase.
create temp table shown as
select board.*, case when latest.status = 'error' then 'failed' when phase = 'rejected' and latest.status in ('running', 'queued') then 'in_progress' else phase end as status
from board left join lateral (select run.status from run_case run where run.session_id = board.id order by run.created_at desc, run.run_id desc limit 1) latest on true
where not archived;
create temp table board_filter as
select row_number() over () as id, search, status, 1 + pg_temp.pick('size' || coalesce(search, '') || coalesce(status, ''), 6) as page_size
from unnest(array[null, 'fix', ' EXPORT_', '100% r', '_', '#1', 'op-3', 'pr #5', 'nothing like this']) search
cross join unnest(array[null, 'failed', 'awaiting_review', 'in_progress', 'approved', 'rejected']) status;
create temp table board_page(filter bigint, stage integer, listed uuid[], total integer);
grant select on board_filter to authenticated;
grant insert on board_page to authenticated;
grant execute on all functions in schema pg_temp to authenticated;
select set_config('request.jwt.claim.sub', pg_temp.lpi_id(1)::text, true), set_config('request.jwt.claim.role', 'authenticated', true);
set local role authenticated;
do $$
declare item record; lane jsonb; listed uuid[]; pages integer;
begin
  for item in select * from board_filter cross join generate_series(1, 3) stage loop
    listed := '{}'; pages := 0;
    loop
      lane := public.get_filtered_pipeline_dashboard_page(pg_temp.lpi_id(2), pg_temp.lpi_id(4), pg_temp.lpi_id(10 + item.stage), item.page_size, listed, null, item.search, item.status)->'lanes'->0;
      listed := listed || array(select (card->>'id')::uuid from jsonb_array_elements(lane->'cards') with ordinality page(card, place) order by place);
      pages := pages + 1;
      exit when lane->>'cursor' is null or pages > 60;
    end loop;
    insert into board_page values (item.id, item.stage, listed, (lane->>'totalCount')::integer);
  end loop;
end;
$$;
reset role;
create temp table board_wanted as
select filter.id as filter, stage.number as stage, search, filter.status, array(
  select card.id from shown card where card.stage = stage.number and (filter.status is null or card.status = filter.status)
    and (search is null or position(lower(btrim(search)) in lower(title)) > 0 or position(lower(btrim(search)) in '#' || slot) > 0
      or position(lower(btrim(search)) in lower(coalesce(linear_id, ''))) > 0 or position(lower(btrim(search)) in coalesce('pr #' || pull_request, '')) > 0)
  order by card.phase <> 'awaiting_review', card.updated_at desc, card.id desc) as wanted
from board_filter filter cross join generate_series(1, 3) stage(number);
-- Fix: 77aba72d (#827)
select is((select format('%s filtered lanes, such as %s', count(*), min(format('search "%s" with status %s: %s of %s sessions listed', search, status, cardinality(listed), cardinality(wanted))))
  from board_page join board_wanted using (filter, stage) where listed <> wanted or total <> cardinality(wanted) having count(*) > 0), null,
  'paging a Board lane to its end lists every session that matches the search and status, once and in order, for any page size');
select ok(count(*) filter (where cardinality(wanted) > 6) > 10 and count(*) filter (where cardinality(wanted) between 1 and 3) > 10
  and count(distinct status) = 5, 'the filters include lanes with several pages, few matches and every status') from board_wanted;

create temp table catalog(run_id uuid, ordinal integer);
grant insert on catalog to authenticated;
set local role authenticated;
do $$
declare page record; last_created timestamptz; last_id uuid; seen integer; size integer := 7;
begin
  loop
    seen := 0;
    for page in select * from public.list_workspace_run_catalog(pg_temp.lpi_id(2), last_created, last_id, p_limit => size) loop
      insert into catalog values (page.run_id, page.stage_ordinal);
      last_created := page.created_at; last_id := page.run_id; seen := seen + 1;
    end loop;
    exit when seen < size;
  end loop;
end;
$$;
reset role;
-- Fix: 4b93c559 (#819)
select is((select format('%s runs, such as %s', count(*), min(format('run %s of session %s on stage %s: attempt %s, not %s', number, slot, stage, ordinal, place))) from (
    select run_case.*, row_number() over (partition by session_id, stage order by created_at, run_id) as place from run_case) run
  left join catalog using (run_id) where ordinal is distinct from place having count(*) > 0), null,
  'the attempt numbers of a session stage count its runs 1, 2, 3 in creation order, whatever attempt their jobs were on');

-- Improvement proposals with one to four revisions. Their first and latest revisions are in different orders.
set local session_replication_role = replica;
create temp table proposal as
select slot, pg_temp.lpi_id(20000 + slot) as id, 1 + pg_temp.pick('revisions' || slot, 4) as revisions, (array[null, 'investigate', 'revise', 'dismiss', 'comment'])[1 + pg_temp.pick('reviewed' || slot, 5)] as review
from generate_series(1, 40) slot;
insert into internal.factory_improvement_proposals(id, workspace_id, factory_id, diagnosis_id) select id, pg_temp.lpi_id(2), factory_id, pg_temp.lpi_id(5) from proposal cross join home;
create temp table proposal_revision as
select proposal.id as proposal_id, number, pg_temp.lpi_id(30000 + slot * 10 + number) as id,
  timestamptz '2026-01-01' + number * interval '10 days' + pg_temp.pick('first' || slot, 20) * interval '1 day' + pg_temp.pick(slot || 'revised' || number, 9) * interval '1 day' as created_at
from proposal cross join lateral generate_series(1, revisions) number;
insert into internal.factory_improvement_proposal_revisions(id, workspace_id, factory_id, proposal_id, revision_number, previous_revision_id, base_activation_number, base_revision_id,
  base_digest, request_id, author_member_id, intent, evidence_digest, cited_member_ids, diagnostics, created_at)
select revision.id, pg_temp.lpi_id(2), factory_id, proposal_id, number, case when number > 1 then pg_temp.lpi_id(6) end, 1, pg_temp.lpi_id(6), repeat('a', 64), gen_random_uuid(), pg_temp.lpi_id(3),
  '{}', repeat('b', 64), array[pg_temp.lpi_id(7)], '["invalid"]', created_at from proposal_revision revision cross join home;
insert into internal.factory_improvement_review_events(workspace_id, factory_id, proposal_id, proposal_revision_id, version, request_id, actor_member_id, action, note)
select pg_temp.lpi_id(2), factory_id, proposal.id, revision.id, 1, gen_random_uuid(), pg_temp.lpi_id(3), review, 'Note'
from proposal join proposal_revision revision on proposal_id = proposal.id and number = revisions cross join home where review is not null;
set local session_replication_role = origin;
create temp table workbench as
select row_number() over () as id, state, page_size, by_revision, null::uuid[] as listed
from unnest(array[null, 'open', 'investigate', 'revise', 'dismissed']) state cross join unnest(array[1, 3, 7, 50]) page_size cross join unnest(array[true, false]) by_revision;
do $$
declare item record; page jsonb; listed uuid[]; after uuid; pages integer;
begin
  for item in select * from workbench loop
    listed := '{}'; after := null; pages := 0;
    loop
      page := public.list_factory_improvement_workbench(pg_temp.lpi_id(2), (select factory_id from home), item.page_size, after, null, item.state);
      listed := listed || array(select (entry->>'proposalId')::uuid from jsonb_array_elements(page->'proposals') with ordinality listing(entry, place) order by place);
      after := (page->>case when item.by_revision then 'nextRevisionId' else 'nextProposalId' end)::uuid;
      pages := pages + 1;
      exit when after is null or pages > 60;
    end loop;
    update workbench set listed = page_listed from (select listed as page_listed) result where id = item.id;
  end loop;
end;
$$;
-- Fix: 3f517447 (#831)
select is((select format('%s lists, such as %s', count(*), min(format('%s proposals, %s a page', coalesce(state, 'all'), page_size))) from workbench where listed is distinct from array(
    select proposal.id from proposal cross join lateral (select max(number) as last_number from proposal_revision where proposal_id = proposal.id) last
    join proposal_revision revision on proposal_id = proposal.id and number = last_number
    where state is null or state = case review when 'dismiss' then 'dismissed' when 'comment' then 'open' else coalesce(review, 'open') end
    order by created_at desc, proposal.id desc) having count(*) > 0), null,
  'paging the improvements to their end lists every matching proposal once, the most recently revised first');

-- Workflows with 1 to 45 drafts, of which any may be live and any may be selected.
set local session_replication_role = replica;
create temp table workflow as
select slot, pg_temp.lpi_id(40000 + slot) as id, case when slot <= 45 then slot else 20 + pg_temp.pick('drafts' || slot, 26) end as drafts from generate_series(1, 80) slot;
insert into internal.factory_workflow_authoring_workflows(id, workspace_id, factory_id, display_name, created_by_member_id)
select id, pg_temp.lpi_id(2), factory_id, 'Workflow ' || slot, pg_temp.lpi_id(3) from workflow cross join home;
create temp table draft as select workflow.id as workflow_id, slot, number, pg_temp.lpi_id(50000 + slot * 100 + number) as id from workflow cross join lateral generate_series(1, drafts) number;
insert into internal.factory_workflow_authoring_drafts(id, workspace_id, factory_id, workflow_id, revision_number, request_id, workflow_json, workflow_digest, created_by_member_id)
select id, pg_temp.lpi_id(2), factory_id, workflow_id, number, gen_random_uuid(), '{}', encode(sha256('{}'), 'hex'), pg_temp.lpi_id(3) from draft cross join home;
create temp table history as
select workflow.id, drafts, case when slot % 5 > 0 then 1 + pg_temp.pick('live' || slot, drafts) end as live, case when slot % 3 > 0 then 1 + pg_temp.pick('selected' || slot, drafts) end as selected from workflow;
insert into internal.factory_workflow_authoring_activations(workspace_id, factory_id, workflow_id, activation_number, draft_id, base_activation_id, base_activation_number, base_definition_revision_id,
  base_definition_digest, graph_revision_id, workflow_digest, request_id, published_by_member_id)
select pg_temp.lpi_id(2), factory_id, history.id, 1, draft.id, pg_temp.lpi_id(6), 1, pg_temp.lpi_id(6), repeat('a', 64), pg_temp.lpi_id(6), repeat('b', 64), gen_random_uuid(), pg_temp.lpi_id(3)
from history join draft on workflow_id = history.id and number = live cross join home;
set local session_replication_role = origin;
create temp table history_read as
select history.*, array(select (entry->>'revision')::integer from jsonb_array_elements(public.read_factory_workflow_authoring(pg_temp.lpi_id(2), factory_id, history.id,
    (select draft.id from draft where workflow_id = history.id and number = selected))->'recentDrafts') with ordinality listing(entry, place) order by place) as listed,
  array(select number from draft where workflow_id = history.id order by number desc) as every_draft from history cross join home;
-- Fix: 25b8f730 (#818)
select is((select format('%s histories, such as %s', count(*), min(format('%s drafts with %s live and %s selected: %s', drafts, live, selected, listed))) from history_read
  where cardinality(listed) <> least(drafts, 20) or not listed @> array_remove(array[live, selected], null)
    or listed <> array(select number from unnest(listed) number order by number desc) or not every_draft @> listed
    -- Beyond the live and selected drafts it holds the newest ones.
    or array(select number from unnest(listed) number where number is distinct from live and number is distinct from selected order by number desc)
      <> array(select number from unnest(every_draft) number where number is distinct from live and number is distinct from selected order by number desc
        limit 20 - (select count(distinct number) from unnest(array[live, selected]) number)) having count(*) > 0), null,
  'the workflow history holds at most 20 drafts, always with the live and the selected one, then the newest');
select * from finish();
rollback;
