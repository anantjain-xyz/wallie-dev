-- How a member is named where other members see their work, over every combination of a missing,
-- blank and present full name, username and email. An artifact review comment's author label
-- also reaches agent prompts, so it never holds an email.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.label_id(kind integer, slot integer) returns uuid language sql immutable as $$
  select ('100a000' || kind || '-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create temp table person as
select row_number() over ()::integer as slot, full_name, username, email,
  coalesce(nullif(btrim(full_name), ''), nullif(btrim(username), ''), nullif(btrim(email), '')) as expected
from unnest(array[null, '', '  ', ' Ada Lovelace ']) full_name, unnest(array[null, '', '  ', 'ada']) username,
  unnest(array[null, '', '  ', 'ada@example.test']) email;
-- A username is unique in a workspace, so each person has their own.
insert into public.workspaces(id, slug, name)
select pg_temp.label_id(1, slot), 'member-label-' || slot, 'Member labels' from person;
insert into auth.users(id, email) select pg_temp.label_id(2, slot), 'member-label-' || slot || '@example.test' from person;
insert into public.workspace_members(id, workspace_id, user_id, kind, role, full_name, username, email)
select pg_temp.label_id(3, slot), pg_temp.label_id(1, slot), pg_temp.label_id(2, slot), 'human', 'member', full_name, username, email
from person;

select is_empty($$
  select person.*, internal.artifact_review_author_label(member) as label
  from person join public.workspace_members member on member.id = pg_temp.label_id(3, slot)
  where internal.artifact_review_author_label(member) is distinct from
    case when expected = 'ada@example.test' then 'Workspace member' else coalesce(expected, 'Workspace member') end
$$, 'an artifact review comment names its author by full name, then username, and never by email, because agents read it');
select is_empty($$
  select person.*, event->>'actorName' as label
  from person cross join lateral internal.project_factory_improvement_review_event(jsonb_populate_record(
    null::internal.factory_improvement_review_events,
    jsonb_build_object('workspace_id', pg_temp.label_id(1, slot), 'actor_member_id', pg_temp.label_id(3, slot)))) event
  where event->>'actorName' is distinct from expected
$$, 'an improvement review event names its actor by full name, then username, then email');

insert into public.bots(id, workspace_id, owner_member_id, name, is_default)
select pg_temp.label_id(4, slot), pg_temp.label_id(1, slot), pg_temp.label_id(3, slot), 'Bot', false from person;
-- The spend view reads only the bot and the call, so the calls stand without their turns.
set local session_replication_role = replica;
insert into public.bot_model_calls(bot_id, workspace_id, turn_id, attempt_id, lease_id, step)
select pg_temp.label_id(4, slot), pg_temp.label_id(1, slot), pg_temp.label_id(5, slot), pg_temp.label_id(6, slot), pg_temp.label_id(7, slot), 0
from person;
set local session_replication_role = origin;
select is_empty($$
  select person.*, entry->>'name' as label
  from person cross join lateral jsonb_array_elements(
    internal.workspace_bot_spend_window(pg_temp.label_id(1, slot), '24h', now() - interval '1 day')->'members') entry
  where entry->>'name' is distinct from expected
$$, 'the bot spend table names a member by full name, then username, then email');
select is((select count(*) from person where jsonb_array_length(
    internal.workspace_bot_spend_window(pg_temp.label_id(1, slot), '24h', now() - interval '1 day')->'members') = 1), 64::bigint,
  'every person appears in the spend table of their workspace');

select * from finish();
rollback;
