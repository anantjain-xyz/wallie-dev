-- Rules for saving the pipeline editor, checked over generated edits: any subset, order and
-- rename of the existing stages, restored archived stages, new stages and every approver set.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create function pg_temp.prw_id(slot integer) returns uuid language sql immutable as $$
  select ('46970000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
create function pg_temp.pick(seed text, choices integer) returns integer language sql immutable as $$
  select ('x' || substr(md5(seed), 1, 7))::bit(28)::integer % choices
$$;

insert into auth.users(id, email)
select pg_temp.prw_id(slot), 'pipeline-rewrite-' || slot || '@example.test' from generate_series(1, 4) slot;
insert into public.workspaces(id, slug, name) values
  (pg_temp.prw_id(10), 'pipeline-rewrite-fixture', 'Pipeline rewrite'),
  (pg_temp.prw_id(11), 'pipeline-rewrite-other', 'Other workspace');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.prw_id(21), pg_temp.prw_id(10), pg_temp.prw_id(1), 'human', 'owner', true),
  (pg_temp.prw_id(22), pg_temp.prw_id(10), pg_temp.prw_id(2), 'human', 'member', true),
  (pg_temp.prw_id(23), pg_temp.prw_id(10), pg_temp.prw_id(3), 'human', 'member', false),
  (pg_temp.prw_id(24), pg_temp.prw_id(11), pg_temp.prw_id(4), 'human', 'owner', true);
create temp table eligible_approver as select pg_temp.prw_id(slot) as id from unnest(array[21, 22]) slot;
create temp table ineligible_approver as
select pg_temp.prw_id(slot) as id, slot - 23 as choice from unnest(array[23, 24, 25]) slot; -- 25 does not exist
insert into public.pipelines(id, workspace_id, factory_id, name, is_default)
select pg_temp.prw_id(30), workspace_id, id, 'Generated edits', true
from public.factories where workspace_id = pg_temp.prw_id(10) and is_default;
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select pg_temp.prw_id(40 + slot), pg_temp.prw_id(30), pg_temp.prw_id(10), slot, 'stage-' || slot, 'Stage ' || slot, 'Prompt ' || slot
from generate_series(1, 4) slot;

-- One generated save. Slugs of new and renamed stages are fresh, so the only defects are the
-- ones a test adds.
create function pg_temp.generated_edit(seed text) returns jsonb language sql as $$
  with existing as (
    select id, case when pg_temp.pick(seed || id || 'rename', 4) = 0
        then 'renamed-' || md5(seed || id) else slug end as slug
    from public.pipeline_stages
    where pipeline_id = pg_temp.prw_id(30)
      and pg_temp.pick(seed || id || 'keep', 100) < case when archived_at is null then 70 else 25 end
  ), added as (
    select null::uuid as id, 'new-' || md5(seed || slot) as slug
    from generate_series(1, greatest(pg_temp.pick(seed || 'added', 3),
      case when exists (select 1 from existing) then 0 else 1 end)) slot
  ), requested as (
    select id, slug, seed || slug as entropy from (select * from existing union all select * from added) stage
  )
  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', id)) || jsonb_build_object(
    'slug', slug, 'name', 'Name é "' || left(md5(entropy || 'name'), 6),
    'description', case when pg_temp.pick(entropy || 'd', 2) = 0 then '' else 'About ' || left(md5(entropy), 5) end,
    'promptTemplateMd', E'Line\n{{session.title}} ' || md5(entropy || 'prompt'),
    'approverMemberIds', coalesce((select jsonb_agg(id order by id) from eligible_approver
      where pg_temp.pick(entropy || id, 2) = 0), '[]'::jsonb),
    'anyoneCanApprove', pg_temp.pick(entropy || 'anyone', 2) = 0) order by md5(entropy || 'order'))
  from requested
$$;
create function pg_temp.stored() returns jsonb language sql as $$
  select jsonb_build_object('name', pipeline.name, 'stages', (
    select jsonb_agg(to_jsonb(stage) - 'updated_at' order by stage.id)
    from public.pipeline_stages stage where stage.pipeline_id = pipeline.id))
  from public.pipelines pipeline where pipeline.id = pg_temp.prw_id(30)
$$;
-- The active stages in position order, in the shape a save submits them.
create function pg_temp.stored_as_submitted(submitted jsonb) returns boolean language sql as $$
  select jsonb_agg(jsonb_build_object('slug', stage.slug, 'name', stage.name, 'description', stage.description,
      'promptTemplateMd', stage.prompt_template_md, 'approverMemberIds', to_jsonb(stage.approver_member_ids),
      'anyoneCanApprove', stage.anyone_can_approve)
      || case when submitted_ids.id is null then '{}'::jsonb else jsonb_build_object('id', stage.id) end
      order by stage.position) = submitted
  from public.pipeline_stages stage
  left join (select value->>'id' as id from jsonb_array_elements(submitted)) submitted_ids on submitted_ids.id = stage.id::text
  where stage.pipeline_id = pg_temp.prw_id(30) and stage.archived_at is null
$$;
create function pg_temp.save(submitted jsonb, pipeline_name text default 'Saved') returns jsonb language plpgsql as $$
begin
  return public.rewrite_default_pipeline_with_approval_policy(pg_temp.prw_id(10), pipeline_name, submitted);
exception when others then
  return jsonb_build_object('raised', sqlerrm);
end;
$$;

-- Fix: 4697adca (#60)
-- Every row write of every edit fails once, before the edit is let through.
create temp sequence row_write;
create function pg_temp.fail_one_write() returns trigger language plpgsql as $$
begin
  if nextval('pg_temp.row_write') = current_setting('wallie.fail_write')::bigint then
    raise exception 'Injected write failure';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger fail_one_write before insert or update or delete on public.pipelines
for each row execute function pg_temp.fail_one_write();
create trigger fail_one_write before insert or update or delete on public.pipeline_stages
for each row execute function pg_temp.fail_one_write();
create temp table partial_save(edit integer, failed_write integer, problem text);
create temp table attempted_save(edit integer, failed_write integer);
do $$
declare edit integer; submitted jsonb; before jsonb; result jsonb; failed_write integer;
begin
  for edit in 1..12 loop
    submitted := pg_temp.generated_edit('atomic' || edit);
    before := pg_temp.stored();
    for failed_write in 1..500 loop
      perform setval('pg_temp.row_write', 1, false), set_config('wallie.fail_write', failed_write::text, true);
      result := pg_temp.save(submitted, 'Atomic ' || edit);
      insert into attempted_save values (edit, failed_write);
      if result->>'ok' = 'true' then
        if not pg_temp.stored_as_submitted(submitted) then
          insert into partial_save values (edit, failed_write, 'saved something else');
        end if;
        exit;
      elsif pg_temp.stored() is distinct from before then
        insert into partial_save values (edit, failed_write, 'failed but changed the pipeline');
        exit;
      end if;
    end loop;
  end loop;
end;
$$;
select is_empty('select * from partial_save',
  'a pipeline save stores the full submitted list or leaves the previous one, whichever write fails');
select cmp_ok((select count(*) from attempted_save), '>', 60::bigint, 'the generated edits have many failure points');
drop trigger fail_one_write on public.pipelines;
drop trigger fail_one_write on public.pipeline_stages;

-- Fix: 4697adca (#60)
create temp table silent_change(edit integer, defect integer, problem text);
do $$
declare edit integer; defect integer; submitted jsonb; before jsonb; result jsonb; bad_approvers jsonb; bad_ids jsonb; bad_slugs jsonb; target integer;
begin
  for edit in 1..70 loop
    defect := edit % 7;
    submitted := pg_temp.generated_edit('checked' || edit);
    target := pg_temp.pick('target' || edit, jsonb_array_length(submitted));
    if defect between 1 and 3 then
      submitted := jsonb_insert(submitted, array[target::text, 'approverMemberIds', '0'],
        to_jsonb((select id from ineligible_approver where choice = defect - 1)));
    elsif defect = 4 then -- two entries for one stage id
      submitted := submitted || (submitted->target || jsonb_build_object('id', coalesce(submitted->target->>'id',
        (select id::text from public.pipeline_stages where pipeline_id = pg_temp.prw_id(30) order by id limit 1)),
        'slug', 'twin-' || edit));
      submitted := jsonb_set(submitted, array[target::text, 'id'], submitted->-1->'id');
    elsif defect = 5 then -- two stages with one slug
      submitted := submitted || ((submitted->target) - 'id');
    end if;

    select coalesce(jsonb_agg(distinct member.id order by member.id), '[]') into bad_approvers
    from jsonb_array_elements(submitted) stage
    cross join lateral jsonb_array_elements_text(stage->'approverMemberIds') member(id)
    where member.id::uuid not in (select id from eligible_approver);
    select coalesce(jsonb_agg(id order by id), '[]') into bad_ids from (
      select stage->>'id' as id from jsonb_array_elements(submitted) stage
      where stage ? 'id' group by 1 having count(*) > 1) repeated;
    select coalesce(jsonb_agg(slug order by slug), '[]') into bad_slugs from (
      select stage->>'slug' as slug from jsonb_array_elements(submitted) stage group by 1 having count(*) > 1) repeated;

    before := pg_temp.stored();
    result := pg_temp.save(submitted);
    if bad_approvers = '[]' and bad_ids = '[]' and bad_slugs = '[]' then
      if result->>'ok' is distinct from 'true' or not pg_temp.stored_as_submitted(submitted) then
        insert into silent_change values (edit, defect, 'valid save not stored as sent: ' || result::text);
      end if;
    elsif coalesce(result->>'ok', 'false') <> 'false' or pg_temp.stored() is distinct from before then
      insert into silent_change values (edit, defect, 'invalid save was accepted: ' || result::text);
    elsif (bad_approvers = '[]' or result->'invalid_approver_member_ids' is distinct from bad_approvers)
      and (bad_ids = '[]' or result->'duplicate_stage_ids' is distinct from bad_ids)
      and (bad_slugs = '[]' or result->'duplicate_stage_slugs' is distinct from bad_slugs) then
      insert into silent_change values (edit, defect, 'error does not name the bad value: ' || result::text);
    end if;
  end loop;
end;
$$;
select is_empty('select * from silent_change',
  'a pipeline save stores every approver and stage as sent or fails naming the bad ids');

-- Fix: 11e1ba58 (#369)
create temp table lost_stage(edit integer, problem text);
do $$
declare edit integer; submitted jsonb; result jsonb; created record; moved_to uuid;
begin
  create temp table prior_stage as select * from public.pipeline_stages where false;
  create temp table prior_selection as select * from public.session_selected_stages where false;
  for edit in 1..30 loop
    -- Leave a session on some stage, archived or not, before most edits.
    select * into created from public.create_session_with_first_job(pg_temp.prw_id(10), pg_temp.prw_id(21),
      'Stage reference ' || edit, 'Generated', 'codex', 'gpt-5.5');
    select id into moved_to from public.pipeline_stages
    where pipeline_id = pg_temp.prw_id(30) and archived_at is null order by md5(edit::text || id) limit 1;
    update public.agent_runs set status = 'canceled' where session_id = created.session_id;
    update public.agent_jobs set status = 'canceled' where session_id = created.session_id;
    update public.sessions set current_stage_id = moved_to, phase_status = 'rejected',
      archived_at = case when edit % 2 = 0 then now() end where id = created.session_id;

    submitted := pg_temp.generated_edit('archive' || edit);
    delete from prior_stage;
    insert into prior_stage select * from public.pipeline_stages where pipeline_id = pg_temp.prw_id(30);
    delete from prior_selection;
    insert into prior_selection select * from public.session_selected_stages where workspace_id = pg_temp.prw_id(10);
    result := pg_temp.save(submitted);
    if result->>'ok' is distinct from 'true' then
      insert into lost_stage values (edit, 'save failed: ' || result::text);
    end if;
    insert into lost_stage
    select edit, 'stage ' || prior.slug || ' is gone or changed'
    from prior_stage prior left join public.pipeline_stages stage on stage.id = prior.id
    where stage.id is null or (not submitted @> jsonb_build_array(jsonb_build_object('id', prior.id))
      and (stage.archived_at is null or stage.archived_at is distinct from coalesce(prior.archived_at, stage.archived_at)
        or (stage.position, stage.slug, stage.name, stage.prompt_template_md) is distinct from
          (prior.position, prior.slug, prior.name, prior.prompt_template_md)));
    insert into lost_stage select edit, 'a session lost a selected stage'
    from prior_selection prior where not exists (select 1 from public.session_selected_stages selection
      where (selection.session_id, selection.stage_id) = (prior.session_id, prior.stage_id));
  end loop;
end;
$$;
select is_empty('select * from lost_stage',
  'a pipeline save never fails on or removes a stage in use: an omitted stage is archived in place');

select * from finish();
rollback;
