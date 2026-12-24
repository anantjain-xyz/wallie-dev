begin;
create extension if not exists pgtap with schema extensions;
select plan(2);

-- One workspace per default provider (or none saved) and per state of the three connections.
create temporary table workspace_case on commit drop as
select
  n,
  ('c0de1000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid as id,
  (array['vercel', 'e2b', 'daytona', null])[1 + n / 27] as default_provider,
  jsonb_build_object(
    'vercel', (array['connected', 'error', 'missing'])[1 + n % 3],
    'e2b', (array['connected', 'error', 'missing'])[1 + (n / 3) % 3],
    'daytona', (array['connected', 'error', 'missing'])[1 + (n / 9) % 3]
  ) as states
from generate_series(0, 107) n;

create function pg_temp.revision(n int, provider text) returns uuid
language sql immutable as $$ select md5(provider || ':' || n)::uuid $$;

insert into auth.users(id, email)
values ('c0de1000-0000-4000-8000-0000000fffff', 'codex-device-auth-invariants@example.test');
insert into public.workspaces(id, name, slug)
select id, 'Codex sign-in ' || n, 'codex-sign-in-invariants-' || n from workspace_case;
delete from public.workspace_sandbox_settings where workspace_id in (select id from workspace_case);
insert into public.workspace_sandbox_settings(workspace_id, active_provider)
select id, default_provider from workspace_case where default_provider is not null;
insert into public.workspace_vercel_sandbox_connections(
  workspace_id, encrypted_token, team_id, project_id, status, connection_revision)
select id, 'ciphertext', 'team', 'project', states->>'vercel', pg_temp.revision(n, 'vercel')
from workspace_case where states->>'vercel' <> 'missing';
insert into public.workspace_e2b_sandbox_connections(
  workspace_id, encrypted_api_key, status, connection_revision)
select id, 'ciphertext', states->>'e2b', pg_temp.revision(n, 'e2b')
from workspace_case where states->>'e2b' <> 'missing';
insert into public.workspace_daytona_sandbox_connections(
  workspace_id, encrypted_api_key, status, connection_revision)
select id, 'ciphertext', states->>'daytona', pg_temp.revision(n, 'daytona')
from workspace_case where states->>'daytona' <> 'missing';

create temporary table reservation on commit drop as
select
  c.n, c.default_provider, p.provider, c.states->>p.provider as state,
  md5('flow:' || p.provider || c.n)::uuid as flow_id,
  public.begin_codex_device_auth_flow(
    md5('flow:' || p.provider || c.n)::uuid,
    'c0de1000-0000-4000-8000-0000000fffff',
    c.id,
    p.provider,
    pg_temp.revision(c.n, p.provider),
    now() + interval '10 minutes'
  ) as answer
from workspace_case c cross join unnest(array['vercel', 'e2b', 'daytona']) p(provider);

-- Fix: 709a7ddf (#1256)
select is(
  (select coalesce(jsonb_agg(to_jsonb(r) - 'flow_id' order by r.n) filter (where r.rank <= 3), '[]')
   from (
     select *, row_number() over (order by n) as rank from reservation
     where answer <> case state when 'connected' then 'started' when 'error' then 'invalid' else 'missing' end
   ) r),
  '[]'::jsonb,
  'device sign-in can reserve every connected provider and no other, whatever the workspace default is'
);

-- Fix: 709a7ddf (#1256)
select is(
  (select count(*)::int from reservation r
   full join (
     select f.id, f.sandbox_provider from public.codex_device_auth_flows f
     where f.workspace_id in (select id from workspace_case)
       and f.status = 'starting' and f.sandbox_id = 'provisioning:' || f.id
   ) f on f.id = r.flow_id
   where (r.state = 'connected') is distinct from (f.id is not null)
     or (f.id is not null and f.sandbox_provider is distinct from r.provider)),
  0,
  'exactly the connected providers get a provisioning flow row of their own'
);

select * from finish();
rollback;
