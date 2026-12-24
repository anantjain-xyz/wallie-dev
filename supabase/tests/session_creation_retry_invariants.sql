-- A browser that lost the response submits the same session again. Generated submissions mix
-- first attempts, repeats and changed input for many request ids. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.sri_id(kind integer, slot integer) returns uuid language sql immutable as $$
  select ('8e3e6040-000' || kind || '-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;
insert into auth.users(id, email) select pg_temp.sri_id(1, slot), 'creation-retry-' || slot || '@example.test' from generate_series(1, 2) slot;
insert into public.workspaces(id, slug, name) values (pg_temp.sri_id(2, 1), 'creation-retries', 'Creation retries');
insert into public.workspace_members(id, workspace_id, user_id, kind, role)
select pg_temp.sri_id(3, slot), pg_temp.sri_id(2, 1), pg_temp.sri_id(1, slot), 'human', 'owner' from generate_series(1, 2) slot;
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.sri_id(4, 1), workspace_id, id, 'Retries', true from public.factories where workspace_id = pg_temp.sri_id(2, 1) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select pg_temp.sri_id(5, slot), pg_temp.sri_id(4, 1), pg_temp.sri_id(2, 1), slot, 'stage-' || slot, 'Stage', 'Prompt' from generate_series(1, 2) slot;

-- Two members, both creation commands, zero to three uploaded images each.
create temp table request as
select slot, pg_temp.sri_id(6, slot) as request_id, pg_temp.sri_id(3, 1 + slot % 2) as member_id,
  case when pg_temp.pick('command' || slot, 2) = 0 then 'create_session_command_once' else 'create_session_once_with_first_job' end as rpc,
  array(select pg_temp.sri_id(7, slot * 10 + image) from generate_series(1, pg_temp.pick('images' || slot, 4)) image) as images,
  md5('first' || slot) || md5('second' || slot) as hash, null::text as accepted
from generate_series(0, 23) slot;
insert into public.session_attachments(id, workspace_id, uploaded_by_member_id, original_filename, content_type, size_bytes, storage_path, status, expires_at)
select image, pg_temp.sri_id(2, 1), member_id, 'image.png', 'image/png', 1024, 'creation-retries/' || image, 'ready', now() + interval '1 hour'
from request cross join lateral unnest(images) image;

create function pg_temp.submit(chosen request, title text, submitted_hash text) returns text language plpgsql as $$
declare answer text;
begin
  execute format('select created::text from public.%I(%L, %L, %L, %L, %s %L, ''Generated'', ''codex'', ''gpt-5.5'', %L::uuid[]) created',
    chosen.rpc, pg_temp.sri_id(2, 1), chosen.member_id, chosen.request_id, submitted_hash,
    case when chosen.rpc = 'create_session_command_once' then ''''',' else '' end, title, chosen.images) into answer;
  return answer;
exception when others or assert_failure then -- P0004, which "others" leaves out, means the images changed
  return 'refused ' || sqlstate || ': ' || sqlerrm;
end;
$$;

create temp table submission(step integer, slot integer, earlier integer, changed boolean, answer text, problem text);
do $$
declare step integer; chosen request; changed boolean; answer text; problem text; sessions bigint; jobs bigint; runs bigint; number integer; distinct_requests bigint;
begin
  for step in 1..150 loop
    select * into strict chosen from request where slot = pg_temp.pick('request' || step, 24);
    changed := chosen.accepted is not null and pg_temp.pick('changed' || step, 4) = 0;
    -- The title is generated again for every submission; the hash covers only what the person entered.
    answer := pg_temp.submit(chosen, 'Title ' || step, case when changed then md5('other' || step) || md5(chosen.hash) else chosen.hash end);
    problem := case
      when changed then case when answer not like 'refused P0005%' then 'changed input was not refused' end
      when answer like 'refused%' then 'a valid submission was refused'
      when chosen.accepted is null then case when exists (select 1 from request where accepted = answer) then 'another request''s session was returned' end
      when answer <> chosen.accepted then 'a repeat returned another session' end;
    if chosen.accepted is null and answer not like 'refused%' then update request set accepted = answer where slot = chosen.slot; end if;
    select count(*) into distinct_requests from request where accepted is not null;
    select count(*) into sessions from public.sessions where workspace_id = pg_temp.sri_id(2, 1);
    select count(*) into jobs from public.agent_jobs where workspace_id = pg_temp.sri_id(2, 1);
    select count(*) into runs from public.agent_runs where workspace_id = pg_temp.sri_id(2, 1);
    select last_issue_number into number from internal.workspace_issue_counters where workspace_id = pg_temp.sri_id(2, 1);
    if (sessions, jobs, runs, number::bigint) is distinct from (distinct_requests, distinct_requests, distinct_requests, distinct_requests) then
      problem := coalesce(problem || '; ', '') || format('%s requests made %s sessions, %s jobs, %s runs and %s numbers', distinct_requests, sessions, jobs, runs, number);
    end if;
    insert into submission values (step, chosen.slot, (select count(*) from submission where submission.slot = chosen.slot), changed, answer, problem);
  end loop;
end;
$$;

-- Fix: 8e3e6040 (#445)
select is_empty($$select step, slot, earlier, problem, answer from submission where problem is not null$$,
  'repeating a session creation returns the first session and creates nothing more; changed input is refused');
select ok((select count(distinct slot) >= 20 and count(*) filter (where earlier > 0 and not changed) >= 60
    and count(*) filter (where changed) >= 15 from submission), 'the submissions include first attempts, repeats and changed input');

select * from finish();
rollback;
