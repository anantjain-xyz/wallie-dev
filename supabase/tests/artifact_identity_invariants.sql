-- Approve and reject decide on the session's exact current artifact, over generated histories in
-- which several artifacts share one stage and version. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';
\ir fixtures/pipeline_invariants.psql

create function pg_temp.decide(action text, target uuid, artifact uuid) returns void language plpgsql as $$
begin
  if action = 'approve' then
    perform public.approve_session_stage(session.id, session.workspace_id, session.current_stage_id, artifact,
      session.current_artifact_version, pg_temp.fx(3), 'codex', 'gpt-5.5', 'project', session.artifact_review_revision)
    from public.sessions session where session.id = target;
  else
    perform public.reject_session_stage(session.id, session.workspace_id, session.current_artifact_version, 'Again',
      'codex', 'gpt-5.5', session.current_stage_id, artifact, 'project', pg_temp.fx(3))
    from public.sessions session where session.id = target;
  end if;
end;
$$;

do $$
declare
  twins integer; pointer text; action text; target uuid; stranger uuid; named uuid; named_rule text; expected uuid;
  outcome text; wanted text; reviewed public.sessions;
begin
  stranger := pg_temp.new_session('Another session');
  perform pg_temp.work_to_review(stranger);
  for twins in 0..2 loop
    target := pg_temp.new_session('Twins ' || twins);
    perform pg_temp.work_to_review(target);
    select * into reviewed from public.sessions where id = target;
    -- What a rename left behind before versions were kept per stage id: the same version under older labels.
    insert into public.session_artifacts(session_id, workspace_id, stage_id, stage_slug, version, artifact_json)
    select target, reviewed.workspace_id, reviewed.current_stage_id, 'old-label-' || twin, reviewed.current_artifact_version, '"Twin"'
    from generate_series(1, twins) twin;
    foreach pointer in array array['publication', 'twin'] loop
      continue when pointer = 'twin' and twins = 0;
      expected := case pointer when 'publication' then reviewed.current_artifact_id
        when 'twin' then (select id from public.session_artifacts where session_id = target and stage_slug = 'old-label-1') end;
      foreach action in array array['approve', 'reject'] loop
        for named, named_rule in
          select id, stage_slug from public.session_artifacts where session_id = target
          union all select current_artifact_id, 'another session''s' from public.sessions where id = stranger
          union all select pg_temp.fx(999), 'missing'
          union all select null, 'none'
        loop
          begin
            update public.sessions set current_artifact_id = expected where id = target;
            begin
              perform pg_temp.decide(action, target, named);
            exception when sqlstate '55000' then null;
            end;
            select case when phase_status = 'awaiting_review' then 'refused' else 'accepted' end into outcome
            from public.sessions where id = target;
            raise exception using errcode = 'RB000';
          exception when sqlstate 'RB000' then null;
          end;
          insert into tried values (action, pointer);
          wanted := case when named = expected then 'accepted' else 'refused' end;
          if outcome is distinct from wanted then
            insert into violation values (action, format('%s twins, current: %s, named: %s', twins, pointer, named_rule), outcome);
          end if;
        end loop;
      end loop;
    end loop;
  end loop;
end;
$$;

select is((select count(*) from tried), 52::bigint, 'every generated decision was tried');
select is((select string_agg(example || ' was ' || problem, '; ') from violation where rule = 'approve'), null,
  'an approval is accepted only for the exact current artifact, never for one that shares its stage and version');
select is((select string_agg(example || ' was ' || problem, '; ') from violation where rule = 'reject'), null,
  'a rejection is accepted only for the exact current artifact, never for one that shares its stage and version');
select * from finish();
rollback;
