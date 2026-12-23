-- Migration: bot_message_images
--
-- Images a member attaches to a message to their bot (docs/architecture/bots.md,
-- "Images"). The browser uploads each image first through
-- `POST /api/bots/<bot id>/images`, which checks the bytes and stores them in
-- the private `bot-message-images` bucket with the service role, then inserts
-- a `ready` row here. `post_bot_message` then takes the image ids with the
-- message text and, in one transaction, appends the message with the images in
-- its payload and flips the rows to `attached`.
--
-- * Only the bot's owner reads the rows (`internal.can_access_bot`, as the
--   thread). Nothing but the service role writes them.
-- * Browsers never touch the bucket: a restrictive policy denies `anon` and
--   `authenticated` every storage operation on it; the routes proxy bytes.
-- * A `ready` image that is never sent expires after 24 hours;
--   `claim_expired_bot_message_images` leases expired rows to the worker,
--   which removes the objects and then the rows (as session attachments).
-- * An attached image lives as long as its message. Workspace deletion
--   removes the bucket prefix `<workspace id>/`.

set lock_timeout = '5s';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bot-message-images', 'bot-message-images', false, 4194304, '{image/jpeg,image/png,image/webp}')
on conflict (id) do nothing;

create policy bot_message_images_storage_proxy_only on storage.objects
  as restrictive for all to anon, authenticated
  using (bucket_id <> 'bot-message-images')
  with check (bucket_id <> 'bot-message-images');

create table public.bot_message_images (
  id uuid primary key default gen_random_uuid(),
  bot_id uuid not null,
  workspace_id uuid not null,
  owner_member_id uuid not null,
  message_id uuid constraint bot_message_images_message_id_fkey references public.bot_messages (id) on delete cascade,
  position smallint check (position is null or position between 1 and 4),
  original_filename text not null check (length(original_filename) between 1 and 255),
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes bigint not null check (size_bytes between 1 and 4194304),
  storage_path text not null unique,
  status text not null default 'ready' check (status in ('ready', 'attached', 'deleting')),
  expires_at timestamptz,
  delete_claimed_at timestamptz,
  attached_at timestamptz,
  created_at timestamptz not null default now(),
  constraint bot_message_images_bot_id_workspace_id_fkey foreign key (bot_id, workspace_id)
    references public.bots (id, workspace_id) on delete cascade,
  constraint bot_message_images_lifecycle_check check (
    (status in ('ready', 'deleting') and message_id is null and position is null
      and expires_at is not null and attached_at is null
      and ((status = 'ready' and delete_claimed_at is null)
        or (status = 'deleting' and delete_claimed_at is not null)))
    or (status = 'attached' and message_id is not null and position is not null
      and expires_at is null and delete_claimed_at is null and attached_at is not null)
  )
);

comment on table public.bot_message_images is
  'Images attached to a member''s bot message. Uploaded ready by the images route (service role), attached only by post_bot_message.';

create index bot_message_images_bot_idx on public.bot_message_images (bot_id, created_at);
create index bot_message_images_message_idx on public.bot_message_images (message_id)
  where message_id is not null;
create index bot_message_images_cleanup_idx on public.bot_message_images (status, expires_at)
  where message_id is null;
create unique index bot_message_images_message_position_idx
  on public.bot_message_images (message_id, position) where message_id is not null;

alter table public.bot_message_images enable row level security;
revoke all on table public.bot_message_images from public, anon, authenticated;
grant select on table public.bot_message_images to authenticated;
grant select, insert, update, delete on table public.bot_message_images to service_role;

create policy bot_message_images_owner_read on public.bot_message_images
  for select to authenticated using (internal.can_access_bot(bot_id));

-- Uploads into the bucket are refused once the workspace is being deleted, as
-- for the other workspace-owned buckets.
create or replace function internal.guard_workspace_storage_admission() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
declare owner_id uuid; upload public.workspace_resource_operations;
begin
  if new.bucket_id in ('workspace-avatars','session-attachments','session-source-checkpoints','session-validation-evidence',
    'factory-workflow-usage-recovery','bot-message-images') then
    owner_id:=split_part(new.name,'/',1)::uuid;
    perform internal.assert_workspace_accepts_work(owner_id);
  end if;
  if new.bucket_id='session-source-checkpoints' and split_part(new.name,'/',2) like '%-retry-%.bundle'
    and (tg_op='INSERT' or new.name is distinct from old.name or new.bucket_id is distinct from old.bucket_id
      or new.version is distinct from old.version) then
    -- Share the reservation row lock with transfer and orphan cleanup. An
    -- upload finishing after either owner has won cannot recreate the path.
    select * into upload from public.workspace_resource_operations op
    where op.workspace_id=owner_id and op.kind='upload' and op.storage_bucket=new.bucket_id
      and op.resource_id=new.name for update;
    if not found or upload.settled_at is not null or upload.recovery_after<=clock_timestamp() then
      raise exception 'Retry checkpoint upload reservation is not active.' using errcode='23514';
    end if;
  end if;
  return new;
end;
$$;

-- post_bot_message gains the ids of up to four ready images. A repeat of a
-- request id must repeat the body and the image ids (in order), or P0005.
-- More than four images, a repeated id, or an image that is not this bot's
-- ready, unexpired upload is P0006.
-- The only caller is the messages route, which this change moves to the
-- four-argument version; keeping both would make two-argument-name calls ambiguous.
-- squawk-ignore ban-drop-function
drop function public.post_bot_message(uuid, text, uuid);

create function public.post_bot_message(
  p_bot_id uuid,
  p_body_md text,
  p_request_id uuid,
  p_image_ids uuid[] default '{}'::uuid[]
)
returns public.bot_messages
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  bot public.bots;
  prior public.bot_messages;
  turn_id uuid;
  image_ids uuid[] := coalesce(p_image_ids, '{}'::uuid[]);
  images jsonb := '[]'::jsonb;
  locked integer;
  appended public.bot_messages;
begin
  if auth.uid() is null or p_bot_id is null then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  if cardinality(image_ids) > 4 or array_position(image_ids, null) is not null
    or (select count(distinct id) from unnest(image_ids) id) <> cardinality(image_ids) then
    raise exception 'A message takes up to four different images.' using errcode = 'P0006';
  end if;
  -- Authorize before locking, so a caller who is not the owner never holds the
  -- bot row. The owner and workspace of a bot never change.
  select b.* into bot from public.bots b where b.id = p_bot_id;
  if not found then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  perform 1 from public.workspace_members member
  where member.id = bot.owner_member_id and member.workspace_id = bot.workspace_id
    and member.user_id = auth.uid() and member.kind = 'human' and member.is_active
  for share;
  if not found then
    raise exception 'Bot is unavailable.' using errcode = '42501';
  end if;
  select b.* into strict bot from public.bots b where b.id = p_bot_id for no key update;

  select message.* into prior from public.bot_messages message
  where message.bot_id = bot.id and message.request_id = p_request_id;
  if found then
    if prior.author <> 'user' or prior.body_md is distinct from p_body_md
      or coalesce((select array_agg((image->>'id')::uuid order by ordinality)
          from jsonb_array_elements(coalesce(prior.payload->'images', '[]'::jsonb)) with ordinality as item(image, ordinality)),
        '{}'::uuid[]) is distinct from image_ids then
      raise exception 'This message request id was already used for different input.' using errcode = 'P0005';
    end if;
    return prior;
  end if;

  if bot.status = 'archived' then
    raise exception 'Bot is archived.' using errcode = 'P0003';
  end if;
  if p_body_md is null or btrim(p_body_md, E' \t\r\n') = '' or length(p_body_md) > 16000 then
    raise exception 'A message needs between 1 and 16000 characters.' using errcode = '22023';
  end if;

  if cardinality(image_ids) > 0 then
    -- Lock every named image; each must be this bot's, uploaded by its owner,
    -- ready and unexpired. Anything else (expired, sent, removed) is P0006.
    select count(*) into locked from (
      select 1 from public.bot_message_images image
      where image.id = any(image_ids) and image.bot_id = bot.id
        and image.owner_member_id = bot.owner_member_id and image.workspace_id = bot.workspace_id
        and image.status = 'ready' and image.expires_at > now()
      order by image.id
      for update
    ) usable;
    if locked <> cardinality(image_ids) then
      raise exception 'An image is no longer available. Remove it and attach it again.' using errcode = 'P0006';
    end if;
    select jsonb_agg(jsonb_build_object(
        'id', image.id, 'fileName', image.original_filename,
        'contentType', image.content_type, 'sizeBytes', image.size_bytes)
      order by item.ordinality)
    into images
    from unnest(image_ids) with ordinality as item(id, ordinality)
    join public.bot_message_images image on image.id = item.id;
  end if;

  -- Also when the message joins an existing queued turn, which skips the
  -- bot_turns admission trigger.
  perform internal.assert_workspace_accepts_work(bot.workspace_id);

  turn_id := internal.enqueue_bot_turn(bot, 'user_message');
  appended := internal.append_bot_message(bot, turn_id, p_request_id, 'user', 'message', p_body_md,
    case when cardinality(image_ids) > 0 then jsonb_build_object('images', images) else '{}'::jsonb end);

  if cardinality(image_ids) > 0 then
    update public.bot_message_images image
    set status = 'attached', message_id = appended.id, position = item.ordinality,
      expires_at = null, attached_at = now()
    from unnest(image_ids) with ordinality as item(id, ordinality)
    where image.id = item.id;
  end if;
  return appended;
end;
$$;
revoke all on function public.post_bot_message(uuid, text, uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.post_bot_message(uuid, text, uuid, uuid[]) to authenticated;

-- Leases unsent images that expired (or whose earlier lease went stale) to
-- the worker's cleanup, which removes the objects and then the rows.
create function public.claim_expired_bot_message_images(max_count integer default 100)
returns table (id uuid, storage_path text, delete_claimed_at timestamptz)
    language sql security definer
    set search_path to ''
    as $$
  with candidates as (
    select image.id
    from public.bot_message_images image
    where image.message_id is null
      and (
        (image.status = 'ready' and image.expires_at <= now())
        or (image.status = 'deleting' and image.delete_claimed_at <= now() - interval '15 minutes')
      )
    order by coalesce(image.delete_claimed_at, image.expires_at), image.id
    limit greatest(1, least(coalesce(max_count, 100), 500))
    for update skip locked
  )
  update public.bot_message_images image
  set status = 'deleting', delete_claimed_at = now()
  from candidates
  where image.id = candidates.id
  returning image.id, image.storage_path, image.delete_claimed_at
$$;
revoke all on function public.claim_expired_bot_message_images(integer) from public, anon, authenticated, service_role;
grant execute on function public.claim_expired_bot_message_images(integer) to service_role;
