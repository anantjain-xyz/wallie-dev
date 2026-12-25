-- Whose personal agent credential a session may use: every credential reader, against every kind
-- of member it can be asked about. The ciphertexts are inert text. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.sci_id(kind integer, slot integer) returns uuid language sql immutable as $$
  select ('21de1508-000' || kind || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
insert into public.workspaces(id, slug, name)
select pg_temp.sci_id(2, slot), 'session-credentials-' || slot, 'Session credentials' from generate_series(1, 2) slot;

-- Each person is active or not in each of the two workspaces, and has credentials or none.
create temp table person as
select row_number() over ()::integer as slot, active_in_first, active_in_second, connected
from unnest(array[true, false]) active_in_first, unnest(array[true, false]) active_in_second, unnest(array[true, false]) connected;
insert into auth.users(id, email) select pg_temp.sci_id(1, slot), 'session-credentials-' || slot || '@example.test' from person;
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active)
select pg_temp.sci_id(3, slot * 10 + workspace), pg_temp.sci_id(2, workspace), pg_temp.sci_id(1, slot), 'human', 'member',
  case workspace when 1 then active_in_first else active_in_second end
from person cross join generate_series(1, 2) workspace;
insert into public.workspace_members(id, workspace_id, kind, role, username)
select pg_temp.sci_id(3, slot), pg_temp.sci_id(2, slot), 'system', 'agent', 'wallie' from generate_series(1, 2) slot;
insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential)
select pg_temp.sci_id(1, slot), 'platform_api_key', 'codex ' || slot from person where connected;
insert into public.user_claude_code_credentials(user_id, encrypted_api_key)
select pg_temp.sci_id(1, slot), 'claude ' || slot from person where connected;
insert into public.user_cursor_credentials(user_id, encrypted_api_key, api_key_expires_at)
select pg_temp.sci_id(1, slot), 'cursor ' || slot, now() + interval '1 day' from person where connected;
insert into public.user_opencode_credentials(user_id, encrypted_api_key)
select pg_temp.sci_id(1, slot), 'zen ' || slot from person where connected;
insert into public.user_opencode_provider_credentials(user_id, provider_id, encrypted_api_key)
select pg_temp.sci_id(1, slot), 'openrouter', 'router ' || slot from person where connected;

create temp table answer as
select reader.name as reader, member.id as member_id, asked.workspace_id as asked_workspace, member.workspace_id, member.user_id,
  member.is_active, member.kind::text, person.connected,
  case reader.name
    when 'codex' then (select user_id || ' ' || encrypted_credential from public.load_session_codex_credential(member.id, asked.workspace_id))
    when 'codex, expected user' then (select user_id || ' ' || encrypted_credential from public.load_session_codex_credential(member.id, asked.workspace_id, member.user_id))
    when 'claude' then (select user_id || ' ' || encrypted_api_key from public.load_session_claude_code_credential(member.id, asked.workspace_id))
    when 'cursor' then (select user_id || ' ' || encrypted_api_key from public.load_session_cursor_credential(member.id, asked.workspace_id))
    when 'zen' then (select user_id || ' ' || encrypted_api_key from public.load_session_opencode_credentials(member.id, asked.workspace_id, 'opencode'))
    else (select user_id || ' ' || encrypted_api_key from public.load_session_opencode_credentials(member.id, asked.workspace_id, 'openrouter'))
  end as loaded,
  split_part(reader.name, ',', 1) || ' ' || person.slot as own_ciphertext
from unnest(array['codex', 'codex, expected user', 'claude', 'cursor', 'zen', 'router']) reader(name)
cross join public.workspace_members member
left join person on member.user_id = pg_temp.sci_id(1, person.slot)
cross join (select pg_temp.sci_id(2, slot) from generate_series(1, 2) slot) asked(workspace_id)
where member.workspace_id in (pg_temp.sci_id(2, 1), pg_temp.sci_id(2, 2));

-- Fix: 21de1508 (#534)
select is_empty($$
  select reader, kind, is_active, workspace_id = asked_workspace as same_workspace, connected, loaded from answer
  where loaded is distinct from case
    when kind = 'human' and is_active and workspace_id = asked_workspace and connected then user_id || ' ' || own_ciphertext end
$$, 'a session loads a personal credential exactly when its owner is an active human member of its own workspace');
select ok((select bool_and(loads and refuses and has_system) from (
    select bool_or(loaded is not null) as loads, bool_or(loaded is null and connected) as refuses, bool_or(kind = 'system') as has_system
    from answer group by reader) readers),
  'every reader was asked about members it must serve, members it must refuse, and a system member');

select * from finish();
rollback;
