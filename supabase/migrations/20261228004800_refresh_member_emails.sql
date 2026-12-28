-- Migration: refresh_member_emails
--
-- When a person's sign-in email changed, `ensure_own_profile` stored the new
-- address on the profile but not on their workspace memberships. The Members
-- list reads the membership, so co-workers kept seeing the old address, and
-- inviting the new one was not recognized as an existing member.
--
-- `ensure_own_profile` now also refreshes the email of the caller's active
-- memberships from the Auth account, lower-cased as invitation acceptance
-- stores it. The rest of its body, its signature and its grants are unchanged.
-- The update below corrects memberships that are already behind. Inactive
-- memberships keep the address the workspace already had; accepting a new
-- invitation refreshes them.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.ensure_own_profile(actor_email text DEFAULT NULL::text, actor_full_name text DEFAULT NULL::text, actor_avatar_url text DEFAULT NULL::text)
 RETURNS profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor_user_id uuid := auth.uid();
  verified_email text;
  normalized_full_name text := nullif(btrim(actor_full_name), '');
  saved_profile public.profiles%rowtype;
begin
  if actor_user_id is null then
    raise exception 'Authenticated user required to ensure a profile'
      using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(actor_user_id::text, 0)
  );

  -- actor_email is accepted for compatibility and deliberately not used.
  select nullif(btrim(auth_user.email), '')
  into verified_email
  from auth.users auth_user
  where auth_user.id = actor_user_id;

  if normalized_full_name is not null
    and char_length(normalized_full_name) > 100 then
    normalized_full_name := null;
  end if;

  insert into public.profiles as profile (
    id,
    primary_email,
    full_name,
    avatar_url
  )
  values (
    actor_user_id,
    verified_email,
    normalized_full_name,
    nullif(btrim(actor_avatar_url), '')
  )
  on conflict (id)
  do update
    set primary_email = coalesce(excluded.primary_email, profile.primary_email),
        full_name = coalesce(nullif(btrim(profile.full_name), ''), excluded.full_name),
        avatar_url = case
          when profile.avatar_overridden then profile.avatar_url
          else coalesce(excluded.avatar_url, profile.avatar_url)
        end
  returning * into saved_profile;

  if nullif(btrim(saved_profile.full_name), '') is not null
    and char_length(btrim(saved_profile.full_name)) <= 100 then
    update public.workspace_members
    set full_name = btrim(saved_profile.full_name)
    where user_id = actor_user_id
      and kind = 'human'
      and nullif(btrim(full_name), '') is null;
  end if;

  update public.workspace_members
  set avatar_url = saved_profile.avatar_url
  where user_id = actor_user_id
    and kind = 'human'
    and avatar_url is distinct from saved_profile.avatar_url;

  -- Co-workers read the membership email. Compare it with the Auth email rather
  -- than with the profile, so a membership left behind earlier catches up too. A
  -- workspace the person was removed from does not learn a new address.
  if verified_email is not null then
    update public.workspace_members
    set email = lower(verified_email)
    where user_id = actor_user_id
      and kind = 'human'
      and is_active
      and email is distinct from lower(verified_email);
  end if;

  return saved_profile;
end;
$function$;

update public.workspace_members member
set email = lower(btrim(auth_user.email))
from auth.users auth_user
where auth_user.id = member.user_id
  and member.kind = 'human'
  and member.is_active
  and nullif(btrim(auth_user.email), '') is not null
  and member.email is distinct from lower(btrim(auth_user.email));
