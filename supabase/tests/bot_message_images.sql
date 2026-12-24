-- Images on member messages to their bot (migration 20261223221600_bot_message_images,
-- docs/architecture/bots.md, "Images"): owner-only reads, service-role-only
-- writes, a private proxy-only bucket, post_bot_message attaching up to four
-- ready images atomically and idempotently, and expiry claims for cleanup.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b1700000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', pg_temp.id(n)::text, true);
$$;
create temp table bot_ids(member_n integer primary key, bot_id uuid not null);
grant all on bot_ids to authenticated, service_role;
create function pg_temp.bot_of(member_n integer) returns uuid language sql stable as $$
  select bot_id from bot_ids where bot_ids.member_n = $1
$$;

-- W1 (101): 1 owner, 2 member. W2 (102): 3 owner.
insert into auth.users(id, email)
select pg_temp.id(n), 'bot-images-' || n || '@example.test' from generate_series(1, 3) n;
insert into public.workspaces(id, slug, name) values
  (pg_temp.id(101), 'bot-images-one', 'Bot images one'),
  (pg_temp.id(102), 'bot-images-two', 'Bot images two');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active) values
  (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true),
  (pg_temp.id(2), pg_temp.id(101), pg_temp.id(2), 'human', 'member', true),
  (pg_temp.id(3), pg_temp.id(102), pg_temp.id(3), 'human', 'owner', true);

select pg_temp.login(1);
set local role authenticated;
insert into bot_ids values (1, (public.ensure_my_bot('b1700000-0000-4000-8000-000000000101')).id);
reset role;
select pg_temp.login(2);
set local role authenticated;
insert into bot_ids values (2, (public.ensure_my_bot('b1700000-0000-4000-8000-000000000101')).id);
reset role;

-- Images 201-206 are member 1's (206 expired), 207 is member 2's.
create function pg_temp.image(n integer, member_n integer, expires timestamptz default now() + interval '1 day')
returns void language sql as $$
  insert into public.bot_message_images (id, bot_id, workspace_id, owner_member_id, original_filename,
    content_type, size_bytes, storage_path, status, expires_at)
  values (pg_temp.id($1), pg_temp.bot_of($2), pg_temp.id(101), pg_temp.id($2), 'shot-' || $1 || '.png',
    'image/png', 100 + $1, pg_temp.id(101) || '/' || pg_temp.bot_of($2) || '/' || pg_temp.id($1) || '.png',
    'ready', $3)
$$;
select pg_temp.image(n, 1) from generate_series(201, 205) n;
select pg_temp.image(206, 1, now() - interval '1 minute');
select pg_temp.image(207, 2);

-- ===========================================================================
-- Catalog
-- ===========================================================================
select ok((select relrowsecurity from pg_class where oid = 'public.bot_message_images'::regclass),
  'bot_message_images enables row level security');
select ok(not bool_or(has_table_privilege(role, 'public.bot_message_images', privilege)),
  'no browser role can write bot images directly')
from unnest(array['authenticated', 'anon']) role
cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) privilege;
select ok(not has_table_privilege('anon', 'public.bot_message_images', 'SELECT')
  and has_table_privilege('service_role', 'public.bot_message_images', 'INSERT'),
  'anon reads nothing; the service role writes');
select ok((select not public and file_size_limit = 4194304
    and allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
    from storage.buckets where id = 'bot-message-images'),
  'the bucket is private, 4 MB, PNG/JPEG/WebP');
select ok(exists (select 1 from pg_policy where polname = 'bot_message_images_storage_proxy_only'
    and polrelid = 'storage.objects'::regclass and not polpermissive),
  'a restrictive policy keeps browsers out of the bucket');
select ok(has_function_privilege('service_role', 'public.claim_expired_bot_message_images(integer)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.claim_expired_bot_message_images(integer)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.claim_expired_bot_message_images(integer)', 'EXECUTE'),
  'only the service role claims expired images');
select ok(not exists (select 1 from pg_proc where proname = 'post_bot_message'
    and pg_get_function_identity_arguments(oid) = 'p_bot_id uuid, p_body_md text, p_request_id uuid'),
  'the three-argument post_bot_message is gone');

-- ===========================================================================
-- Owner-only reads
-- ===========================================================================
select pg_temp.login(1);
set local role authenticated;
select is((select count(*) from public.bot_message_images), 6::bigint,
  'the owner reads their own bot''s images');
select is((select count(*) from public.bot_message_images where id = pg_temp.id(207)), 0::bigint,
  'the workspace owner cannot read a member''s bot images');
reset role;
select pg_temp.login(3);
set local role authenticated;
select is((select count(*) from public.bot_message_images), 0::bigint,
  'another workspace reads none');
reset role;

-- ===========================================================================
-- Attaching through post_bot_message
-- ===========================================================================
select pg_temp.login(1);
set local role authenticated;
select throws_ok(format($$select public.post_bot_message(%L, 'Five', %L, %L::uuid[])$$,
    pg_temp.bot_of(1), pg_temp.id(1001),
    array[pg_temp.id(201), pg_temp.id(202), pg_temp.id(203), pg_temp.id(204), pg_temp.id(205)]),
  'P0006', 'A message takes up to four different images.', 'a fifth image is refused');
select throws_ok(format($$select public.post_bot_message(%L, 'Twice', %L, %L::uuid[])$$,
    pg_temp.bot_of(1), pg_temp.id(1001), array[pg_temp.id(201), pg_temp.id(201)]),
  'P0006', 'A message takes up to four different images.', 'one image cannot be attached twice');
select throws_ok(format($$select public.post_bot_message(%L, 'Expired', %L, %L::uuid[])$$,
    pg_temp.bot_of(1), pg_temp.id(1001), array[pg_temp.id(206)]),
  'P0006', 'An image is no longer available. Remove it and attach it again.',
  'an expired image is refused');
select throws_ok(format($$select public.post_bot_message(%L, 'Theirs', %L, %L::uuid[])$$,
    pg_temp.bot_of(1), pg_temp.id(1001), array[pg_temp.id(207)]),
  'P0006', 'An image is no longer available. Remove it and attach it again.',
  'another member''s image cannot be attached');
select throws_ok(format($$select public.post_bot_message(%L, E' \n', %L, %L::uuid[])$$,
    pg_temp.bot_of(1), pg_temp.id(1001), array[pg_temp.id(201)]),
  '22023', 'A message needs between 1 and 16000 characters.',
  'a blank message is still refused with images');
reset role;
select is((select last_message_sequence from public.bots where id = pg_temp.bot_of(1)), 0,
  'refusals append nothing');
select is((select count(*) from public.bot_message_images where status = 'ready'), 7::bigint,
  'refusals attach nothing');

select pg_temp.login(1);
set local role authenticated;
create temp table sent as select * from public.post_bot_message(pg_temp.bot_of(1), 'What is this?',
  pg_temp.id(1001), array[pg_temp.id(202), pg_temp.id(201)]);
reset role;
select is((select payload from sent), jsonb_build_object('images', jsonb_build_array(
    jsonb_build_object('id', pg_temp.id(202), 'fileName', 'shot-202.png', 'contentType', 'image/png', 'sizeBytes', 302),
    jsonb_build_object('id', pg_temp.id(201), 'fileName', 'shot-201.png', 'contentType', 'image/png', 'sizeBytes', 301))),
  'the message payload lists the images in the order sent');
select results_eq(
  $$select id, position::integer from public.bot_message_images
    where message_id = (select id from sent) and status = 'attached' and expires_at is null
      and attached_at is not null order by position$$,
  $$values (pg_temp.id(202), 1), (pg_temp.id(201), 2)$$,
  'the images are attached to the message, in order, and no longer expire');

-- Idempotency
select pg_temp.login(1);
set local role authenticated;
select is((select id from public.post_bot_message(pg_temp.bot_of(1), 'What is this?', pg_temp.id(1001),
    array[pg_temp.id(202), pg_temp.id(201)])), (select id from sent),
  'repeating the request with the same body and images returns the stored message');
select throws_ok(format($$select public.post_bot_message(%L, 'What is this?', %L, %L::uuid[])$$,
    pg_temp.bot_of(1), pg_temp.id(1001), array[pg_temp.id(201), pg_temp.id(202)]),
  'P0005', 'This message request id was already used for different input.',
  'the same request id with the images in another order is a conflict');
select throws_ok(format($$select public.post_bot_message(%L, 'What is this?', %L)$$,
    pg_temp.bot_of(1), pg_temp.id(1001)),
  'P0005', 'This message request id was already used for different input.',
  'the same request id without its images is a conflict');
select throws_ok(format($$select public.post_bot_message(%L, 'Again', %L, %L::uuid[])$$,
    pg_temp.bot_of(1), pg_temp.id(1002), array[pg_temp.id(201)]),
  'P0006', 'An image is no longer available. Remove it and attach it again.',
  'a sent image cannot be attached to another message');
reset role;
select is((select count(*) from public.bot_turns where bot_id = pg_temp.bot_of(1)), 1::bigint,
  'replays and conflicts queue no second turn');

-- A message without images is unchanged, and an archived bot still refuses.
select pg_temp.login(1);
set local role authenticated;
select ok((select payload = '{}'::jsonb from public.post_bot_message(pg_temp.bot_of(1), 'Plain', pg_temp.id(1003))),
  'a message without images keeps an empty payload');
reset role;
update public.bots set status = 'archived' where id = pg_temp.bot_of(1);
select pg_temp.login(1);
set local role authenticated;
select throws_ok(format($$select public.post_bot_message(%L, 'Archived', %L, %L::uuid[])$$,
    pg_temp.bot_of(1), pg_temp.id(1004), array[pg_temp.id(203)]),
  'P0003', 'Bot is archived.', 'an archived bot refuses a message with images');
-- Nobody else can attach to member 1's bot.
reset role;
update public.bots set status = 'active' where id = pg_temp.bot_of(1);
select pg_temp.login(2);
set local role authenticated;
select throws_ok(format($$select public.post_bot_message(%L, 'Mine now', %L, %L::uuid[])$$,
    pg_temp.bot_of(1), pg_temp.id(1005), array[pg_temp.id(203)]),
  '42501', 'Bot is unavailable.', 'another member cannot post images to the bot');
reset role;

-- ===========================================================================
-- Expiry cleanup claims
-- ===========================================================================
create temp table claimed(id uuid, storage_path text, delete_claimed_at timestamptz);
grant all on claimed to service_role;
set local role service_role;
insert into claimed select * from public.claim_expired_bot_message_images(10);
reset role;
select results_eq($$select id from claimed$$, $$values (pg_temp.id(206))$$,
  'only the expired unsent image is claimed');
select ok((select status = 'deleting' and delete_claimed_at is not null
    from public.bot_message_images where id = pg_temp.id(206)),
  'the claim leases the row for deletion');
set local role service_role;
select is((select count(*) from public.claim_expired_bot_message_images(10)), 0::bigint,
  'a fresh lease is not claimed twice');
reset role;
select pg_temp.login(1);
set local role authenticated;
select throws_ok(format($$select public.post_bot_message(%L, 'Leased', %L, %L::uuid[])$$,
    pg_temp.bot_of(1), pg_temp.id(1006), array[pg_temp.id(206)]),
  'P0006', 'An image is no longer available. Remove it and attach it again.',
  'a leased image cannot be attached');
reset role;

-- Deleting the bot removes its image rows.
delete from public.bots where id = pg_temp.bot_of(2);
select is((select count(*) from public.bot_message_images where id = pg_temp.id(207)), 0::bigint,
  'deleting a bot removes its image rows');

select * from finish();
rollback;
