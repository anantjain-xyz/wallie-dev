-- GitHub link flows: a link flow may start at `pick`, become a `choose` row
-- holding the server-computed installation list, and move to `authorize` once
-- one is chosen. Install flows keep their two phases, and the table stays
-- service-role only.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
grant usage on schema extensions to anon, authenticated, service_role;

select plan(22);
set local "request.jwt.claim.role" = 'service_role';

insert into auth.users (id, email) values
  ('ad130000-0000-4000-8000-000000000001', 'github-picker-a@example.test'),
  ('ad130000-0000-4000-8000-000000000002', 'github-picker-b@example.test');
insert into public.workspaces (id, slug, name) values
  ('ad130000-0000-4000-8000-000000000011', 'github-picker-a', 'GitHub picker A');

set local role service_role;

-- Inserts one flow row with the given kind, phase, installation and choices.
create function pg_temp.flow(
  p_state text, p_kind text, p_phase text, p_installation bigint, p_choices jsonb
) returns void language sql as $$
  insert into public.github_install_flows (
    state_hash, user_id, workspace_id, source, encrypted_code_verifier, expires_at,
    kind, phase, installation_id, installation_choices
  ) values (
    repeat(p_state, 64), 'ad130000-0000-4000-8000-000000000001',
    'ad130000-0000-4000-8000-000000000011', 'settings', 'encrypted-test-verifier',
    now() + interval '10 minutes', p_kind, p_phase, p_installation, p_choices
  )
$$;

select is(
  (select column_default from information_schema.columns
    where table_schema = 'public' and table_name = 'github_install_flows' and column_name = 'kind'),
  '''install''::text',
  'flows without a kind are install flows'
);
select ok(
  (select bool_and(convalidated) from pg_catalog.pg_constraint
    where conrelid = 'public.github_install_flows'::regclass and contype = 'c'),
  'every flow check is validated'
);

select lives_ok($$select pg_temp.flow('1', 'install', 'install', null, null)$$,
  'an install flow starts at install');
select lives_ok($$select pg_temp.flow('2', 'install', 'authorize', 71, null)$$,
  'an install flow reaches authorize with an installation');
select lives_ok($$select pg_temp.flow('3', 'link', 'authorize', 71, null)$$,
  'a link flow can start at authorize with a requested installation');
select lives_ok($$select pg_temp.flow('4', 'link', 'pick', null, null)$$,
  'a link flow can start at pick with nothing chosen');
select lives_ok(
  $$select pg_temp.flow('5', 'link', 'choose', null,
    '[{"id": 71, "login": "acme", "type": "Organization"}]')$$,
  'a choose row holds the installation choices');

select throws_ok($$select pg_temp.flow('6', 'install', 'pick', null, null)$$,
  '23514', null, 'install flows cannot pick');
select throws_ok(
  $$select pg_temp.flow('6', 'install', 'choose', null, '[{"id": 71}]')$$,
  '23514', null, 'install flows cannot choose');
select throws_ok($$select pg_temp.flow('6', 'link', 'install', null, null)$$,
  '23514', null, 'link flows never visit the GitHub install page');
select throws_ok($$select pg_temp.flow('6', 'other', 'authorize', 71, null)$$,
  '23514', null, 'the flow kind is allowlisted');
select throws_ok($$select pg_temp.flow('6', 'link', 'elsewhere', null, null)$$,
  '23514', null, 'the phase is allowlisted');
select throws_ok($$select pg_temp.flow('6', 'link', 'pick', 71, null)$$,
  '23514', null, 'a pick flow has not chosen an installation');
select throws_ok($$select pg_temp.flow('6', 'link', 'pick', null, '[{"id": 71}]')$$,
  '23514', null, 'a pick flow has no choices before OAuth');
select throws_ok($$select pg_temp.flow('6', 'link', 'choose', null, null)$$,
  '23514', null, 'a choose row needs its choices');
select throws_ok($$select pg_temp.flow('6', 'link', 'choose', 71, '[{"id": 71}]')$$,
  '23514', null, 'a choose row has not chosen yet');
select throws_ok($$select pg_temp.flow('6', 'link', 'choose', null, '[]')$$,
  '23514', null, 'a choose row offers at least one installation');
select throws_ok($$select pg_temp.flow('6', 'link', 'choose', null, '{"id": 71}')$$,
  '23514', null, 'choices are an array');
select throws_ok(
  $$select pg_temp.flow('6', 'link', 'choose', null,
    (select jsonb_agg(jsonb_build_object('id', n)) from generate_series(1, 101) n))$$,
  '23514', null, 'a choose row offers at most 100 installations');
select throws_ok($$select pg_temp.flow('6', 'link', 'authorize', 71, '[{"id": 71}]')$$,
  '23514', null, 'an authorize row no longer carries choices');

with chosen as (
  update public.github_install_flows
  set phase = 'authorize', installation_id = 71, installation_choices = null
  where state_hash = repeat('5', 64) and phase = 'choose'
  returning state_hash
)
select is(count(*), 1::bigint, 'choosing moves the choose row to authorize once') from chosen;

reset role;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'ad130000-0000-4000-8000-000000000001';
set local role authenticated;

select throws_ok(
  $$select installation_choices from public.github_install_flows$$,
  '42501', null, 'even the flow user cannot read the choices through the Data API'
);

select * from finish();
rollback;
