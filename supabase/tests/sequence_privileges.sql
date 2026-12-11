-- Clients draw values from these sequences through column defaults (UPDATE
-- allows nextval) but cannot read or set their state beyond that.
-- 20261220183300_revoke_production_only_grants removed the extra rights
-- production had.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select ok(
  has_sequence_privilege(role, seq, 'UPDATE')
    and not has_sequence_privilege(role, seq, 'SELECT')
    and not has_sequence_privilege(role, seq, 'USAGE'),
  format('%s has only UPDATE on %s', role, seq)
)
from unnest(array['anon', 'authenticated', 'service_role']) as role
cross join unnest(array[
  'public.factory_audit_events_id_seq',
  'public.session_stage_approval_receipts_approval_number_seq'
]) as seq;

select * from finish();
rollback;
