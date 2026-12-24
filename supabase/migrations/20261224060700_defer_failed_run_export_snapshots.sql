-- Migration: defer_failed_run_export_snapshots
--
-- `claim_run_export` builds the snapshot inside the claim. A snapshot that
-- passed the API statement timeout rolled the whole claim back, so the same
-- export stayed first in the queue and blocked every other workspace until it
-- expired. The claim now keeps a failed snapshot attempt: the export moves
-- behind the others and fails with `build_timeout` after three attempts. The
-- signature, result and grants are unchanged, so a running worker needs no
-- update.

set lock_timeout = '5s';

alter table public.run_exports
  add column snapshot_attempts smallint not null default 0;

create or replace function public.claim_run_export()
 returns table(export_id uuid, workspace_id uuid, lease_token uuid, snapshot_at timestamp with time zone, next_ordinal bigint, status text)
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  candidate uuid;
  job public.run_exports;
begin
  select e.id into candidate from public.run_exports e
  join public.workspaces w on w.id = e.workspace_id and w.deletion_requested_at is null
  where e.status in ('queued', 'running') and e.expires_at > clock_timestamp()
    and coalesce(internal.run_export_source_expiry(e) > clock_timestamp(), true)
    and e.ready_at <= clock_timestamp()
    and (e.lease_expires_at is null or e.lease_expires_at <= clock_timestamp())
  order by e.ready_at, e.requested_at, e.id
  limit 1 for no key update of w skip locked;
  if not found then return; end if;

  select * into strict job from public.run_exports e where e.id = candidate for update;
  if job.status not in ('queued', 'running') or job.expires_at <= clock_timestamp()
    or job.ready_at > clock_timestamp() or job.lease_expires_at > clock_timestamp() then
    return;
  end if;
  if job.snapshot_at is null then
    begin
      job.snapshot_at := clock_timestamp();
      select x.item_count, x.source_expires_at, x.snapshot_visibility
        into job.item_count, job.source_expires_at, job.snapshot_visibility
      from internal.snapshot_run_export(job) x;
    -- `others` does not include the cancellation that a statement timeout raises.
    exception when query_canceled or others then
      raise warning 'Run export % snapshot attempt % failed: % (%)',
        candidate, job.snapshot_attempts + 1, sqlerrm, sqlstate;
      -- Only the partial snapshot is undone. Recording the attempt lets the
      -- next claim reach another workspace.
      if job.snapshot_attempts >= 2 then
        update public.run_exports e set status = 'failed', failure_code = 'build_timeout',
          snapshot_attempts = e.snapshot_attempts + 1, expires_at = clock_timestamp(),
          lease_token = null, lease_expires_at = null
        where e.id = candidate;
      else
        update public.run_exports e set snapshot_attempts = e.snapshot_attempts + 1,
          ready_at = clock_timestamp() + (e.snapshot_attempts + 1) * interval '5 minutes'
        where e.id = candidate;
      end if;
      return;
    end;
  end if;

  return query update public.run_exports e set status = 'running', lease_token = gen_random_uuid(),
    lease_expires_at = clock_timestamp() + interval '2 minutes',
    snapshot_at = job.snapshot_at, snapshot_visibility = job.snapshot_visibility,
    item_count = job.item_count, source_expires_at = job.source_expires_at
  where e.id = candidate
  returning e.id, e.workspace_id, e.lease_token, e.snapshot_at, e.next_ordinal, e.status;
end;
$function$;
