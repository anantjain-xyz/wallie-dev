-- One GitHub App installation linked to two workspaces: each workspace keeps
-- its own installation and repository rows, members see only their own, and
-- signed webhook events reach every linked workspace.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

insert into auth.users(id, email) values
  ('4c120000-0000-4000-8000-0000000000a0', 'shared-installation-a@example.test'),
  ('4c120000-0000-4000-8000-0000000000b0', 'shared-installation-b@example.test');

create temp table shared_fixture(
  label text primary key, workspace_id uuid, user_id uuid, member_id uuid, pipeline_id uuid, stage_id uuid,
  installation_row_id uuid, repository_id uuid, pr_number integer, session_id uuid
);
insert into shared_fixture(label, workspace_id, user_id, member_id, pipeline_id, stage_id, installation_row_id,
  repository_id, pr_number) values
  ('a', '4c120000-0000-4000-8000-0000000000a1', '4c120000-0000-4000-8000-0000000000a0',
    '4c120000-0000-4000-8000-0000000000a2', '4c120000-0000-4000-8000-0000000000a3',
    '4c120000-0000-4000-8000-0000000000a4', '4c120000-0000-4000-8000-0000000000a5',
    '4c120000-0000-4000-8000-0000000000a6', 4201),
  ('b', '4c120000-0000-4000-8000-0000000000b1', '4c120000-0000-4000-8000-0000000000b0',
    '4c120000-0000-4000-8000-0000000000b2', '4c120000-0000-4000-8000-0000000000b3',
    '4c120000-0000-4000-8000-0000000000b4', '4c120000-0000-4000-8000-0000000000b5',
    '4c120000-0000-4000-8000-0000000000b6', 4202);

insert into public.workspaces(id, name, slug)
select workspace_id, 'Shared installation ' || label, 'shared-installation-' || label from shared_fixture;
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
select member_id, workspace_id, user_id, 'human', 'owner' from shared_fixture;
insert into public.pipelines(id, workspace_id, name)
select pipeline_id, workspace_id, 'Shared installation pipeline' from shared_fixture;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select stage_id, pipeline_id, workspace_id, 1, 'build', 'Build', 'Produce canonical source' from shared_fixture;

select lives_ok($$
  insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type,
    target_name, permissions)
  select installation_row_id, workspace_id, 9901200001, 'https://github.com/settings/installations/9901200001', 1,
    'Organization', 'shared-org', '{}' from shared_fixture
$$, 'two workspaces can link the same GitHub installation');
select ok(not exists (
  select 1 from pg_catalog.pg_constraint
  where conrelid = 'public.github_installations'::regclass and conname = 'github_installations_installation_id_key'
), 'installation_id is no longer unique');
select ok(exists (
  select 1 from pg_catalog.pg_indexes
  where schemaname = 'public' and tablename = 'github_installations' and indexname = 'github_installations_installation_id_idx'
), 'webhook lookups by installation_id stay indexed');
select throws_ok($$
  insert into public.github_installations(workspace_id, installation_id, installation_url, app_id, target_type,
    target_name, permissions)
  values ('4c120000-0000-4000-8000-0000000000a1', 9901200009,
    'https://github.com/settings/installations/9901200009', 1, 'Organization', 'other-org', '{}')
$$, '23505', null, 'a workspace still links at most one installation');
select throws_ok($$
  update public.github_installations set workspace_id = '4c120000-0000-4000-8000-0000000000b1'
  where id = '4c120000-0000-4000-8000-0000000000a5'
$$, '23514', 'GitHub installation ownership is immutable; disconnect before reconnecting',
  'a shared installation row still cannot move to another workspace');

insert into public.github_repositories(id, workspace_id, github_installation_id, repo_id, name, full_name, private,
  html_url, default_branch)
select repository_id, workspace_id, installation_row_id, 9901200002, 'shared-repo', 'shared-org/shared-repo', true,
  'https://github.com/shared-org/shared-repo', 'main' from shared_fixture;
select is((select count(distinct factory_id) from public.github_repositories where repo_id = 9901200002), 2::bigint,
  'each workspace installs its own copy of the repository into its own factory');

-- Tenant isolation: a member of one workspace sees only that workspace's rows,
-- even though the GitHub installation and repository IDs are shared.
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claim.sub = '4c120000-0000-4000-8000-0000000000a0';
select results_eq($$select workspace_id from public.github_installations where installation_id = 9901200001$$,
  $$values ('4c120000-0000-4000-8000-0000000000a1'::uuid)$$,
  'a member of workspace A sees only A''s link to the shared installation');
select results_eq($$select id from public.github_repositories where repo_id = 9901200002$$,
  $$values ('4c120000-0000-4000-8000-0000000000a6'::uuid)$$,
  'a member of workspace A sees only A''s copy of the shared repository');
set local request.jwt.claim.sub = '4c120000-0000-4000-8000-0000000000b0';
select results_eq($$select workspace_id from public.github_installations where installation_id = 9901200001$$,
  $$values ('4c120000-0000-4000-8000-0000000000b1'::uuid)$$,
  'a member of workspace B sees only B''s link to the shared installation');
select results_eq($$select id from public.github_repositories where repo_id = 9901200002$$,
  $$values ('4c120000-0000-4000-8000-0000000000b6'::uuid)$$,
  'a member of workspace B sees only B''s copy of the shared repository');
reset role;
set local request.jwt.claim.role = 'service_role';
set local request.jwt.claim.sub = '';

-- One accepted code session with a synchronized PR in each workspace.
select public.save_delivery_policy(workspace_id, pipeline_id, user_id, 0, jsonb_build_object(
  'version', 1, 'deliveryMode', 'code', 'requiredChecks', jsonb_build_array('CI'), 'minimumApprovals', 1,
  'requireCodeOwnerReview', false, 'requireResolvedThreads', true, 'requiredEvidence', jsonb_build_array('tests'),
  'freshnessSeconds', 3600, 'requireArtifactApprovalForDelivery', true))
from shared_fixture;
do $$
declare fixture shared_fixture; created record; started uuid; source_claim uuid; retained text; claim uuid;
  operation public.session_pr_operations; receipt uuid; pr_url text;
begin
  for fixture in select * from shared_fixture order by label loop
    select * into strict created from public.create_session_with_first_job(
      fixture.workspace_id, fixture.member_id, 'Shared installation ' || fixture.label, 'Synchronize accepted code',
      'codex', 'gpt-5.5', null, null, fixture.repository_id, fixture.pipeline_id, array[fixture.stage_id]);
    update public.agent_jobs set git_continuity_release_revision = (select revision from public.get_git_continuity_release_state()),
      status = 'running', attempt_count = 1 where id = created.job_id;
    started := public.start_session_job_attempt(created.job_id, 1, fixture.stage_id, 0,
      'codex', 'gpt-5.5', 'project', 'wallie/shared-installation-' || created.job_id::text);
    perform public.pin_session_job_git_input(created.job_id, 1, started, fixture.repository_id, 'main', repeat('a', 40));
    if not public.prepare_run_source_and_checkpoint_publication(started, fixture.repository_id, 'main',
      repeat('a', 40), repeat('b', 40), '', encode(extensions.digest('shared installation source'::bytea, 'sha256'), 'hex'),
      encode('shared installation source'::bytea, 'base64'), 0, 'Shared installation accepted artifact') then
      raise exception 'Checkpoint preparation failed';
    end if;
    source_claim := public.claim_session_checkpoint_publication(started);
    select retained_ref into strict retained from public.session_checkpoint_publications where run_id = started;
    if source_claim is null or not public.adopt_session_checkpoint_publication(started, source_claim, retained, repeat('b', 40)) then
      raise exception 'Checkpoint adoption failed';
    end if;
    claim := public.claim_session_pr_sync(created.session_id);
    select * into strict operation from public.session_pr_operations where claim_id = claim;
    pr_url := 'https://github.com/shared-org/shared-repo/pull/' || fixture.pr_number::text;
    receipt := public.begin_session_pr_sync_observation(operation.id, claim, fixture.pr_number, pr_url);
    if not public.finish_session_pr_sync(operation.id, claim, operation.desired_sha, operation.desired_fence_sha,
      fixture.pr_number, pr_url, 'open', false, operation.desired_sha, clock_timestamp(), receipt) then
      raise exception 'PR synchronization failed';
    end if;
    update shared_fixture set session_id = created.session_id where label = fixture.label;
  end loop;
end;
$$;
select is((select count(*) from shared_fixture where internal.github_pr_refresh_context(session_id) is not null), 2::bigint,
  'both workspaces have a refreshable PR on their copy of the shared repository');
delete from public.session_pr_refresh_queue where session_id in (select session_id from shared_fixture);

-- PR verification refresh fans out to every linked workspace.
select is(public.enqueue_github_pr_refresh_event(9901200001, 9901200002, 'shared-installation-push', null, null, 'main'), 2,
  'one signed push queues the matching session in each linked workspace');
select results_eq($$
  select fixture.label, queue.workspace_id, queue.status from public.session_pr_refresh_queue queue
  join shared_fixture fixture on fixture.session_id = queue.session_id order by fixture.label
$$, $$values ('a', '4c120000-0000-4000-8000-0000000000a1'::uuid, 'pending'),
  ('b', '4c120000-0000-4000-8000-0000000000b1'::uuid, 'pending')$$,
  'each queued refresh stays in its own workspace');
select is(public.enqueue_github_pr_refresh_event(9901200001, 9901200002, 'shared-installation-push', null, null, 'main'), 0,
  'a redelivery is deduplicated once for every linked workspace');
select is(public.enqueue_github_pr_refresh_event(9901200001, 9901200002, 'shared-installation-pr', array[4202]), 1,
  'a PR number reaches only the workspace whose session owns that PR');

-- Factory PR automation intake records one receipt per linked workspace.
create function pg_temp.deliver_shared_pr(p_delivery uuid, p_time timestamptz) returns jsonb language sql as $$
  select public.ingest_factory_github_automation_pr(9901200001, 9901200002, p_delivery, 990120000, 77, 'opened', 'open',
    false, p_time, 'main', 'contributor/change', repeat('c', 40), 9901200002)
$$;
create temp table shared_receipts as
select pg_temp.deliver_shared_pr('4c120000-0000-4000-8000-0000000000c1', '2026-12-13T08:00Z') as receipt;
select results_eq($$
  select item->>'workspaceId', item->>'status', (item->>'occurrenceCount')::integer, (item->>'replayed')::boolean,
    item->>'receiptId' is not null
  from shared_receipts, jsonb_array_elements(receipt->'receipts') item order by 1
$$, $$values ('4c120000-0000-4000-8000-0000000000a1', 'accepted', 0, false, true),
  ('4c120000-0000-4000-8000-0000000000b1', 'accepted', 0, false, true)$$,
  'several linked workspaces return one accepted receipt each, tagged with its workspace');
select is((select array_agg(key order by key) from shared_receipts, jsonb_object_keys(receipt) key), array['receipts'],
  'the intake always returns the receipts list');
select results_eq($$
  select delivery.workspace_id, delivery.repository_id, delivery.disposition from internal.github_automation_pr_deliveries delivery
  where delivery.delivery_id = '4c120000-0000-4000-8000-0000000000c1' order by delivery.workspace_id
$$, $$values ('4c120000-0000-4000-8000-0000000000a1'::uuid, '4c120000-0000-4000-8000-0000000000a6'::uuid, 'accepted'),
  ('4c120000-0000-4000-8000-0000000000b1'::uuid, '4c120000-0000-4000-8000-0000000000b6'::uuid, 'accepted')$$,
  'each workspace keeps its own receipt for the same provider delivery');
select is(pg_temp.deliver_shared_pr('4c120000-0000-4000-8000-0000000000c1', '2026-12-13T08:00Z'),
  jsonb_build_object('receipts', (select jsonb_agg(item || '{"replayed":true}') from shared_receipts,
    jsonb_array_elements(receipt->'receipts') item)),
  'an exact redelivery replays both receipts');

update public.github_installations set suspended = true where id = '4c120000-0000-4000-8000-0000000000b5';
select ok(jsonb_array_length(pg_temp.deliver_shared_pr('4c120000-0000-4000-8000-0000000000c2', '2026-12-13T08:01Z')
    ->'receipts') = 1, 'a single remaining linked workspace still gets the receipts list');
select results_eq($$
  select workspace_id from internal.github_automation_pr_deliveries
  where delivery_id = '4c120000-0000-4000-8000-0000000000c2'
$$, $$values ('4c120000-0000-4000-8000-0000000000a1'::uuid)$$,
  'a workspace whose link is suspended receives nothing');

-- Installation lifecycle webhooks match on installation_id alone, so a
-- suspension reaches every linked workspace.
update public.github_installations set suspended = true where installation_id = 9901200001;
select is((select count(*) from public.github_installations where installation_id = 9901200001 and suspended), 2::bigint,
  'a suspension reaches every linked workspace');
update public.github_installations set suspended = false where installation_id = 9901200001;
select is((select count(*) from public.github_installations where installation_id = 9901200001 and not suspended), 2::bigint,
  'an unsuspension reaches every linked workspace');

-- Disconnecting one workspace leaves the other workspace's link, repository
-- copy and sessions alone.
delete from public.github_installations where workspace_id = '4c120000-0000-4000-8000-0000000000b1';
select results_eq($$select workspace_id from public.github_installations where installation_id = 9901200001$$,
  $$values ('4c120000-0000-4000-8000-0000000000a1'::uuid)$$,
  'disconnecting workspace B keeps workspace A''s link');
select results_eq($$select id from public.github_repositories where repo_id = 9901200002$$,
  $$values ('4c120000-0000-4000-8000-0000000000a6'::uuid)$$,
  'disconnecting workspace B removes only B''s repository copy');
select results_eq($$
  select fixture.label, session.github_repository_id from public.sessions session
  join shared_fixture fixture on fixture.session_id = session.id order by fixture.label
$$, $$values ('a', '4c120000-0000-4000-8000-0000000000a6'::uuid), ('b', null::uuid)$$,
  'disconnecting workspace B detaches only B''s sessions from the repository');
select lives_ok($$
  insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type,
    target_name, permissions)
  values ('4c120000-0000-4000-8000-0000000000b7', '4c120000-0000-4000-8000-0000000000b1', 9901200001,
    'https://github.com/settings/installations/9901200001', 1, 'Organization', 'shared-org', '{}')
$$, 'workspace B can link the shared installation again');

-- Uninstalling removes every workspace's link and repository copy.
delete from public.github_installations where installation_id = 9901200001;
select is((select count(*) from public.github_installations where installation_id = 9901200001), 0::bigint,
  'an uninstall removes every linked workspace''s installation row');
select is((select count(*) from public.github_repositories where repo_id = 9901200002), 0::bigint,
  'an uninstall removes the installation from every linked workspace');

select * from finish();
rollback;
