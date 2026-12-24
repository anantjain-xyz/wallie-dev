-- Migration: settle_answered_bot_turns_and_new_suite_identity
--
-- 1. `internal.recover_expired_bot_turns`: an expired turn whose final message
--    is already stored is settled as that message says: `succeeded`, or
--    `failed` with the notice's error code and text. It used to be queued
--    again (or canceled as superseded, or failed as `lease_expired` after its
--    third attempt). A queued turn takes in the member's next message, but the
--    next attempt only finishes what is stored, so that message was never
--    answered.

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
