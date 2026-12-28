-- Migration: linear_statuses_keep_action_after_rename
--
-- Status mappings name Linear statuses, so renaming a status in Linear took its
-- Wallie action away without a word: a renamed Done or Canceled no longer ended
-- sessions. Linear keeps a status's ID when it is renamed.
--
-- The reconciler now records each Linear status it sees on a linked session: its
-- ID, its current name, and the name that a status mapping matched last. A status
-- whose current name matches nothing follows that earlier name, read through the
-- current mappings. Workspace settings list the statuses that match nothing.

set lock_timeout = '5s';

create table public.linear_observed_statuses (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  linear_state_id text not null,
  status_name text,
  mapped_names text[] not null default '{}',
  observed_at timestamptz not null default now(),
  primary key (workspace_id, linear_state_id)
);

comment on table public.linear_observed_statuses is
  'Linear statuses seen on linked sessions, by their permanent Linear ID. Written by the reconciler.';
comment on column public.linear_observed_statuses.status_name is
  'The name Linear showed last. Null for a status known only from before this table existed.';
comment on column public.linear_observed_statuses.mapped_names is
  'The name a status mapping matched last. A status whose current name matches nothing follows it while the mappings give every name here the same action.';

alter table public.linear_observed_statuses enable row level security;
revoke all on table public.linear_observed_statuses from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.linear_observed_statuses to service_role;

-- A session that Done or Canceled ended is archived and not observed again, so
-- those statuses are taken from its receipt. The receipt holds the action, not
-- the name: record every name the action has now, which stops counting as soon as
-- one is removed. A receipt older than the workspace's routing may reflect
-- mappings that someone has changed since, so it proves nothing.
insert into public.linear_observed_statuses (workspace_id, linear_state_id, mapped_names, observed_at)
select distinct on (session.workspace_id, receipt.source_state_id)
  session.workspace_id, receipt.source_state_id,
  array(select jsonb_array_elements_text(config.status_mappings -> (receipt.routing_config ->> 'route'))),
  receipt.observed_at
from internal.session_linear_transition_receipts receipt
join public.sessions session on session.id = receipt.session_id
join public.workspace_linear_routing config on config.workspace_id = session.workspace_id
where receipt.source_state_id is not null
  and receipt.routing_config ->> 'route' in ('done', 'canceled')
  and receipt.observed_at >= config.updated_at
order by session.workspace_id, receipt.source_state_id, receipt.observed_at desc;
