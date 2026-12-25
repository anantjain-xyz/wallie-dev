-- Migration: keep_hold_releases_of_deleted_members
--
-- `session_review_hold_releases.member_id` restricted the deletion of its
-- member, so deleting an auth user (whose memberships are deleted with it)
-- failed with a foreign key error once the member had released a review hold.
--
-- Like the other audit records, a release now outlives its member with a null
-- `member_id`. Releases stay immutable otherwise: the trigger allows only that
-- one change, and only after the member is gone.

set lock_timeout = '5s';

-- Every insert sets a member; only the deletion of that member clears it, and no client reads the column.
-- squawk-ignore ban-drop-not-null
alter table public.session_review_hold_releases alter column member_id drop not null;

CREATE OR REPLACE FUNCTION internal.guard_session_review_hold_release()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if new.member_id is null and to_jsonb(new) - 'member_id' = to_jsonb(old) - 'member_id'
    and not exists (select 1 from public.workspace_members member where member.id = old.member_id) then
    return new;
  end if;
  raise exception 'Review hold releases are immutable.' using errcode='23514';
end;
$function$;

-- The next statement adds the same reference with another delete action.
-- squawk-ignore ban-drop-constraint
alter table public.session_review_hold_releases drop constraint session_review_hold_releases_member_id_fkey;
alter table public.session_review_hold_releases
  add constraint session_review_hold_releases_member_id_fkey foreign key (member_id)
    references public.workspace_members(id) on delete set null not valid;
-- The table is small: one row per review that a member opened early.
-- squawk-ignore constraint-missing-not-valid
alter table public.session_review_hold_releases validate constraint session_review_hold_releases_member_id_fkey;
