begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();
\ir fixtures/session_specification_setup.psql
select pg_temp.spec_activate(1, false, pg_temp.spec_id(30));
select throws_ok('select * from pg_temp.spec_create(100)', 'PT422',
  'Specification drafting requires a pinned definition with a named implementation agent.', 'admission requires an exact named agent');
select pg_temp.spec_activate(2, true, pg_temp.spec_id(30), (select id from pr_gate), true);
select throws_ok($q$select * from pg_temp.spec_create(100, true, array[pg_temp.spec_id(11)])$q$, 'PT422',
  'Select a later stage for delivery after the specification.', 'final PR policy requires a later admitted delivery stage');
select pg_temp.spec_activate(3, true, pg_temp.spec_id(30), (select id from pr_gate));
create temp table delivery_spec as select * from pg_temp.spec_create(100);
select is((select specification_stage_id from public.sessions where id=(select session_id from delivery_spec)), pg_temp.spec_id(11),
  'the first admitted stage is pinned for a delivery-capable definition');
select pg_temp.spec_activate(4, true, pg_temp.spec_id(30), single_stage=>true);
\ir fixtures/session_specification_admission.psql
create temp table first_spec_run as select pg_temp.spec_start('main') id;
select throws_ok($q$select pg_temp.spec_prepare((select id from first_spec_run),'Code should never be delivered',repeat('b',40))$q$,
  '23514', 'Specification publication requires unchanged source from the exact execution attempt.', 'specification refuses changed source before staging remote work');
select throws_ok($q$select pg_temp.spec_prepare((select id from first_spec_run),pg_temp.spec_marker(repeat('x',801)))$q$,
  '23514', 'Specification clarification must be one question of at most 800 characters.', 'an overlong directive never becomes a durable publication');
select throws_ok($q$select pg_temp.spec_prepare((select id from first_spec_run),'<!-- wallie-clarification: ["invalid"] -->')$q$,
  '23514', 'Specification clarification must be one question of at most 800 characters.', 'a malformed explicit directive never becomes an empty artifact');
select ok(pg_temp.spec_publish((select id from first_spec_run),pg_temp.spec_marker('What deadline applies?')),
  'the exact owned attempt publishes a reviewable draft and one question');
create temp table first_question as select * from public.session_specification_clarifications where session_id=(select session_id from main_spec);
select ok((select status='pending' and ordinal=1 and run_id=(select id from first_spec_run) and attempt_count=1
  and question='What deadline applies?' from first_question), 'the pending clarification has exact artifact and producing attempt provenance');

set local request.jwt.claim.role='authenticated';
create temp table clarification_inbox as select public.get_factory_inbox(pg_temp.spec_id(2),pg_temp.spec_factory()) snapshot;
select is((select snapshot->'counts' from clarification_inbox),'{"review":0,"clarification":1}'::jsonb,
  'a pending clarification replaces the duplicate approval item in the Inbox');
select ok((select inbox.snapshot->'items'->0 @> jsonb_build_object(
  'kind','clarification','clarificationId',question.id,'artifactId',question.artifact_id,
  'artifactVersion',question.artifact_version,'sourceLabel',message.author_label)
  from clarification_inbox inbox cross join first_question question
  join public.session_conversation_messages message on message.artifact_id=question.artifact_id and message.kind='review_ready'),
  'the Inbox uses the exact question and source without carrying the clarification answer or body');
set local request.jwt.claim.role='service_role';

insert into public.sessions(id,workspace_id,factory_id,number,title,pipeline_id,current_stage_id,phase_status)
select pg_temp.spec_id(n),pg_temp.spec_id(2),pg_temp.spec_factory(),n,'Newer review ' || n,
  pg_temp.spec_id(10),pg_temp.spec_id(11),'in_progress'
from generate_series(1001,1026) n;
insert into public.session_selected_stages(session_id,workspace_id,stage_id)
select id,workspace_id,current_stage_id from public.sessions where workspace_id=pg_temp.spec_id(2)
  and number between 1001 and 1026 on conflict do nothing;
insert into public.session_artifacts(id,workspace_id,session_id,stage_id,stage_slug,version,artifact_json,created_at)
select pg_temp.spec_id(number+100),workspace_id,id,current_stage_id,'investigate',1,'"Newer review"'::jsonb,
  (select created_at + interval '1 minute' from first_question)
from public.sessions where workspace_id=pg_temp.spec_id(2) and number between 1001 and 1026;
-- A session in review names its artifact (zz_enforce_session_review_artifact_*), so
-- review starts with the pointer.
update public.sessions set phase_status='awaiting_review',current_artifact_id=pg_temp.spec_id(number+100),
  current_artifact_version=1
where workspace_id=pg_temp.spec_id(2) and number between 1001 and 1026;
set local request.jwt.claim.role='authenticated';
select ok((public.get_factory_inbox(pg_temp.spec_id(2),pg_temp.spec_factory())->'next') <> 'null'::jsonb,
  'the mixed queue spans more than one page');
select is((select count(*) from jsonb_array_elements(
  public.get_factory_inbox(pg_temp.spec_id(2),pg_temp.spec_factory())->'items') item
  where item->>'kind'='clarification'),0::bigint,'newer reviews fill page one of the mixed queue');
create temp table filtered_clarification_inbox as
select public.get_factory_inbox(pg_temp.spec_id(2),pg_temp.spec_factory(),p_kind=>'clarification') snapshot;
select is((select snapshot->'items' from filtered_clarification_inbox),
  (select snapshot->'items' from clarification_inbox),
  'filtering before pagination surfaces the older clarification with its exact target');
select is((select snapshot->'counts' from filtered_clarification_inbox),
  '{"review":26,"clarification":1}'::jsonb,'filter counts cover the entire permitted factory queue');
select is((select snapshot->'next' from filtered_clarification_inbox),'null'::jsonb,
  'the clarification filter does not show a next page for review-only rows');
set local request.jwt.claim.role='service_role';
update public.sessions set archived_at=now()
where workspace_id=pg_temp.spec_id(2) and number between 1001 and 1026;

\ir fixtures/session_specification_clarification.psql
select ok(pg_temp.spec_publish((select id from final_spec_run),'# Final specification'),
  'the same generation can publish readable final Markdown at the cap');
select ok(exists(select 1 from public.sessions session cross join lateral public.approve_session_stage(
  session.id,session.workspace_id,session.current_stage_id,session.current_artifact_id,session.current_artifact_version,
  pg_temp.spec_id(3),'codex','gpt-5.5','code',session.artifact_review_revision) approved
  where session.id=(select session_id from main_spec) and approved.phase_status='approved'),
  'final specification approval uses the existing generic approval receipt path');
select ok(pg_temp.spec_publish(pg_temp.spec_start('ordinary'),pg_temp.spec_marker('A generic artifact may include an HTML comment.')),
  'generic stage publication preserves its ordinary behavior');
select is((select count(*) from public.session_specification_clarifications where session_id=(select session_id from ordinary_spec)),
  0::bigint,'an ordinary stage cannot create a specification clarification');

select pg_temp.spec_activate(5, true, pg_temp.spec_id(31), single_stage=>true);
create temp table budget_spec as select * from pg_temp.spec_create(103, true, array[pg_temp.spec_id(11)]);
insert into spec_targets select 'budget', session_id from budget_spec;
select ok(pg_temp.spec_publish(pg_temp.spec_start('budget'),pg_temp.spec_marker('Is the budget available?')),
  'the initial draft can publish even with no budget for revisions');
create temp table budget_question as select id from public.session_specification_clarifications where session_id=(select session_id from budget_spec);
create temp table budget_answer as select * from pg_temp.spec_answer((select id from budget_question),204,'No.');
select ok((select execution_exhausted and not replayed and feedback_batch_id is not null and job_id is null and run_id is null from budget_answer),
  'an exhausted budget keeps the canonical feedback receipt without a fabricated job');
select results_eq($q$select * from pg_temp.spec_answer((select id from budget_question),204,'No.')$q$,
  'select clarification_id,feedback_batch_id,job_id,run_id,execution_exhausted,true from budget_answer',
  'an exhausted answer replays without trying to schedule a revision');
select ok(exists(select 1 from public.session_conversation_messages where session_id=(select session_id from budget_spec)
  and author_kind='user' and body_md like '%Clarification answer: No.'),
  'an exhausted but accepted answer remains in shared conversation history');

-- Two independently authenticated connections race an answer and a cancel.
-- The cancel carries the last generation seen before the answer committed.
select pg_temp.spec_activate(6, true, pg_temp.spec_id(30));
create temp table raced_spec as select * from pg_temp.spec_create(104);
insert into spec_targets select 'race', session_id from raced_spec;
select ok(pg_temp.spec_publish(pg_temp.spec_start('race'),pg_temp.spec_marker('What should survive cancellation?')),
  'the concurrency fixture starts from an exact pending clarification');
create temp table race_question as select * from public.session_specification_clarifications where session_id=(select session_id from raced_spec);
commit;
begin;

select extensions.dblink_connect('spec_answer',coalesce(nullif(current_setting('wallie.test_db_connection',true),''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_connect('spec_cancel',coalesce(nullif(current_setting('wallie.test_db_connection',true),''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_exec('spec_cancel','set application_name = ''specification_cancel_contender''; set statement_timeout = ''15s''');
select extensions.dblink_exec('spec_answer','begin');
create temp table raced_answer as select result.* from race_question question
cross join lateral extensions.dblink('spec_answer',format($q$
  select job_id, run_id from public.answer_session_specification_clarification_once(
    %L,%L,%L,%L,%L,%L,%L,0,%L,'The reviewed answer.','codex','gpt-5.5','code')
$q$,question.workspace_id,question.factory_id,question.session_id,pg_temp.spec_id(3),question.id,
  question.artifact_id,question.artifact_version,pg_temp.spec_id(205))) result(job_id uuid,run_id uuid);
select ok((select job_id is not null and run_id is not null from raced_answer),
  'the answer owns a successor before its transaction commits');
select extensions.dblink_send_query('spec_cancel',format($q$
  select replayed from public.cancel_session_command_once(%L,%L,%L,%L,%L,repeat('b',64),%L)
$q$,workspace_id,factory_id,pg_temp.spec_id(3),session_id,pg_temp.spec_id(211),run_id)) from race_question;
create function pg_temp.wait_specification_cancel() returns boolean language plpgsql as $$
declare deadline timestamptz := clock_timestamp()+interval '5 seconds';
begin
  loop
    perform pg_stat_clear_snapshot();
    if exists(select 1 from pg_stat_activity where application_name='specification_cancel_contender' and wait_event_type='Lock') then
      return true;
    end if;
    if clock_timestamp() >= deadline then return false; end if;
    perform pg_sleep(0.01);
  end loop;
end;
$$;
select ok(pg_temp.wait_specification_cancel(),'cancellation waits behind the exact answer transaction');
select extensions.dblink_exec('spec_answer','commit');
select is((select count(*) from extensions.dblink_get_result('spec_cancel',false) result(replayed boolean)),
  0::bigint,'the stale cancel returns no receipt after the answer commits');
select is((select status::text from public.agent_jobs where id=(select job_id from raced_answer)),
  'queued','the answer’s successor survives the cancellation race');
select is((select status::text from public.agent_runs where id=(select run_id from raced_answer)),
  'queued','the successor run remains eligible after the stale cancel');
select extensions.dblink_disconnect('spec_cancel');
select extensions.dblink_disconnect('spec_answer');
delete from public.workspaces where id = pg_temp.spec_id(2);
delete from auth.users where id in (pg_temp.spec_id(1),pg_temp.spec_id(4));
select * from finish();
commit;
