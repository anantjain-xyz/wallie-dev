begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

-- Exercise the actual fresh seed, without repairing its relationships in the test.
create temp table demo_sessions as
select s.* from public.sessions s
join public.workspaces w on w.id = s.workspace_id
where w.slug = 'acme-corp' and s.number between 1 and 18;

select is((select count(*) from demo_sessions), 18::bigint,
  'the complete 18-session demo fixture is present');

select set_config('request.jwt.claim.sub',
  (select id::text from auth.users where email = 'anant@example.com'), true);
select is((select count(*) from demo_sessions s
  where jsonb_array_length(public.get_session_detail_page('acme-corp', s.number)
    #> '{session,pipeline,stages}') = 4),
  18::bigint, 'the authenticated detail endpoint exposes all four stages for every demo session');

select is((select count(*) from demo_sessions session
  where session.current_artifact_version>0 and not exists (
    select 1 from public.session_artifacts artifact where artifact.id=session.current_artifact_id
      and artifact.session_id=session.id and artifact.workspace_id=session.workspace_id
      and artifact.stage_id=session.current_stage_id and artifact.version=session.current_artifact_version
  )),0::bigint,'seeded publications carry their exact current artifact identity');

select * from finish();
rollback;
