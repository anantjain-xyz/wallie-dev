-- Rules for the demo workspace that supabase/seed.sql creates. Reads the seeded rows only.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create temp view seeded_session as
select session.* from public.sessions session join public.workspaces workspace on workspace.id = session.workspace_id
where workspace.slug = 'acme-corp';

-- Fix: b3a748df (#414)
select is_empty($$
  select session.number, session.title, count(stage.id) as selected_stages
  from seeded_session session
  left join public.session_selected_stages selected on selected.session_id = session.id and selected.workspace_id = session.workspace_id
  left join public.pipeline_stages stage on (stage.id, stage.pipeline_id, stage.workspace_id) =
    (selected.stage_id, session.pipeline_id, session.workspace_id)
  group by session.id, session.number, session.title, session.current_stage_id
  having count(stage.id) = 0 or count(selected.stage_id) <> count(stage.id)
    or bool_or(stage.id = session.current_stage_id) is not true
$$, 'every seeded session has selected stages, all from its own pipeline and including its current stage');
select ok((select count(*) > 0 from seeded_session), 'the seed created sessions');

select * from finish();
rollback;
