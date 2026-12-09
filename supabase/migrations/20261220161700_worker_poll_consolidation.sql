set local lock_timeout = '5s';

-- One request per Cursor sign-in poll.
--
-- Every Node worker polls for Cursor sign-in flows once a second so a user who
-- starts a login gets their URL quickly. Each poll used to send three to four
-- PostgREST requests (expire old flows, reclaim stale leases, look for a
-- `starting` flow, then claim it) even though sign-ins are rare. This function
-- does the same work in one call, with the same conditions and the caller's
-- clock, and returns the claimed flow or no row.
--
-- * Idle path: when no flow is `starting`, `processing` or `prompted`, nothing
--   can be expired, reclaimed or claimed, so it returns after one EXISTS probe
--   on the partial index cursor_auth_flows_one_active_per_user_idx.
-- * p_now is the worker's clock, as before: lease renewals in
--   src/lib/cursor/auth-processor.ts write claimed_at from that clock, so the
--   lease comparison stays on one clock.
-- * Claimers share the advisory lock of claim_next_worker_auth_dispatch, so
--   the multi-row expire and reclaim updates of concurrent callers (Node
--   workers and the Cloudflare dispatcher) cannot deadlock.
-- * The per-process concurrency limit stays in the worker, as before.

create or replace function public.claim_next_cursor_auth_flow(
  p_claim_token text,
  p_now timestamptz,
  p_lease_ms integer
)
returns table (id uuid, expires_at timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_flow_id uuid;
begin
  if p_claim_token is null or length(p_claim_token) = 0 or length(p_claim_token) > 500
    or p_now is null or p_lease_ms is null or p_lease_ms < 1 then
    raise exception 'Invalid Cursor sign-in claim' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.cursor_auth_flows active
    where active.status in ('starting', 'processing', 'prompted')
  ) then
    return;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('wallie/cloudflare/cursor-auth', 0));

  update public.cursor_auth_flows expired
  set status = 'expired'
  where expired.status in ('starting', 'processing', 'prompted')
    and expired.expires_at < p_now;

  update public.cursor_auth_flows stale
  set claimed_at = null, claimed_by = null, error_message = null, login_url = null,
    status = 'starting'
  where stale.status in ('processing', 'prompted')
    and stale.claimed_at < p_now - pg_catalog.make_interval(secs => p_lease_ms / 1000.0)
    and stale.expires_at > p_now;

  select pending.id into v_flow_id
  from public.cursor_auth_flows pending
  where pending.status = 'starting' and pending.expires_at > p_now
  order by pending.created_at
  limit 1
  for update skip locked;

  if v_flow_id is null then
    return;
  end if;

  return query
  update public.cursor_auth_flows claimed
  set claimed_at = p_now, claimed_by = p_claim_token, status = 'processing'
  where claimed.id = v_flow_id and claimed.status = 'starting'
  returning claimed.id, claimed.expires_at;
end;
$$;

revoke all on function public.claim_next_cursor_auth_flow(text, timestamptz, integer)
  from public, anon, authenticated;
grant execute on function public.claim_next_cursor_auth_flow(text, timestamptz, integer)
  to service_role;
