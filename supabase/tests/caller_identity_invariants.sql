-- Identity stored for a signed-in caller. All fixtures roll back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.ci_id(slot integer) returns uuid language sql immutable as $$
  select ('e56fbc8b-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;
-- 240 callers. The account email is present, padded, blank or missing; the claimed one is absent,
-- blank, the caller's own, another account's, or invented; half already have a profile.
create temp table caller as
select slot, pg_temp.ci_id(slot) as id,
  case slot % 4 when 0 then null when 1 then 'own-' || slot || '@example.test'
    when 2 then ' own-' || slot || '@example.test ' else repeat(' ', slot) end as account_email,
  case slot % 6 when 0 then null when 1 then '  ' when 2 then 'own-' || slot || '@example.test'
    when 3 then 'own-' || (slot % 240 + 1) || '@example.test' when 4 then ' ' || md5(slot::text) || '@evil.test '
    else 'admin@wallie.test' end as claimed_email,
  case when slot % 5 < 2 then 'kept-' || slot || '@example.test' end as saved_email,
  slot % 5 < 3 as has_profile
from generate_series(1, 240) slot;
insert into auth.users(id, email) select id, account_email from caller;
insert into public.profiles(id, primary_email) select id, saved_email from caller where has_profile
on conflict (id) do update set primary_email = excluded.primary_email;
create temp table saved_profile(slot integer, returned_email text);
do $$
declare target record; result public.profiles%rowtype;
begin
  for target in select * from caller order by slot loop
    perform set_config('request.jwt.claims',
        json_build_object('role', 'authenticated', 'sub', target.id)::text, true),
      set_config('request.jwt.claim.sub', target.id::text, true);
    perform set_config('role', 'authenticated', true);
    result := public.ensure_own_profile(target.claimed_email, 'Caller', null);
    perform set_config('role', 'postgres', true);
    insert into saved_profile values (target.slot, result.primary_email);
  end loop;
end;
$$;

-- Fix: e56fbc8b (#1139)
select is_empty($$
  select caller.slot, claimed_email, returned_email, profile.primary_email as stored, account_email, saved_email
  from caller join saved_profile using (slot) left join public.profiles profile on profile.id = caller.id
  where row(returned_email, profile.primary_email) is distinct from
    row(coalesce(nullif(btrim(account_email), ''), saved_email), coalesce(nullif(btrim(account_email), ''), saved_email))
$$, 'a profile keeps the signed-in account''s email, or the saved one, whatever email the caller claims');

select * from finish();
rollback;
