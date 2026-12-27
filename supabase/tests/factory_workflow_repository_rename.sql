-- A workflow's secondary repository is renamed after its branch base was pinned.
-- The fixture then admits, runs, joins and validates the branch under the new name.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
\set op651_fixture_namespace 65360000
\set op653_test_validation_seconds 600
\set op653_renamed_repository renamed-org/secondary
\ir fixtures/factory_workflow_repository_delivery.psql

select is((select pg_temp.pin_repository_base(repository_numeric_id, repeat('1',40)) from observed_repository), true,
  'a repeated observation of the renamed repository matches its pinned base');
select isnt((select repository_full_name from internal.factory_workflow_branch_repository_bases
    where repository_id = pg_temp.op651_id(62)), 'renamed-org/secondary', 'the pinned base keeps the name it was recorded with');
select is(pg_temp.finish_multi_validation(), true, 'validation of the renamed repository is sealed');
select ok((select public.claim_factory_workflow_repository_delivery(root_session_id,workspace_id,factory_id,generation,
    ownership_token,join_id,repository_id) is not null from public.list_factory_workflow_repository_deliveries()),
  'delivery to the renamed repository can be claimed');

select * from finish();
rollback;
