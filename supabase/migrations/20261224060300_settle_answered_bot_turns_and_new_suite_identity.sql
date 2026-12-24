-- Migration: settle_answered_bot_turns_and_new_suite_identity
--
-- 1. `internal.recover_expired_bot_turns`: an expired turn whose final message
--    is already stored is settled as that message says: `succeeded`, or
--    `failed` with the notice's error code and text. It used to be queued
--    again (or canceled as superseded, or failed as `lease_expired` after its
--    third attempt). A queued turn takes in the member's next message, but the
--    next attempt only finishes what is stored, so that message was never
--    answered.
-- 2. `public.curate_factory_benchmark_suite` and
--    `public.save_factory_benchmark_suite_revision` take `p_new_suite_id`, the
--    caller's id for a suite it creates. A repeat of the same create returns
--    the suite's first revision instead of creating a second suite; the same
--    id with other input is PT409. Without it a create works as before. Both
--    functions are dropped first: a defaulted overload would make existing
--    calls ambiguous.

set lock_timeout = '5s';

create or replace function internal.recover_expired_bot_turns(p_limit integer)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  candidate record;
  turn public.bot_turns;
  terminal record;
  recovered integer := 0;
begin
  for candidate in
    select expired.id, expired.bot_id, expired.workspace_id from public.bot_turns expired
    where expired.status = 'running' and expired.lease_expires_at <= clock_timestamp()
    order by expired.lease_expires_at, expired.id
    limit greatest(1, least(coalesce(p_limit, 32), 100))
  loop
    perform 1 from public.bots bot where bot.id = candidate.bot_id for no key update skip locked;
    if not found then continue; end if;
    select expired.* into turn from public.bot_turns expired
    where expired.id = candidate.id and expired.status = 'running'
      and expired.lease_expires_at <= clock_timestamp()
    for update skip locked;
    if not found then continue; end if;

    select message.body_md, message.payload->>'error_code' as error_code into terminal
    from public.bot_messages message
    where message.turn_id = turn.id and message.author in ('bot', 'system')
      and message.payload @> '{"final": true}'::jsonb
    order by message.sequence limit 1;
    if found then
      -- The outcome is stored: settle the turn as the runner would have. Queued
      -- again, it would take in new member messages it never reads. Its usage
      -- stays null, which means it was not recorded.
      if terminal.error_code ~ '^[a-z][a-z0-9_]{0,63}$' then
        update public.bot_turns set status = 'failed', finished_at = clock_timestamp(),
          error_code = terminal.error_code, error_detail = left(nullif(terminal.body_md, ''), 2000)
        where id = turn.id;
      else
        update public.bot_turns set status = 'succeeded', finished_at = clock_timestamp() where id = turn.id;
      end if;
    elsif turn.attempt_count >= 3 then
      update public.bot_turns set status = 'failed', finished_at = clock_timestamp(), error_code = 'lease_expired',
        error_detail = 'The turn stopped responding on each of its 3 attempts and was not retried.'
      where id = turn.id;
    elsif turn.brief_of_message_id is null and exists (
      select 1 from public.bot_turns queued
      where queued.bot_id = turn.bot_id and queued.status = 'queued' and queued.brief_of_message_id is null
    ) then
      update public.bot_turns set status = 'canceled', finished_at = clock_timestamp(), error_code = 'superseded',
        error_detail = 'The turn stopped responding; the bot''s next queued turn picks up its messages.'
      where id = turn.id;
    else
      -- SHARE conflicts with the deletion fence, so the requeue below cannot
      -- race a deletion request.
      perform 1 from public.workspaces workspace
      where workspace.id = turn.workspace_id and workspace.deletion_requested_at is null for share;
      if found then
        update public.bot_turns set status = 'queued', attempt_id = null, lease_id = null,
          lease_expires_at = null, deadline_at = null
        where id = turn.id;
      else
        update public.bot_turns set status = 'canceled', finished_at = clock_timestamp(),
          error_code = 'workspace_deleting', error_detail = 'The workspace is being deleted.'
        where id = turn.id;
      end if;
    end if;
    recovered := recovered + 1;
  end loop;
  return recovered;
end;
$$;

-- Recreated below, in the same transaction, with one more defaulted argument, so
-- existing calls keep working.
-- squawk-ignore ban-drop-function
drop function public.curate_factory_benchmark_suite(uuid, uuid, uuid, text, text, uuid, uuid, uuid[], text[], uuid[], boolean, boolean);
-- Recreated below in the same way.
-- squawk-ignore ban-drop-function
drop function public.save_factory_benchmark_suite_revision(uuid, uuid, uuid, text, text, uuid, uuid, uuid[], text[]);

create function public.save_factory_benchmark_suite_revision(
  p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_name text, p_purpose text,
  p_suite_id uuid default null, p_expected_revision_id uuid default null,
  p_task_revision_ids uuid[] default null, p_selection_tags text[] default null,
  p_new_suite_id uuid default null
)
returns public.factory_benchmark_suite_revisions
language plpgsql
security definer
set search_path = ''
as $$
declare
  suite_id uuid := p_suite_id;
  current_revision public.factory_benchmark_suite_revisions;
  result public.factory_benchmark_suite_revisions;
  selection_tags text[];
  matched_count integer;
  distinct_tasks integer;
begin
  perform internal.assert_checkpoint_publication_service();
  -- The manager check locks the factory for both task and suite writes.
  perform internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  perform internal.assert_factory_accepts_work(p_workspace_id, p_factory_id);

  if p_new_suite_id is not null and p_suite_id is not null then
    raise exception 'A new suite identity cannot be combined with an existing suite.' using errcode = '22023';
  end if;
  if (p_selection_tags is null) = (p_task_revision_ids is null) then
    raise exception 'Select benchmark tasks by revision IDs or by tags.' using errcode = '22023';
  end if;
  if p_selection_tags is not null then
    selection_tags := internal.normalize_factory_benchmark_tags(p_selection_tags);
    if cardinality(selection_tags) = 0 then
      raise exception 'Tag selection requires at least one tag.' using errcode = '22023';
    end if;
  else
    if array_ndims(p_task_revision_ids) > 1 then
      raise exception 'Provide a list of task revision IDs.' using errcode = '22023';
    end if;
    select count(*), count(distinct revision.task_id) into matched_count, distinct_tasks
    from unnest(p_task_revision_ids) as selected(revision_id)
    join public.factory_benchmark_task_revisions revision
      on (revision.workspace_id, revision.factory_id, revision.id) = (p_workspace_id, p_factory_id, selected.revision_id);
    if matched_count <> cardinality(p_task_revision_ids) then
      raise exception 'A benchmark task revision is unavailable in this factory.' using errcode = 'PT422';
    end if;
    if matched_count <> distinct_tasks then
      raise exception 'A suite revision may include a benchmark task only once.' using errcode = '22023';
    end if;
  end if;

  if p_suite_id is null then
    if p_expected_revision_id is not null then
      raise exception 'A new benchmark suite has no base revision.' using errcode = '22023';
    end if;
    insert into public.factory_benchmark_suites(id, workspace_id, factory_id, created_by)
    values (coalesce(p_new_suite_id, gen_random_uuid()), p_workspace_id, p_factory_id, p_actor_user_id)
    on conflict (id) do nothing returning id into suite_id;
    if not found then
      raise exception 'The new benchmark suite identity is already in use.' using errcode = 'PT409';
    end if;
  else
    select * into current_revision from public.factory_benchmark_suite_revisions revision
    where (revision.workspace_id, revision.factory_id, revision.suite_id) = (p_workspace_id, p_factory_id, p_suite_id)
    order by revision.revision_number desc limit 1;
    if not found then
      raise exception 'Benchmark suite is unavailable in this factory.' using errcode = 'P0002';
    end if;
    if p_expected_revision_id is distinct from current_revision.id then
      raise exception 'The benchmark suite changed. Reload its revision before saving.' using errcode = 'PT409';
    end if;
  end if;

  insert into public.factory_benchmark_suite_revisions(
    workspace_id, factory_id, suite_id, revision_number, name, purpose, selection_tags, created_by
  ) values (
    p_workspace_id, p_factory_id, suite_id, coalesce(current_revision.revision_number, 0) + 1,
    btrim(p_name), p_purpose, selection_tags, p_actor_user_id
  ) returning * into result;

  if p_task_revision_ids is not null then
    insert into public.factory_benchmark_suite_members(workspace_id, factory_id, suite_revision_id, task_id, task_revision_id)
    select p_workspace_id, p_factory_id, result.id, revision.task_id, revision.id
    from public.factory_benchmark_task_revisions revision
    where (revision.workspace_id, revision.factory_id) = (p_workspace_id, p_factory_id)
      and revision.id = any(p_task_revision_ids);
  else
    insert into public.factory_benchmark_suite_members(workspace_id, factory_id, suite_revision_id, task_id, task_revision_id)
    select p_workspace_id, p_factory_id, result.id, task.id, latest.id
    from public.factory_benchmark_tasks task
    cross join lateral (
      select revision.id, revision.tags from public.factory_benchmark_task_revisions revision
      where revision.task_id = task.id order by revision.revision_number desc limit 1
    ) latest
    where (task.workspace_id, task.factory_id) = (p_workspace_id, p_factory_id)
      and latest.tags @> selection_tags;
  end if;
  return result;
end;
$$;

revoke all on function public.save_factory_benchmark_suite_revision(uuid, uuid, uuid, text, text, uuid, uuid, uuid[], text[], uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.save_factory_benchmark_suite_revision(uuid, uuid, uuid, text, text, uuid, uuid, uuid[], text[], uuid)
  to service_role;

create function public.curate_factory_benchmark_suite(
  p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_name text, p_purpose text,
  p_suite_id uuid default null, p_expected_revision_id uuid default null,
  p_task_revision_ids uuid[] default null, p_selection_tags text[] default null,
  p_preview_task_revision_ids uuid[] default null, p_allow_empty boolean default false, p_preserve_selection boolean default false,
  p_new_suite_id uuid default null
)
returns public.factory_benchmark_suite_revisions
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_revision public.factory_benchmark_suite_revisions;
  result public.factory_benchmark_suite_revisions;
  matching_ids uuid[];
begin
  perform internal.assert_checkpoint_publication_service();
  perform internal.assert_factory_manager(p_workspace_id, p_factory_id, p_actor_user_id);
  perform internal.assert_factory_accepts_work(p_workspace_id, p_factory_id);

  if p_new_suite_id is not null and p_suite_id is not null then
    raise exception 'A new suite identity cannot be combined with an existing suite.' using errcode = '22023';
  end if;
  if p_new_suite_id is not null then
    -- The manager check above holds the factory lock, so a repeat of a create
    -- waits for the first and finds its suite here. Checked before the preview
    -- and empty-suite checks: the save already landed, whatever changed since.
    select * into current_revision from public.factory_benchmark_suite_revisions revision
    where (revision.workspace_id, revision.factory_id, revision.suite_id)
      = (p_workspace_id, p_factory_id, p_new_suite_id) and revision.revision_number = 1;
    if found then
      matching_ids := array(
        select member.task_revision_id from public.factory_benchmark_suite_members member
        where member.suite_revision_id = current_revision.id order by member.task_revision_id
      );
      if p_preserve_selection
        or (current_revision.name, current_revision.purpose) is distinct from (btrim(p_name), p_purpose)
        or current_revision.selection_tags is distinct from
          (case when p_selection_tags is not null then internal.normalize_factory_benchmark_tags(p_selection_tags) end)
        or (p_selection_tags is null) = (p_task_revision_ids is null)
        or (coalesce(p_task_revision_ids, p_preview_task_revision_ids) is not null
          and matching_ids is distinct from array(
            select id from unnest(coalesce(p_task_revision_ids, p_preview_task_revision_ids)) as selected(id) order by id
          )) then
        raise exception 'The new benchmark suite identity is already in use.' using errcode = 'PT409';
      end if;
      return current_revision;
    end if;
  end if;

  if p_preserve_selection then
    if p_suite_id is null or p_task_revision_ids is not null or p_selection_tags is not null
      or p_preview_task_revision_ids is not null then
      raise exception 'Preserving selection requires an existing suite.' using errcode = '22023';
    end if;

    select * into current_revision from public.factory_benchmark_suite_revisions revision
    where (revision.workspace_id, revision.factory_id, revision.suite_id)
      = (p_workspace_id, p_factory_id, p_suite_id)
    order by revision.revision_number desc limit 1;
    if not found then
      raise exception 'Benchmark suite is unavailable in this factory.' using errcode = 'P0002';
    end if;
    if p_expected_revision_id is distinct from current_revision.id then
      raise exception 'The benchmark suite changed.' using errcode = 'PT409';
    end if;

    insert into public.factory_benchmark_suite_revisions(
      workspace_id, factory_id, suite_id, revision_number, name, purpose, selection_tags, created_by
    ) values (
      p_workspace_id, p_factory_id, p_suite_id, current_revision.revision_number + 1,
      btrim(p_name), p_purpose, current_revision.selection_tags, p_actor_user_id
    ) returning * into result;

    insert into public.factory_benchmark_suite_members(
      workspace_id, factory_id, suite_revision_id, task_id, task_revision_id
    )
    select p_workspace_id, p_factory_id, result.id, member.task_id, member.task_revision_id
    from public.factory_benchmark_suite_members member
    where (member.workspace_id, member.factory_id, member.suite_revision_id)
      = (p_workspace_id, p_factory_id, current_revision.id);
    return result;
  end if;

  if p_selection_tags is not null then
    matching_ids := array(
      select latest.id from public.factory_benchmark_tasks task
      cross join lateral (
        select revision.id, revision.tags from public.factory_benchmark_task_revisions revision
        where revision.task_id = task.id order by revision.revision_number desc limit 1
      ) latest
      where (task.workspace_id, task.factory_id) = (p_workspace_id, p_factory_id)
        and latest.tags @> internal.normalize_factory_benchmark_tags(p_selection_tags)
      order by latest.id
    );
    if p_preview_task_revision_ids is not null and matching_ids is distinct from
      array(select id from unnest(p_preview_task_revision_ids) as preview(id) order by id) then
      raise exception 'The matching task revisions changed.' using errcode = 'PT412';
    end if;
  else
    matching_ids := p_task_revision_ids;
  end if;

  if cardinality(matching_ids) = 0 and p_allow_empty is not true then
    raise exception 'Saving an empty benchmark suite requires confirmation.' using errcode = 'PT428';
  end if;
  return public.save_factory_benchmark_suite_revision(
    p_workspace_id, p_factory_id, p_actor_user_id, p_name, p_purpose,
    p_suite_id, p_expected_revision_id, p_task_revision_ids, p_selection_tags, p_new_suite_id
  );
end;
$$;

revoke all on function public.curate_factory_benchmark_suite(uuid, uuid, uuid, text, text, uuid, uuid, uuid[], text[], uuid[], boolean, boolean, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.curate_factory_benchmark_suite(uuid, uuid, uuid, text, text, uuid, uuid, uuid[], text[], uuid[], boolean, boolean, uuid)
  to service_role;
