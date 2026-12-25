-- Connector rows for one GitHub installation or Linear organization used by several workspaces, over
-- generated orders of configure, disconnect and suspend calls. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';
-- Compiling these many short queries costs far more than running them.
set local jit = off;

create function pg_temp.fixture_id(slot integer) returns uuid language sql immutable as $$
  select ('4c128000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, size integer) returns integer language sql immutable as $$
  select (('x' || substr(md5(seed), 1, 7))::bit(28)::integer % size)
$$;
-- Workspaces 1 to 3 share one tenant and workspaces 4 and 5 another.
create temp table tenant as
select n, pg_temp.fixture_id(100 + n) as workspace_id, pg_temp.fixture_id(200 + n) as user_id, null::uuid as factory_id,
  case when n <= 3 then 1 else 2 end as shared, pg_temp.fixture_id(300 + n) as secret_id
from generate_series(1, 5) n;
insert into auth.users(id, email) select user_id, 'shared-connector-' || n || '@example.test' from tenant;
insert into public.workspaces(id, name, slug) select workspace_id, 'Shared connector ' || n, 'shared-connector-walk-' || n from tenant;
insert into public.workspace_members(workspace_id, user_id, kind, role) select workspace_id, user_id, 'human', 'owner' from tenant;
update tenant set factory_id = factory.id from public.factories factory
where factory.workspace_id = tenant.workspace_id and factory.slug = 'default';
insert into public.github_installations(workspace_id, installation_id, installation_url, app_id, target_type, target_name, permissions)
select workspace_id, 9912800000 + shared, 'https://github.com/settings/installations/' || 9912800000 + shared, 1, 'Organization',
  'shared-org', '{}' from tenant;
insert into public.workspace_secrets(id, workspace_id, key, encrypted_value)
select secret_id, workspace_id, 'LINEAR_API_KEY', 'v2.AAAAAAAAAAAAAAAA.QQ.AAAAAAAAAAAAAAAAAAAAAA' from tenant;

create temp table step_taken(provider text, walk integer, step integer, workspace integer, action text, admin_key boolean,
  held_elsewhere boolean, suspended boolean, expected text, actual text, message text, others_changed boolean);
do $$
declare target tenant; provider text; action text; admin_key boolean; before_others jsonb; after_others jsonb; outcome step_taken;
  current internal.connector_installations; next_generation bigint; connector uuid;
begin
  foreach provider in array array['github', 'linear'] loop
    for walk in 1..15 loop
      delete from internal.connector_installations where workspace_id in (select workspace_id from tenant);
      update public.github_installations set suspended = false where workspace_id in (select workspace_id from tenant);
      for step in 1..12 loop
        select * into strict target from tenant where n = 1 + pg_temp.pick(provider || walk || ':' || step, 5);
        action := (case provider when 'github' then array['configure', 'configure', 'configure', 'disconnect', 'suspend']
          else array['configure', 'configure', 'configure', 'configure', 'disconnect'] end)[1 + pg_temp.pick('action' || provider || walk || ':' || step, 5)];
        admin_key := provider = 'linear' and pg_temp.pick('admin' || walk || ':' || step, 2) = 0;
        outcome := null;
        current := null;
        select * into current from internal.connector_installations row where row.workspace_id = target.workspace_id;
        select jsonb_agg(to_jsonb(row) order by row.id) into before_others from internal.connector_installations row where row.workspace_id <> target.workspace_id;
        select exists(select 1 from internal.connector_installations row join tenant holder using (workspace_id)
          where holder.shared = target.shared and holder.n <> target.n) into outcome.held_elsewhere;
        select suspended into strict outcome.suspended from public.github_installations where workspace_id = target.workspace_id;
        if action = 'suspend' then
          update public.github_installations set suspended = not suspended where workspace_id = target.workspace_id;
          continue;
        elsif action = 'disconnect' then
          continue when current.id is null;
          outcome.expected := (current.generation + (current.disconnected_at is null)::integer)::text;
        elsif provider = 'github' then
          outcome.expected := case when outcome.suspended then 'P0002' else (coalesce(current.generation, 0) + 1)::text end;
        else
          outcome.expected := case when outcome.held_elsewhere and not admin_key then 'PT403' else (coalesce(current.generation, 0) + 1)::text end;
        end if;
        begin
          if action = 'disconnect' then
            next_generation := public.disconnect_connector_installation(target.workspace_id, target.factory_id, target.user_id, current.id, current.generation);
          elsif provider = 'github' then
            select configured.generation into strict next_generation from public.configure_connector_installation(target.workspace_id, target.factory_id,
              target.user_id, 'github', (9912900000 + target.shared)::text, (9912800000 + target.shared)::text, coalesce(current.generation, 0)) configured;
          else
            select configured.generation into strict next_generation from public.configure_connector_installation(target.workspace_id, target.factory_id,
              target.user_id, 'linear', pg_temp.fixture_id(400 + target.shared)::text, pg_temp.fixture_id(400 + target.shared)::text,
              coalesce(current.generation, 0), p_linear_secret_id => target.secret_id, p_linear_material_revision => 1, p_linear_admin_verified => admin_key) configured;
          end if;
          outcome.actual := next_generation::text;
        exception when others then
          outcome.actual := sqlstate;
          outcome.message := sqlerrm;
        end;
        select jsonb_agg(to_jsonb(row) order by row.id) into after_others from internal.connector_installations row where row.workspace_id <> target.workspace_id;
        insert into step_taken values (provider, walk, step, target.n, action, admin_key, outcome.held_elsewhere, outcome.suspended,
          outcome.expected, outcome.actual, outcome.message, before_others is distinct from after_others);
      end loop;
    end loop;
  end loop;
end;
$$;

select ok((select count(*) filter (where provider = 'github' and held_elsewhere and expected <> 'P0002') > 20
    and count(*) filter (where provider = 'linear' and expected = 'PT403') > 20
    and count(*) filter (where provider = 'linear' and held_elsewhere and admin_key) > 20
    and count(*) filter (where action = 'disconnect') > 20 from step_taken),
  'the walks reach shared, refused, administrator and disconnect steps');
-- Fix: 0fff4256 (#1280)
select is_empty($$
  select walk, step, workspace, action, held_elsewhere, suspended, expected, actual, message from step_taken
  where provider = 'github' and (actual is distinct from expected or others_changed)
$$, 'a workspace configures the GitHub connector whenever its own link is unsuspended, and no step changes another workspace''s row');
-- Fix: 53236135 (#1282)
select is_empty($$
  select walk, step, workspace, action, admin_key, held_elsewhere, expected, actual, message from step_taken
  where provider = 'linear' and (actual is distinct from expected or others_changed)
$$, 'a workspace configures a Linear organization unless another workspace has a row for it and its key is not an administrator''s');

select * from finish();
rollback;
