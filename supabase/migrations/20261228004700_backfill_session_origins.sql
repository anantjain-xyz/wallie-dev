-- Migration: backfill_session_origins
--
-- 20261228004600_name_every_session_origin widened the source checks as NOT
-- VALID. Validate them in their own transaction, then name the origin of the
-- sessions created before it. Validation and the inserts leave session
-- creation running.

set lock_timeout = '5s';

alter table internal.factory_request_attribution
  validate constraint factory_request_attribution_source_check;
alter table internal.factory_request_attribution
  validate constraint factory_request_attribution_check;

-- Settled Slack events are pruned. A member's create receipt without a browser
-- request can only come from a connector, and Linear and GitHub admissions are
-- kept, so a remaining one whose session has a Slack thread started there.
insert into internal.factory_request_attribution (
  session_id, workspace_id, factory_id, source, creation_receipt_id, command_admission_id
)
select receipt.session_id, receipt.workspace_id, receipt.factory_id, origin.source, receipt.id,
  case when origin.source in ('api', 'mcp') then receipt.admission_id end
from (
  select distinct on (creation.session_id) creation.*
  from internal.session_mutation_receipts creation
  where creation.operation = 'create' and not exists (
    select 1 from internal.factory_request_attribution known where known.session_id = creation.session_id
  )
  order by creation.session_id, creation.created_at, creation.id
) receipt
cross join lateral (
  select coalesce(
    internal.factory_creation_receipt_source(receipt::internal.session_mutation_receipts),
    case when receipt.actor_member_id is not null and exists (
      select 1 from public.session_conversation_sources source
      where (source.session_id, source.provider) = (receipt.session_id, 'slack')
    ) then 'slack' end
  ) as source
) origin
where origin.source is not null
on conflict (session_id) do nothing;
