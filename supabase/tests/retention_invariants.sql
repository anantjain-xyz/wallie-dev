-- invariant-oracle: allow RunningRunHasRunningJob, SuccessJobHasSuccessRun -- inserts runs of every status under finished jobs to prove what retention may delete
-- What deletion and retention must remove, and when a retention limit may change, over generated
-- context sources, evidence assets and limit edits. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.ret_id(slot integer) returns uuid language sql immutable as $$
  select ('07380d9f-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
insert into auth.users(id, email) values (pg_temp.ret_id(1), 'retention-invariants@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.ret_id(2), 'retention-invariants', 'Retention invariants');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
values (pg_temp.ret_id(3), pg_temp.ret_id(2), pg_temp.ret_id(1), 'human', 'owner');
-- Three factories: evidence kept for ever, for 2 days and for 30 days.
create temp table scope(slot integer primary key, factory_id uuid, evidence_days integer);
insert into scope select 1, id, null from public.factories where workspace_id = pg_temp.ret_id(2) and is_default;
insert into scope select slot, (public.create_factory(pg_temp.ret_id(2), pg_temp.ret_id(1), 'Factory ' || slot, 'factory-' || slot)).id,
  case slot when 2 then 2 else 30 end from generate_series(2, 3) slot;

-- Context sources with 0 to 6 stored revisions, some of them purged before.
create temp table source_case as
select slot, pg_temp.ret_id(1000 + slot) as source_id, 1 + pg_temp.pick('factory' || slot, 3) as factory_slot, slot % 7 as revisions,
  pg_temp.pick('deletes' || slot, 3) as deletes from generate_series(1, 42) slot;
insert into public.factory_context_sources(id, workspace_id, factory_id, repository_id, github_installation_id, upstream_repository_id,
  grant_id, grant_version, file_path)
select source_id, pg_temp.ret_id(2), factory_id, pg_temp.ret_id(4), pg_temp.ret_id(5), 73800 + source_case.slot, pg_temp.ret_id(6), 1, 'notes.md'
from source_case join scope on scope.slot = factory_slot;
insert into public.factory_context_source_revisions(id, workspace_id, factory_id, source_id, upstream_revision, upstream_updated_at,
  media_type, content, content_purged_at, content_bytes, content_sha256)
select pg_temp.ret_id(2000 + 10 * source_case.slot + number), pg_temp.ret_id(2), factory_id, source_id, repeat('d', 40), now(), 'text/markdown',
  case when not purged then body end, case when purged then now() end, octet_length(body), encode(sha256(convert_to(body, 'UTF8')), 'hex')
from source_case join scope on scope.slot = factory_slot cross join lateral generate_series(1, revisions) number
cross join lateral (select format('Private note %s of source %s', number, source_case.slot) as body,
  pg_temp.pick('purged' || source_case.slot || '/' || number, 4) = 0 and number < revisions as purged) fixture;
-- Most sources serve their newest revision, and some are being synced when they are deleted.
update public.factory_context_sources source set status = 'synced', current_revision_id = pg_temp.ret_id(2000 + 10 * slot + revisions),
  upstream_revision = repeat('d', 40), upstream_updated_at = now(), last_successful_sync_at = now()
from source_case where source.id = source_id and revisions > 0 and slot % 5 <> 0;
update public.factory_context_sources source set sync_lease_id = pg_temp.ret_id(9), sync_lease_expires_at = now() + interval '1 hour'
from source_case where source.id = source_id and slot % 2 = 0;
create temp table stored_before as select * from public.factory_context_source_revisions where workspace_id = pg_temp.ret_id(2);
do $$
declare item record;
begin
  for item in select * from source_case join scope on scope.slot = factory_slot cross join lateral generate_series(1, deletes) again loop
    perform public.delete_factory_context_source(pg_temp.ret_id(2), item.factory_id, pg_temp.ret_id(1), item.source_id);
    begin
      -- The sync that was running reports after the deletion.
      perform public.settle_factory_context_source_sync(pg_temp.ret_id(2), item.factory_id, pg_temp.ret_id(1), item.source_id, pg_temp.ret_id(9),
        'synced', 'Late private note', repeat('e', 40), now());
    exception when others then null;
    end;
  end loop;
end;
$$;
-- Fix: 07380d9f (#697)
select is((select format('%s stored bodies left, such as "%s"', count(*), min(content)) from public.factory_context_source_revisions revision
  join source_case using (source_id) where deletes > 0 and content is not null having count(*) > 0), null,
  'a deleted context source keeps no revision body, however many revisions, repeated deletions or late syncs it had');
select ok((select count(*) > 40 from stored_before join source_case using (source_id) where deletes > 0 and content is not null)
  and not exists (select 1 from stored_before before full join public.factory_context_source_revisions after using (id)
    join source_case on source_case.source_id = coalesce(before.source_id, after.source_id)
    where (before.content_sha256, before.content_bytes) is distinct from (after.content_sha256, after.content_bytes)
      or deletes = 0 and before is distinct from after),
  'deleting a context source keeps every digest and leaves the other sources alone');

-- Evidence of every stored kind on runs of any state, age, requirement and factory.
create temp table evidence_case as
select slot, (array['command report', 'visual proof', 'browser screenshot', 'browser recording'])[1 + slot % 4] as kind,
  1 + pg_temp.pick('evidence factory' || slot, 3) as factory_slot, pg_temp.pick('required' || slot, 2) = 0 as required,
  pg_temp.pick('archived' || slot, 2) = 0 as archived,
  (array['success', 'error', 'canceled', 'running'])[1 + pg_temp.pick('status' || slot, 4)]::public.agent_run_status as status,
  (array[1, 3, 29, 31, 400])[1 + pg_temp.pick('finished' || slot, 5)] as finished_days, (array[0, 1, 3, 31, 400])[1 + pg_temp.pick('received' || slot, 5)] as received_days,
  pg_temp.ret_id(4000 + slot) as session_id, pg_temp.ret_id(5000 + slot) as job_id, pg_temp.ret_id(6000 + slot) as run_id, pg_temp.ret_id(7000 + slot) as asset_id
from generate_series(1, 240) slot;
create temp table stored_evidence as
select evidence_case.*, factory_id, evidence_days, format('%s/%s%s', pg_temp.ret_id(2), run_id, case kind when 'command report' then format('/%s', asset_id)
  when 'visual proof' then format('/visual-proofs/%s.png', asset_id) when 'browser screenshot' then format('/browser/%s.png', asset_id)
  else format('/browser/%s.webm', asset_id) end) as storage_path,
  coalesce(status <> 'running' and least(finished_days, received_days) > evidence_days and (not required or archived), false) as due
from evidence_case join scope on scope.slot = factory_slot;
insert into public.pipelines(id, workspace_id, factory_id, name) select pg_temp.ret_id(20 + slot), pg_temp.ret_id(2), factory_id, 'Pipeline' from scope;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name)
select pg_temp.ret_id(30 + slot), pg_temp.ret_id(20 + slot), pg_temp.ret_id(2), 1, 'build', 'Build' from scope;
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id, phase_status, archived_at)
select session_id, pg_temp.ret_id(2), factory_id, slot, 'Session ' || slot, 'Prompt', pg_temp.ret_id(20 + factory_slot), pg_temp.ret_id(30 + factory_slot),
  'rejected', case when archived then now() end from stored_evidence;
insert into public.agent_jobs(id, workspace_id, session_id, trigger_type, status, attempt_count)
select job_id, pg_temp.ret_id(2), session_id, 'assignment', 'success', 1 from stored_evidence;
insert into public.agent_runs(id, workspace_id, session_id, agent_job_id, run_type, model_provider, model_name, status, attempt_count, updated_at, finished_at)
select run_id, pg_temp.ret_id(2), session_id, job_id, 'project', 'codex', 'gpt-5.5', status, 1, now() - finished_days * interval '1 day',
  case when status <> 'running' then now() - finished_days * interval '1 day' end from stored_evidence;
insert into public.session_validation_evidence(run_id, workspace_id, session_id, job_id, attempt_count, repository_id, repository_full_name, commit_sha,
  validation_tree_sha, records, assets, created_at)
select run_id, pg_temp.ret_id(2), session_id, job_id, 1, pg_temp.ret_id(4), 'fixture/repository', repeat('a', 40), repeat('b', 40), '[]', '[]',
  now() - received_days * interval '1 day' from stored_evidence where kind in ('command report', 'visual proof');
insert into public.session_validation_assets(id, run_id, workspace_id, session_id, evidence_key, kind, required, storage_path, sha256, content_type, size_bytes)
select asset_id, run_id, pg_temp.ret_id(2), session_id, 'report', 'report', required, storage_path, repeat('c', 64), 'text/plain', 1
from stored_evidence where kind = 'command report';
insert into public.session_visual_proof_assets(id, run_id, workspace_id, session_id, evidence_key, label, required, storage_path, sha256, content_type,
  size_bytes, width_px, height_px)
select asset_id, run_id, pg_temp.ret_id(2), session_id, 'proof', 'Proof', required, storage_path, repeat('c', 64), 'image/png', 1, 1, 1
from stored_evidence where kind = 'visual proof';
insert into public.session_validation_plans(run_id, workspace_id, session_id, job_id, attempt_count, repository_id, commit_sha, validation_tree_sha, plan)
select run_id, pg_temp.ret_id(2), session_id, job_id, 1, pg_temp.ret_id(4), repeat('a', 40), repeat('b', 40), '{}' from stored_evidence where kind like 'browser%';
insert into public.session_browser_verification_receipts(run_id, session_id, workspace_id, records, created_at)
select run_id, session_id, pg_temp.ret_id(2), '[]', now() - received_days * interval '1 day' from stored_evidence where kind like 'browser%';
insert into public.session_browser_verification_assets(id, run_id, workspace_id, session_id, evidence_key, browser_session_id, approval_scope_id, required,
  storage_path, sha256, content_type, size_bytes)
select asset_id, run_id, pg_temp.ret_id(2), session_id, 'browser:screenshot:page', gen_random_uuid(), 'scope', required, storage_path, repeat('c', 64), 'image/png', 1
from stored_evidence where kind = 'browser screenshot';
insert into public.session_browser_verification_assets(id, run_id, workspace_id, session_id, evidence_key, browser_session_id, approval_scope_id, required,
  storage_path, sha256, content_type, size_bytes, duration_ms, width_px, height_px, frame_offsets_ms, capture_started_at, capture_completed_at)
select asset_id, run_id, pg_temp.ret_id(2), session_id, 'browser:video:page', gen_random_uuid(), 'scope', required, storage_path, repeat('c', 64), 'video/webm', 1,
  500, 2, 2, array[0], now(), now() from stored_evidence where kind = 'browser recording';
-- The stored files themselves. Uploads need live reservations, so the guards on uploads are off here.
set local session_replication_role = replica;
insert into storage.objects(bucket_id, name) select 'session-validation-evidence', storage_path from stored_evidence;
set local session_replication_role = origin;

insert into public.factory_run_retention(workspace_id, factory_id, evidence_days) select pg_temp.ret_id(2), factory_id, evidence_days from scope where evidence_days is not null;
create temp table claimed(asset_id uuid, storage_path text, claim_id uuid);
create temp view withheld as
select asset_id, state, purged_at from public.session_validation_asset_withholdings union all
select asset_id, state, purged_at from public.session_browser_asset_withholdings union all
select asset_id, state, purged_at from public.session_visual_proof_withholdings;
-- The worker's sweep: mark, then claim the marked files, in small batches until nothing is left.
do $$
begin
  for pass in 1..20 loop
    perform public.mark_expired_workspace_run_content(10, 7);
    perform public.mark_expired_visual_proofs(10, 7);
  end loop;
end;
$$;
do $$
begin
  for pass in 1..40 loop
    insert into claimed select * from public.claim_run_evidence_purges(3 + pass % 5);
    insert into claimed select * from public.claim_visual_proof_purges(3 + pass % 5);
  end loop;
end;
$$;
select is((select format('%s assets, such as %s', count(*), min(format('a %s: due %s, withheld %s', kind, due, withheld.asset_id is not null)))
  from stored_evidence left join withheld using (asset_id) where due is distinct from (withheld.asset_id is not null) having count(*) > 0), null,
  'retention withholds a command report, visual proof, browser screenshot or recording exactly when it is past the factory limit and unprotected');
select is((select format('%s withheld files never claimed or claimed twice, such as a %s', count(*), min(kind)) from (
    select kind, asset_id from stored_evidence join withheld using (asset_id) left join claimed using (asset_id, storage_path)
    group by kind, asset_id having count(claim_id) <> 1) lost having count(*) > 0), null,
  'the clean-up claims the stored file of every withheld evidence asset once, whatever its kind');

-- Fixture files are not reachable through the storage API, so remove the rows of every second claimed file.
set local session_replication_role = replica;
set local storage.allow_delete_query = 'true';
delete from storage.objects object using claimed join stored_evidence using (asset_id) where object.name = claimed.storage_path and slot % 8 < 4;
set local session_replication_role = origin;
select public.complete_run_evidence_purges(array(select claim_id from claimed)) + public.complete_visual_proof_purges(array(select claim_id from claimed)) > 0;
select is((select format('%s deleted files still open, such as a %s', count(*), min(kind)) from stored_evidence join withheld using (asset_id)
  where purged_at is null and not exists (select 1 from storage.objects object where object.name = storage_path) having count(*) > 0), null,
  'completing the claims closes the clean-up of every deleted evidence file, whatever its kind');

create temp table readable(name text);
grant insert on readable to authenticated;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.ret_id(1), 'role', 'authenticated')::text, true);
set local "request.jwt.claim.sub" = '07380d9f-0000-4000-8000-000000000001';
set local role authenticated;
insert into readable select name from storage.objects where bucket_id = 'session-validation-evidence';
reset role;
select is((select format('%s files, such as a %s', count(*), min(kind)) from stored_evidence join readable on name = storage_path
  join withheld using (asset_id) having count(*) > 0), null, 'a signed-in member cannot read a withheld evidence file of any kind straight from storage');
select ok((select count(distinct kind) = 4 from stored_evidence where due) and exists (select 1 from readable)
  and (select array_agg(columns.table_name::text order by columns.table_name) from information_schema.columns columns
    join information_schema.columns run using (table_schema, table_name) 
    where columns.table_schema = 'public' and columns.column_name = 'storage_path' and run.column_name = 'run_id')
  = array['session_browser_verification_assets', 'session_validation_assets', 'session_visual_proof_assets'],
  'the generated evidence covers every table that stores run files, with due assets of each kind');

-- Every edit of the three limits over stored, expected and requested values, with and without the confirmation.
create temp table limits as select row_number() over () as slot, a as transcripts, b as evidence, c as context
from unnest(array[null, 2, 5]) a cross join unnest(array[null, 2, 5]) b cross join unnest(array[null, 2, 5]) c;
create function pg_temp.limit_json(limits) returns jsonb language sql immutable as $$
  select jsonb_build_object('transcriptDays', $1.transcripts, 'evidenceDays', $1.evidence, 'contextDays', $1.context)
$$;
create temp table edit as
select row_number() over () as id, current_limits, has_row, expected, requested, confirmed,
  expected is not distinct from pg_temp.limit_json(current_limits) as is_current,
  coalesce(requested.transcripts < coalesce(current_limits.transcripts, 10000), false) or coalesce(requested.evidence < coalesce(current_limits.evidence, 10000), false)
    or coalesce(requested.context < coalesce(current_limits.context, 10000), false) as shortens
from limits current_limits cross join limits requested cross join unnest(array[null, false, true]) confirmed
cross join lateral (select coalesce(current_limits.transcripts, current_limits.evidence, current_limits.context) is not null
  or pg_temp.pick('row' || current_limits.slot || requested.slot, 2) = 0 as has_row) stored
cross join lateral (select pg_temp.limit_json(current_limits) as expected union all
  select case pg_temp.pick('expected' || current_limits.slot || '/' || requested.slot || confirmed, 12) when 0 then null when 1 then '{}'
    when 2 then pg_temp.limit_json(current_limits) - 'contextDays' else (select pg_temp.limit_json(other) from limits other
      where other.slot = 1 + pg_temp.pick('other' || current_limits.slot || '/' || requested.slot || confirmed, 27)) end) page;
create temp table edited(id bigint, refusal text, after jsonb);
do $$
declare item record; refusal text; after jsonb; factory uuid := (select factory_id from scope where slot = 1);
begin
  for item in select * from edit loop
    refusal := null; after := null;
    begin
      if item.has_row then
        insert into public.factory_run_retention(workspace_id, factory_id, transcript_days, evidence_days, context_days)
        values (pg_temp.ret_id(2), factory, (item.current_limits).transcripts, (item.current_limits).evidence, (item.current_limits).context);
      end if;
      begin
        perform public.save_factory_run_retention(pg_temp.ret_id(2), factory, pg_temp.ret_id(1), item.expected, item.confirmed,
          (item.requested).transcripts, (item.requested).evidence, (item.requested).context);
      exception when sqlstate 'PT409' then refusal := 'changed'; when sqlstate 'PT422' then refusal := 'unconfirmed';
      end;
      select jsonb_build_object('transcriptDays', transcript_days, 'evidenceDays', evidence_days, 'contextDays', context_days) into after
      from public.factory_run_retention where factory_id = factory;
      raise exception 'undo' using errcode = 'ZZ001';
    exception when sqlstate 'ZZ001' then null;
    end;
    insert into edited values (item.id, refusal, after);
  end loop;
end;
$$;
create temp view wrong_edit as
select *, format('%s, page showed %s, asked for %s, confirmed %s: stored %s', pg_temp.limit_json(current_limits), expected, pg_temp.limit_json(requested), confirmed, after) as example
from edit join edited using (id) where after is distinct from case when refusal is null then pg_temp.limit_json(requested)
  when has_row then pg_temp.limit_json(current_limits) end;
-- Fix: 7781c717 (#926)
select is((select format('%s edits, such as %s', count(*), min(example)) from (select * from wrong_edit union all
    select *, format('%s, page showed %s, asked for %s: %s', pg_temp.limit_json(current_limits), expected, pg_temp.limit_json(requested), coalesce(refusal, 'saved'))
    from edit join edited using (id) where not is_current and refusal is distinct from 'changed' or is_current and refusal = 'changed') wrong having count(*) > 0), null,
  'a retention edit is saved exactly as asked only if the editor saw the limits stored now; otherwise nothing changes');
select is((select format('%s edits, such as %s', count(*), min(format('%s to %s with confirmation %s: %s', pg_temp.limit_json(current_limits),
    pg_temp.limit_json(requested), coalesce(confirmed::text, 'missing'), coalesce(refusal, 'saved'))))
  from edit join edited using (id) where is_current and (refusal is not null) is distinct from (shortens and confirmed is not true) having count(*) > 0), null,
  'an edit that shortens any retention limit is refused unless it is confirmed, and no other current edit is');
select * from finish();
rollback;
