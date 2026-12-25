-- Which earlier artifacts a stage is given, over generated review histories. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

select count(*) as routed from public.save_factory_linear_stage_routing(pg_temp.fx(2),
  (select id from public.factories where workspace_id = pg_temp.fx(2) and is_default), pg_temp.fx(1), 'stage-2', 'stage-4', false, null);
create function pg_temp.move(target uuid, span integer, status text) returns text language sql as $$
  select applied.outcome from public.sessions session cross join lateral public.apply_linear_session_transition(session.id,
    session.workspace_id, session.linear_issue_id, session.updated_at,
    (select updated_at from public.workspace_linear_routing where workspace_id = session.workspace_id), 'span-' || span,
    session.created_at + span * interval '1 second', 'state-' || status, session.created_at + span * interval '1 second',
    status, 'codex', 'gpt-5.5', 'project') applied
  where session.id = target
$$;
-- An artifact version that was retained without ever being reviewed.
create function pg_temp.retain_unreviewed(target uuid, stage integer, body text) returns void language sql as $$
  insert into public.session_artifacts(session_id, workspace_id, stage_id, stage_slug, version, artifact_json)
  select target, pg_temp.fx(2), pg_temp.fx(10 + stage), 'stage-' || stage, 1 + max(version), to_jsonb(body)
  from public.session_artifacts where session_id = target
$$;

-- Fix: acba336b (#651)
do $$
declare seed integer; step integer; target uuid; session public.sessions; stage integer; body text; action text; history text;
  approved jsonb; expected jsonb; given jsonb;
begin
  for seed in 1..8 loop
    target := pg_temp.new_session('Predecessors ' || seed, issue => 'PRED-' || seed);
    approved := '{}';
    history := '';
    for step in 1..9 loop
      select * into session from public.sessions where id = target;
      exit when session.archived_at is not null or session.phase_status = 'approved';
      select position into stage from public.pipeline_stages where id = session.current_stage_id;
      body := format(E'Résumé "%s" of stage %s\n', step, stage);
      perform pg_temp.work_to_review(target, body);
      action := (array['approve', 'approve', 'approve', 'reject', 'Rework', 'Merging'])[1 + pg_temp.pick(seed || 'action' || step, 6)];
      if action = 'approve' then
        perform pg_temp.approve(target);
        approved := approved || jsonb_build_object(stage, body);
      elsif action = 'reject' then
        perform pg_temp.reject(target, 'Revise');
      else
        -- A move to a stage withdraws the approval of that stage and of every later one.
        if pg_temp.move(target, step, action) <> 'routed' then raise exception 'The fixture did not route the session.'; end if;
        select coalesce(jsonb_object_agg(key, value), '{}') into approved from jsonb_each(approved)
        where key::integer < case action when 'Rework' then 2 else 4 end;
      end if;
      history := concat_ws(', ', nullif(history, ''), action || ' at ' || stage);
      if pg_temp.pick(seed || 'retain' || step, 2) = 0 then
        stage := 1 + pg_temp.pick(seed || 'retained stage' || step, 4);
        perform pg_temp.retain_unreviewed(target, stage, 'Never reviewed ' || step);
        history := history || ', unreviewed version of ' || stage;
        if approved ? stage::text then insert into tried values ('predecessors', 'unreviewed version after an approval'); end if;
      end if;
      select * into session from public.sessions where id = target;
      select coalesce(jsonb_object_agg(pg_temp.fx(10 + key::integer), jsonb_build_object('text', value, 'digest', encode(sha256(convert_to(value, 'UTF8')), 'hex'))), '{}')
      into expected from jsonb_each_text(approved) where pg_temp.fx(10 + key::integer) <> session.current_stage_id;
      select coalesce(jsonb_object_agg(stage_id, jsonb_build_object('text', artifact_text, 'digest', artifact_digest)), '{}')
      into given from public.load_attempt_predecessor_approvals(target);
      insert into tried select 'predecessors', 'rows' where expected <> '{}';
      if given is distinct from expected then
        insert into violation values ('predecessors', history, format('given %s instead of %s', given, expected));
        exit;
      end if;
    end loop;
  end loop;
exception when others then
  insert into violation values ('predecessors', 'fixture after ' || coalesce(history, ''), sqlerrm);
end;
$$;
select is_empty($$select * from violation where rule = 'predecessors' order by length(example), example$$,
  'after any history of approvals, rejections, moves and unreviewed versions, a stage is given exactly the artifact last approved for each earlier stage');
select is((select count(distinct example) from tried where rule = 'predecessors'), 2::bigint,
  'some stages had predecessors and some approvals were followed by an unreviewed version');

select * from finish();
rollback;
