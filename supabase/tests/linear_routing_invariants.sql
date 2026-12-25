-- Rules for applying a Linear issue state to a session and for choosing the stages it routes to.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql
select pg_temp.count_writes();

create temp table default_factory as select id from public.factories where workspace_id = pg_temp.fx(2) and is_default;
create function pg_temp.save_routing(rework text, land text, check_revision boolean default false, displayed uuid default null)
returns public.factory_linear_stage_routing language sql as $$
  select public.save_factory_linear_stage_routing(pg_temp.fx(2), (select id from default_factory), pg_temp.fx(1),
    rework, land, check_revision, displayed)
$$;
-- One poll that reads the issue in the state span number `span`, which began `span` seconds after creation.
create function pg_temp.observe(target uuid, span integer, status text) returns text language sql as $$
  select applied.outcome from public.sessions session cross join lateral public.apply_linear_session_transition(session.id,
    session.workspace_id, session.linear_issue_id, session.updated_at,
    (select updated_at from public.workspace_linear_routing where workspace_id = session.workspace_id), 'span-' || span,
    session.created_at + span * interval '1 second', 'state-' || status, session.created_at + span * interval '1 second',
    status, 'codex', 'gpt-5.5', 'project') applied
  where session.id = target
$$;
create function pg_temp.session_rows(target uuid) returns jsonb language sql as $$
  select pg_temp.stored(target) - 'internal.session_linear_transition_receipts'
$$;
select pg_temp.save_routing('stage-2', 'stage-4');

-- Fix: 4056c414 (#543)
-- Polls repeat the newest span, or replay an older one, while the worker and reviewer keep going.
do $$
declare example integer; poll integer; span integer; newest integer; status text; statuses text[]; target uuid; before jsonb; outcome text;
  session public.sessions; expected uuid; acted text;
begin
  for example in 1..24 loop
    target := pg_temp.new_session('Poll ' || example, issue => 'POLL-' || example);
    statuses := array(select (array['Rework', 'Rework', 'Merging', 'In Progress', 'In Review', 'Todo'])[1 + pg_temp.pick('status' || example || '/' || n, 6)]
      from generate_series(1, 4) n);
    newest := 0;
    for poll in 1..16 loop
      select * into session from public.sessions where id = target;
      exit when session.archived_at is not null;
      if newest = 0 or (newest < 4 and pg_temp.pick('move' || example || '/' || poll, 4) = 0) then
        newest := newest + 1;
        expected := case statuses[newest] when 'Rework' then pg_temp.fx(12) when 'Merging' then pg_temp.fx(14) end;
        outcome := pg_temp.observe(target, newest, statuses[newest]);
        select * into session from public.sessions where id = target;
        if expected is not null and (outcome <> 'routed' or session.current_stage_id <> expected or session.phase_status <> 'rejected') then
          insert into violation values ('replay', example || '/' || poll, 'a new ' || statuses[newest] || ' span was ' || outcome);
        end if;
        acted := '';
      else
        span := case when newest > 1 and pg_temp.pick('late' || example || '/' || poll, 4) = 0 then newest - 1 else newest end;
        before := pg_temp.session_rows(target);
        outcome := pg_temp.observe(target, span, statuses[span]);
        insert into tried values ('replay', example || '/' || poll);
        if pg_temp.session_rows(target) is distinct from before then
          insert into violation values ('replay', example || '/' || poll,
            format('repeating %s after%s was %s and changed the session', statuses[span], acted, outcome));
          exit;
        end if;
      end if;
      -- The worker or the reviewer takes the next step before the following poll.
      if session.phase_status in ('in_progress', 'rejected') then
        perform pg_temp.work_to_review(target);
        acted := acted || ' publish';
      elsif session.phase_status = 'awaiting_review' then
        perform pg_temp.approve(target);
        acted := acted || ' approve';
      end if;
    end loop;
  end loop;
exception when others then
  insert into violation values ('replay', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'replay'$$,
  'a Linear state span is applied to a session once; observing the same or an older span again changes nothing');

-- Fix: 4056c414 (#543)
do $$
declare shape record; write integer; target uuid; step integer; before jsonb; prior public.sessions; session public.sessions; outcome text;
  artifacts bigint; goal integer; problem text;
begin
  for shape in select status, reached, progress from unnest(array['Rework', 'Merging', 'Canceled']) status, generate_series(1, 4) reached,
    unnest(array['queued', 'running', 'review']) progress where progress <> 'running' or reached = 2 loop
    target := pg_temp.new_session('Move ' || shape::text, issue => 'MOVE-' || md5(shape::text));
    for step in 2..shape.reached loop
      perform pg_temp.work_to_review(target);
      perform pg_temp.reject(target, 'Feedback on stage ' || step - 1);
      perform pg_temp.work_to_review(target);
      perform pg_temp.approve(target);
    end loop;
    if shape.progress = 'review' then
      perform pg_temp.work_to_review(target);
    elsif shape.progress = 'running' then
      perform pg_temp.claim(target);
      perform pg_temp.start(target);
    end if;
    select * into prior from public.sessions where id = target;
    select count(*) into artifacts from public.session_artifacts where session_id = target;
    goal := case shape.status when 'Rework' then 2 when 'Merging' then 4 end;
    before := pg_temp.stored(target);
    for write in 1..200 loop
      outcome := null;
      perform pg_temp.fail_write(write);
      begin
        outcome := pg_temp.observe(target, 1, shape.status);
      exception when raise_exception then null;
      end;
      perform pg_temp.fail_write(0);
      insert into tried values ('atomic', shape::text || write);
      if outcome is null and pg_temp.stored(target) is not distinct from before then continue; end if;
      select * into session from public.sessions where id = target;
      problem := case
        when outcome is null then 'a failed reroute left some of its writes'
        when (select count(*) from public.session_artifacts where session_id = target) <> artifacts then 'published artifacts were lost'
        when goal is null and (outcome <> 'archived' or session.archived_at is null or exists (select 1 from public.agent_jobs
          where session_id = target and agent_jobs.status in ('queued', 'started', 'running'))) then 'archived with work left'
        when goal is not null and (outcome <> 'routed' or session.current_stage_id <> pg_temp.fx(10 + goal)) then 'not at the target stage'
        when goal is not null and (select array[count(*), count(*) filter (where job.stage_id = pg_temp.fx(10 + goal) and job.status = 'queued'
            and run.stage_id = job.stage_id and run.status = 'queued')] from public.agent_jobs job
          left join public.agent_runs run on run.agent_job_id = job.id and run.status in ('queued', 'started', 'running')
          where job.session_id = target and job.status in ('queued', 'started', 'running')) <> array[1, 1]::bigint[] then 'no single queued job and run'
        when goal is not null and (select array[
            count(*) filter (where stage_id >= pg_temp.fx(10 + goal)), count(*) filter (where stage_id < pg_temp.fx(10 + goal))]
          from public.session_phase_completions where session_id = target)
          <> array[0, least(goal, shape.reached) - 1]::bigint[] then 'the wrong completions were cleared'
        when goal is not null and (select array[
            count(*) filter (where stage_id >= pg_temp.fx(10 + goal)), count(*) filter (where stage_id < pg_temp.fx(10 + goal))]
          from public.session_artifact_feedback where session_id = target)
          <> array[0, least(goal, shape.reached) - 1]::bigint[] then 'the wrong feedback was cleared'
      end;
      if problem is not null then insert into violation values ('atomic', shape::text || write, problem); end if;
      exit;
    end loop;
    if outcome is null then insert into violation values ('atomic', shape::text, 'the reroute never succeeded'); end if;
  end loop;
exception when others then
  insert into violation values ('atomic', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'atomic'$$,
  'a Linear move resets the later stages, keeps every artifact and queues the target stage as one change, or changes nothing, whichever write fails');

-- Fix: 40814b1e (#654)
-- Without a published definition the choices are the live, unarchived stages.
update public.pipeline_stages set archived_at = now() where id = pg_temp.fx(13);
create temp table published(name text primary key, revision uuid, stage_ids uuid[], slugs text[]);
create function pg_temp.check_saves(active text) returns void language plpgsql as $$
declare shape record; kept jsonb; saved public.factory_linear_stage_routing; chosen uuid[]; expected text; got text;
begin
  for shape in select displayed, checked, rework, land from (select name as displayed, revision from published union all select 'none', null) shown,
    unnest(array[true, false]) checked, unnest(array['stage-1', 'stage-2', 'stage-3', 'stage-4', 'first', 'second', 'third', 'missing']) rework,
    unnest(array[null, 'stage-3', 'stage-4', 'second', 'missing']) land loop
    if active = 'none' then
      chosen := array(select (select id from public.pipeline_stages where pipeline_id = pg_temp.fx(4) and slug = wanted and archived_at is null)
        from unnest(array[shape.rework, shape.land]) wanted);
    else
      chosen := array(select published.stage_ids[array_position(published.slugs, wanted)]
        from published, unnest(array[shape.rework, shape.land]) wanted where name = active);
    end if;
    expected := case when shape.checked and shape.displayed <> active then 'PT409'
      when chosen[1] is null or (shape.land is not null and chosen[2] is null) then 'PT422' else 'saved' end;
    select to_jsonb(routing) into kept from public.factory_linear_stage_routing routing where factory_id = (select id from default_factory);
    begin
      saved := pg_temp.save_routing(shape.rework, shape.land, shape.checked, (select revision from published where name = shape.displayed));
      got := 'saved';
    exception when sqlstate 'PT409' or sqlstate 'PT422' then got := sqlstate;
    end;
    insert into tried values ('save ' || got, active || shape::text);
    if got = 'saved' then kept := to_jsonb(saved); end if;
    if got <> expected or (got = 'saved' and ((saved.rework_stage_slug, saved.land_stage_slug) is distinct from (shape.rework, shape.land)
        or (active <> 'none' and (saved.rework_stage_id, saved.land_stage_id) is distinct from (chosen[1], chosen[2]))))
      or kept is distinct from (select to_jsonb(routing) from public.factory_linear_stage_routing routing where factory_id = (select id from default_factory)) then
      insert into violation values ('save', active || ' active, ' || shape::text, got || ' instead of ' || expected);
    end if;
  end loop;
exception when others then
  insert into violation values ('save', 'fixture', sqlerrm);
end;
$$;
select pg_temp.check_saves('none');
insert into published select 'first', pg_temp.publish_definition(ids, slugs), ids, slugs from (select
  array[pg_temp.fx(11), pg_temp.fx(12), pg_temp.fx(14)] as ids, array['first', 'stage-2', 'third'] as slugs) made;
select pg_temp.check_saves('first');
insert into published select 'second', pg_temp.publish_definition(ids, slugs), ids, slugs from (select
  array[pg_temp.fx(11), pg_temp.fx(12), pg_temp.fx(14)] as ids, array['stage-2', 'second', 'third'] as slugs) made;
select pg_temp.check_saves('second');
select is_empty($$select * from violation where rule = 'save' order by problem ~ '^saved' desc, problem$$,
  'saving Linear stage routing succeeds only for active stages of the displayed published pipeline; any other save changes nothing');
select results_eq($$select rule, count(*) >= 20 from tried where rule ~ 'save' group by rule order by rule$$,
  $$values ('save PT409', true), ('save PT422', true), ('save saved', true)$$, 'saves were accepted and refused for each reason');

-- Fix: 40814b1e (#654)
-- Stage labels are permuted and replaced after the routing was saved; the stage IDs never change.
update public.pipeline_stages set archived_at = null where id = pg_temp.fx(13);
do $$
declare shape record; ids uuid[] := array(select pg_temp.fx(10 + n) from generate_series(1, 4) n); example integer := 0;
  admitted_before uuid; admitted_after uuid; target uuid; status text; expected uuid; outcome text; reached uuid;
  problems text[] := '{}'; -- survives the rollback of each example
begin
  for shape in select a, b, c, d, rename_live from generate_series(1, 5) a, generate_series(1, 5) b, generate_series(1, 5) c, generate_series(1, 5) d,
      unnest(array[true, false]) rename_live
    where a not in (b, c, d) and b not in (c, d) and c <> d and (d = 5 or 5 in (a, b, c) or a + b + c + d = 10)
    order by md5(concat(a, b, c, d, rename_live)) limit 40 loop
    example := example + 1;
    begin
      perform pg_temp.publish_definition(ids, array['stage-1', 'stage-2', 'stage-3', 'stage-4']);
      perform pg_temp.save_routing('stage-' || 1 + example % 4, 'stage-' || 1 + (example / 4) % 4);
      admitted_before := pg_temp.new_session('Before rename', issue => 'BEFORE');
      perform pg_temp.publish_definition(ids, array['stage-' || shape.a, 'stage-' || shape.b, 'stage-' || shape.c, 'stage-' || shape.d]);
      if shape.rename_live then
        set constraints all deferred;
        update public.pipeline_stages stage set slug = 'stage-' || (array[shape.a, shape.b, shape.c, shape.d])[stage.position]
        where stage.pipeline_id = pg_temp.fx(4);
      end if;
      admitted_after := pg_temp.new_session('After rename', issue => 'AFTER');
      foreach target in array array[admitted_before, admitted_after] loop
        foreach status in array array['Rework', 'Merging'] loop
          expected := ids[case status when 'Rework' then 1 + example % 4 else 1 + (example / 4) % 4 end];
          outcome := pg_temp.observe(target, case status when 'Rework' then 1 else 2 end, status);
          select current_stage_id into reached from public.sessions where id = target;
          if outcome <> 'routed' or reached <> expected then
            problems := problems || format('%s %s was %s to stage %s instead of %s', shape, status, outcome,
              array_position(ids, reached), array_position(ids, expected));
          end if;
        end loop;
      end loop;
      raise exception using errcode = 'P0099', message = 'undo this example';
    exception when sqlstate 'P0099' then null;
    end;
  end loop;
  insert into violation select 'rename', '', problem from unnest(problems) problem;
exception when others then
  insert into violation values ('rename', 'fixture', sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'rename'$$,
  'after any renaming of published stages, a Linear move still reaches the stage that was selected when routing was saved');

select * from finish();
rollback;
