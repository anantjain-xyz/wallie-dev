-- Migration: bot_reply_stream
--
-- The bot reply stream (docs/architecture/bots.md, "Reply stream"). While a
-- bot writes its answer, the worker broadcasts the text so far on the private
-- Realtime topic `bot:<bot id>` through Realtime's HTTP broadcast endpoint
-- with the service role. Those broadcasts are not stored; the answer the
-- thread keeps is still the `bot_messages` row the turn appends at the end.
--
-- Private channels are authorized by row level security on
-- `realtime.messages`: a `select` policy lets a client receive on a topic, an
-- `insert` policy lets it send. This adds one `select` policy and nothing
-- else:
--
-- * Broadcast only, for `authenticated`.
-- * Only a topic that is exactly `bot:` and a lowercase UUID, and only when
--   `internal.can_access_bot` holds for that bot: the active human member who
--   owns it, the same rule as the thread itself. Workspace owners, admins and
--   other members get nothing, as with `bot_messages`.
-- * Any other topic reads no bot id (the cast is guarded, so a malformed
--   topic is denied, not an error).
-- * Only rows of the topic being authorized (`realtime.topic()`, which
--   Realtime sets for the check), so being allowed on one bot's topic never
--   shows another topic's rows.
--
-- There is no insert policy: no browser can send on a bot's topic. The
-- service role bypasses row level security, which is how the worker sends.

set lock_timeout = '5s';

create policy bot_owner_receives_reply_stream
  on realtime.messages
  as permissive
  for select
  to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and realtime.messages.topic = (select realtime.topic())
    and (
      select internal.can_access_bot(
        case
          when realtime.topic() ~ '^bot:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            then substr(realtime.topic(), 5)::uuid
        end
      )
    )
  );

comment on policy bot_owner_receives_reply_stream on realtime.messages is
  'A bot''s owner (internal.can_access_bot) may receive broadcasts on the private topic bot:<bot id>. No insert policy: browsers cannot send there.';
