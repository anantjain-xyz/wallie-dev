-- Migration: restore_processed_github_comment_times
--
-- Comment receipts written before 20261228055600 hold only a hash of their
-- input, so the connector history cannot place them.
--
-- A comment that a busy lock delayed still has its retry row, with the time it
-- first arrived. The receipt takes that, so the comment keeps its place in the
-- history after the row is purged. For the others, the message a comment added to
-- its session holds the same input. Where the recomputed hash is equal, this
-- copies the message's time and its issue or pull request to the receipt.
--
-- Other old receipts stay out of the history: the session keeps no complete
-- input or arrival time for deleted, stale and shortened comments.
--
-- This is a separate file because the previous one locks the table that webhooks
-- write. Here only the old receipts are locked.

set lock_timeout = '5s';
-- The stored hash was computed over a UTC timestamp.
set local timezone = 'UTC';

update internal.github_connector_comment_deliveries receipt set
  recorded_at = retried.recorded_at, source_kind = retried.source_kind, source_number = retried.source_number
from internal.github_connector_comment_retries retried
where receipt.recorded_at is null
  and (retried.resource_id, retried.delivery_id) = (receipt.resource_id, receipt.delivery_id);

with comments as (
  select admission.resource_id, admission.source_kind, admission.source_number, message.created_at,
    coalesce(identity.issue_id, admission.source_id) as issue_id, message.external_actor_id, message.body_md,
    regexp_match(message.external_message_id, '^github-comment:([0-9]+):(created|edited):([0-9.]+)$') as version
  from internal.github_connector_work_deliveries admission
  join public.session_conversation_sources source
    on (source.session_id, source.provider, source.source_namespace, source.external_thread_id) =
      (admission.session_id, 'github', admission.resource_id::text,
        admission.source_kind || ':' || admission.source_id::text)
  join public.session_conversation_messages message
    on (message.session_id, message.source_id) = (source.session_id, source.id) and not message.body_truncated
  left join internal.github_connector_pr_issue_ids identity on admission.source_kind = 'pull_request'
    and (identity.resource_id, identity.pull_request_id) = (admission.resource_id, admission.source_id)
  where admission.disposition = 'admitted'
), hashed as (
  -- The input of internal.validate_github_connector_comment.
  select comments.resource_id, comments.source_kind, comments.source_number, comments.created_at,
    encode(sha256(convert_to(jsonb_build_array(comments.version[2], comments.source_kind, comments.source_number,
      comments.issue_id, comments.version[1]::bigint, comments.external_actor_id::bigint,
      to_timestamp(comments.version[3]::double precision),
      case comments.version[2] when 'edited' then substr(comments.body_md, length(E'GitHub comment edited:\n\n') + 1)
        else comments.body_md end)::text, 'UTF8')), 'hex') as input_hash
  from comments where comments.version is not null
)
update internal.github_connector_comment_deliveries receipt set
  recorded_at = hashed.created_at, source_kind = hashed.source_kind, source_number = hashed.source_number
from hashed
where receipt.recorded_at is null and receipt.result = 'appended'
  and (receipt.resource_id, receipt.input_hash) = (hashed.resource_id, hashed.input_hash);
