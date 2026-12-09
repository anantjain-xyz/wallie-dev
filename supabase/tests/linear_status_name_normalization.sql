-- Linear status names normalize in SQL exactly as normalizeLinearStatusName()
-- does in src/lib/linear-routing/contracts.ts (String.prototype.trim(),
-- toLowerCase(), /\s+/g -> ' '). src/lib/linear-routing/status-name.sql-parity.test.ts
-- reads the cases between the markers below and checks TypeScript returns the
-- same expected value for each input. Inputs are E'' strings using only \t,
-- \n, \r, and \uXXXX escapes, so the parity test can decode them as JSON.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
set local "request.jwt.claim.role" = 'service_role';

create temp table status_name_cases(input text not null, expected text not null);
insert into status_name_cases(input, expected) values
  -- linear-status-cases:begin
  (E'Done', 'done'),
  (E'  In   Progress  ', 'in progress'),
  (E' Done\t', 'done'),
  (E'\tIn Review\n', 'in review'),
  (E'\r\nRework\r\n', 'rework'),
  (E'\u000bTodo\u000c', 'todo'),
  (E' Done ', 'done'),
  (E'﻿Backlog', 'backlog'),
  (E'In Review', 'in review'),
  (E'In\t   Review', 'in review'),
  (E'   Merging  　', 'merging'),
  (E' Canceled ', 'canceled'),
  (E'　In Progress　', 'in progress'),
  (E'​Done', E'​done'),
  (E'Done\u0085', E'done\u0085'),
  (E'᠎Done', E'᠎done'),
  (E'\t  　', ''),
  (E'QA – Ready', E'qa – ready')
  -- linear-status-cases:end
;

select is_empty(
  $$select input, expected, internal.normalize_linear_status_name(input) as actual
    from status_name_cases
    where internal.normalize_linear_status_name(input) is distinct from expected$$,
  'SQL normalizes every case to the value TypeScript produces'
);
select is(internal.normalize_linear_status_name(null), null, 'a null status name stays null');
select ok(
  not has_function_privilege('authenticated', 'internal.normalize_linear_status_name(text)', 'EXECUTE')
    and not has_function_privilege('anon', 'internal.normalize_linear_status_name(text)', 'EXECUTE')
    and has_function_privilege('service_role', 'internal.normalize_linear_status_name(text)', 'EXECUTE'),
  'only the service role, which runs Linear routing, can execute the helper'
);

-- End to end: the deciding RPC routes a padded status the way the reconciler
-- classifies it.
insert into internal.workspace_issue_counters as counters(workspace_id, last_issue_number)
select 'b1b2c3d4-0001-4000-8000-000000000001'::uuid, coalesce(max(number), 0)
from public.sessions where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'
on conflict (workspace_id) do update
  set last_issue_number = greatest(counters.last_issue_number, excluded.last_issue_number);
create temp table status_pipeline as
with inserted as (
  insert into public.pipelines(workspace_id, name)
  values ('b1b2c3d4-0001-4000-8000-000000000001', 'Linear status normalization') returning id
) select id from inserted;
insert into public.pipeline_stages(pipeline_id, workspace_id, position, slug, name, prompt_template_md)
select id, 'b1b2c3d4-0001-4000-8000-000000000001'::uuid, position, slug, slug, slug
from status_pipeline cross join (values (1, 'plan'), (2, 'build')) stages(position, slug);
create temp table status_session as select * from public.create_session_with_first_job(
  'b1b2c3d4-0001-4000-8000-000000000001', 'c1b2c3d4-0001-4000-8000-000000000001',
  'Linear status normalization', 'Route padded statuses', 'codex', 'gpt-5.5', 'TEST-STATUS', null, null,
  (select id from status_pipeline));

create function pg_temp.route(span integer, status text)
returns table(outcome text, job_ids uuid[], run_ids uuid[], job_id uuid, run_id uuid) language sql as $$
  select * from public.apply_linear_session_transition(
    (select session_id from status_session), 'b1b2c3d4-0001-4000-8000-000000000001', 'TEST-STATUS',
    (select updated_at from public.sessions where id = (select session_id from status_session)),
    (select updated_at from public.workspace_linear_routing
      where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001'),
    'span-' || span, now() + span * interval '1 second', 'state-' || span,
    now() + span * interval '1 second', status, 'codex', 'gpt-5.5', 'project');
$$;

-- Mapping entries normalize too: a mapping saved with a trailing NBSP still
-- matches.
update public.workspace_linear_routing
set status_mappings = status_mappings
  || jsonb_build_object('rework', jsonb_build_array('Rework'),
    'in_review', jsonb_build_array(E'In Review\u00a0'))
where workspace_id = 'b1b2c3d4-0001-4000-8000-000000000001';
select is((select outcome from pg_temp.route(1, E'In Review\t')), 'observed',
  'a padded In Review status is observed');
select is(
  (select routing_config ->> 'route' from internal.session_linear_transition_receipts
    where session_id = (select session_id from status_session)),
  'in_review', 'the receipt records the in_review route for a padded In Review status');
select is((select outcome from pg_temp.route(2, E' Rework\t')), 'routed',
  'a status padded with NBSP and a tab routes to Rework');
select is(
  (select routing_config ->> 'route' from internal.session_linear_transition_receipts
    where session_id = (select session_id from status_session)),
  'rework', 'the receipt records the rework route');
select is((select outcome from pg_temp.route(2, E'Rework　')), 'duplicate',
  'the same span under a differently padded name is the same route');
select throws_ok(
  $$select * from pg_temp.route(3, E'\t  ')$$,
  '22023', 'A coherent Linear state span is required',
  'a status of only whitespace is rejected like an empty one'
);

select * from finish();
rollback;
