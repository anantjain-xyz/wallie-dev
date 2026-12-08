-- The worker calls this maintenance RPC about once a minute. Its admission
-- query joins about thirteen relations through
-- internal.factory_benchmark_evaluation_outputs. Postgres spends about 0.5 s
-- planning that query and under 1 ms running it on empty benchmark tables.
-- PL/pgSQL keeps using custom plans for the LIMIT parameter, so every call
-- pays the planning cost again.
--
-- Each pass works only on rows joined to a schedule in one state. The cancel
-- pass needs a 'canceled' schedule, and the admission pass needs an 'active'
-- schedule. When no schedule is in that state, the pass cannot match a row.
-- A single-table EXISTS probe on the small schedule table lets us skip the
-- pass without planning its query.
--
-- The guards live in this public wrapper. The internal passes have no other
-- callers, and their bodies stay byte-for-byte unchanged. Authorization and
-- argument validation still run before any early return. The cancel pass still
-- runs before the admission probe, so the probe sees the cancel pass's writes,
-- as the admission query did before. Results, grants, the search_path setting,
-- and SECURITY DEFINER do not change. The internal function keeps its 100 ms
-- lock_timeout.
create or replace function public.reconcile_factory_benchmark_evaluations(p_limit integer default 25)
returns integer language plpgsql security definer set search_path = '' as $$
begin
  perform internal.assert_checkpoint_publication_service();
  if not coalesce(p_limit between 1 and 100, false) then
    raise exception 'Invalid benchmark evaluation batch size.' using errcode = '22023';
  end if;
  if exists (select 1 from public.factory_benchmark_schedules schedule where schedule.state = 'canceled') then
    perform internal.cancel_factory_benchmark_evaluation_jobs(p_limit);
  end if;
  if not exists (select 1 from public.factory_benchmark_schedules schedule where schedule.state = 'active') then
    return 0;
  end if;
  return internal.reconcile_factory_benchmark_evaluations(p_limit);
end;
$$;

-- CREATE OR REPLACE keeps the existing ACL. Restate it so the file is
-- self-describing and re-applying it is a no-op.
revoke all on function public.reconcile_factory_benchmark_evaluations(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.reconcile_factory_benchmark_evaluations(integer) to service_role;
