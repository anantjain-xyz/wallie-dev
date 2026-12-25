-- Who may restart which session, over every kind of member and source. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

insert into public.factories(id, workspace_id, name, slug, is_default) values (pg_temp.fx(50), pg_temp.fx(2), 'Other', 'other', false);
insert into public.workspaces(id, slug, name) values (pg_temp.fx(51), 'restart-invariants-foreign', 'Foreign');
insert into public.pipelines(id, workspace_id, factory_id, name) values (pg_temp.fx(52), pg_temp.fx(2), pg_temp.fx(50), 'Other');
insert into public.pipelines(id, workspace_id, factory_id, name)
select pg_temp.fx(53), workspace_id, id, 'Foreign' from public.factories where workspace_id = pg_temp.fx(51) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
values (pg_temp.fx(54), pg_temp.fx(52), pg_temp.fx(2), 1, 'other', 'Other', 'Prompt'),
  (pg_temp.fx(55), pg_temp.fx(53), pg_temp.fx(51), 1, 'foreign', 'Foreign', 'Prompt');

-- One source session per place, each about its own Linear issue.
create temp table source as select place, pg_temp.fx(59 + slot::integer) as id
from unnest(array['default factory', 'other factory', 'other workspace']) with ordinality places(place, slot);
insert into public.sessions(id, workspace_id, factory_id, number, title, pipeline_id, current_stage_id, linear_issue_id)
select source.id, pipeline.workspace_id, pipeline.factory_id, 900 + row_number() over (), source.place, pipeline.id, stage.id, 'SOURCE-' || replace(source.place, ' ', '-')
from source join public.pipelines pipeline on pipeline.id = case place when 'default factory' then pg_temp.fx(4) when 'other factory' then pg_temp.fx(52) else pg_temp.fx(53) end
  join public.pipeline_stages stage on stage.pipeline_id = pipeline.id and stage.position = 1;

-- Every role, activity and state of membership in the other factory. All of them belong to the default factory.
create temp table member as
select 100 + row_number() over () as slot, role, active, membership
from unnest(array['owner', 'admin', 'member']) role, unnest(array[true, false]) active,
  unnest(array['none', 'revoked', 'granted', 'granted again']) membership;
insert into auth.users(id, email) select pg_temp.fx(slot::integer), slot || '-restart-invariants@example.test' from member;
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
select pg_temp.fx(slot::integer + 100), pg_temp.fx(2), pg_temp.fx(slot::integer), 'human', role::public.member_role from member;
insert into public.user_codex_credentials(user_id, credential_type, encrypted_credential)
select pg_temp.fx(slot::integer), 'platform_api_key', 'fixture-ciphertext' from member;
insert into public.factory_members(workspace_id, factory_id, member_id, role, revoked_at)
select pg_temp.fx(2), pg_temp.fx(50), pg_temp.fx(slot::integer + 100), 'member', clock_timestamp() from member where membership in ('revoked', 'granted again');
insert into public.factory_members(workspace_id, factory_id, member_id, role)
select pg_temp.fx(2), pg_temp.fx(50), pg_temp.fx(slot::integer + 100), 'member' from member where membership in ('granted', 'granted again');
update public.workspace_members set is_active = false
where id in (select pg_temp.fx(slot::integer + 100) from member where not active);

-- Fix: 45e0bb8d (#663)
do $$
declare shape record; allowed boolean; before bigint; after bigint; outcome text; fresh uuid; copied text;
begin
  for shape in select member.*, source.place, source.id as source_id from member, source loop
    allowed := shape.active and case shape.place
      when 'default factory' then true
      when 'other factory' then shape.role in ('owner', 'admin') or shape.membership like 'granted%'
      else false end;
    select count(*) into before from public.sessions;
    copied := null;
    begin
      select restarted.session_id into fresh from public.restart_session_once_with_first_job(pg_temp.fx(2),
        pg_temp.fx(shape.slot::integer + 100), gen_random_uuid(), repeat('c', 64), shape.source_id, 'Restarted', 'Generated', 'codex',
        'gpt-5.5', '{}', 'SOURCE-' || replace(shape.place, ' ', '-')) restarted;
      select linear_issue_context_id into copied from public.session_restart_lineages where session_id = fresh and source_session_id = shape.source_id;
      outcome := case when found then 'restarted' else 'no lineage' end;
    exception when others then
      outcome := case when sqlstate = 'PT404' or not shape.active then 'refused' else sqlstate || ' ' || sqlerrm end;
    end;
    select count(*) - before into after from public.sessions;
    insert into tried values ('restart', shape.place || ' ' || outcome);
    if outcome <> (case when allowed then 'restarted' else 'refused' end) or after <> allowed::integer
      or (allowed and copied is distinct from 'SOURCE-' || replace(shape.place, ' ', '-')) then
      insert into violation values ('restart', to_jsonb(shape)::text, outcome);
    end if;
  end loop;
end;
$$;
select is_empty($$select * from violation where rule = 'restart' order by example$$,
  'a member restarts a session, and takes over its Linear issue, exactly when they are active and own, administer or belong to its factory');
select is((select count(distinct example) from tried where rule = 'restart'), 5::bigint, 'sessions of both factories were restarted and refused, a foreign one was refused');

select * from finish();
rollback;
