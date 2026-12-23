-- Images (20261221130000): who reads an image and when, the hourly removal's
-- list, the erased account's images falling due, and the privileges.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(27);

create function pg_temp.make_user(p_id uuid, p_email text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
$$;

-- Nina and Rui: active members. Otto: inactive.
select pg_temp.make_user('c1000000-0000-4000-8000-000000000001', 'nina.media@example.com');
select pg_temp.make_user('c1000000-0000-4000-8000-000000000002', 'rui.media@example.com');
select pg_temp.make_user('c1000000-0000-4000-8000-000000000003', 'otto.media@example.com');

insert into public.account_status (user_id, is_active) values
  ('c1000000-0000-4000-8000-000000000001', true),
  ('c1000000-0000-4000-8000-000000000002', true),
  ('c1000000-0000-4000-8000-000000000003', false);

-- Sending.

select is(
  public.media_image_create(
    'c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'message', 'image/jpeg', 482113, 2048, 1536
  ) - 'expiresAt',
  '{"id":"d1000000-0000-4000-8000-000000000001","use":"message","contentType":"image/jpeg","bytes":482113,"width":2048,"height":1536}'::jsonb,
  'a member records a pending image'
);
select matches(
  (select public.media_image_create(
    'c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002', 'avatar', 'image/webp', 38410, 512, 512
  ) ->> 'expiresAt'),
  '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$',
  'its expiry is an ISO time in UTC with milliseconds'
);
select is(
  (select expires_at - created_at from public.media_images where id = 'd1000000-0000-4000-8000-000000000001'),
  interval '24 hours',
  'a pending image expires a day after it was sent'
);
select throws_ok(
  $$ select public.media_image_create(
    'c1000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000009', 'message', 'image/png', 10, 1, 1
  ) $$,
  'OGM01',
  null,
  'an inactive account cannot send an image'
);
select throws_ok(
  $$ select public.media_image_create(
    'c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000009', 'message', 'image/gif', 10, 1, 1
  ) $$,
  '23514',
  null,
  'a type media v1 does not take is refused'
);
select throws_ok(
  $$ select public.media_image_create(
    'c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000009', 'message', 'image/png', 5242881, 1, 1
  ) $$,
  '23514',
  null,
  'a file over 5 MB is refused'
);
select throws_ok(
  $$ select public.media_image_create(
    'c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000009', 'message', 'image/png', 10, 4097, 1
  ) $$,
  '23514',
  null,
  'a side over 4096 pixels is refused'
);
select throws_ok(
  $$ select public.media_image_create(
    'c1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001', 'message', 'image/png', 10, 1, 1
  ) $$,
  '23505',
  null,
  'an id is never reused'
);

-- Reading.

select is(
  public.media_image_readable('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001'),
  'image/jpeg',
  'the sender reads a pending image'
);
select is(
  public.media_image_readable('c1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001'),
  null,
  'another member cannot read a pending image'
);
select is(
  public.media_image_readable('c1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-0000000000ff'),
  null,
  'an unknown id reads as nothing'
);
select throws_ok(
  $$ select public.media_image_readable('c1000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000001') $$,
  'OGM01',
  null,
  'an inactive account cannot read an image'
);

-- The profile photo's area attaches it (its own migration); simulated here.
update public.media_images set state = 'attached' where id = 'd1000000-0000-4000-8000-000000000002';

select is(
  public.media_image_readable('c1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000002'),
  'image/webp',
  'any member reads an attached profile photo'
);

-- An image in a message, attached: readable only once its area says so.
select public.media_image_create(
  'c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000003', 'message', 'image/png', 10, 1, 1
);
update public.media_images set state = 'attached' where id = 'd1000000-0000-4000-8000-000000000003';

select is(
  public.media_image_readable('c1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000003'),
  null,
  'another member cannot read an attached message image here yet'
);

-- A pending image past its expiry.
select public.media_image_create(
  'c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000004', 'message', 'image/png', 10, 1, 1
);
update public.media_images set expires_at = now() - interval '1 minute', created_at = now() - interval '25 hours'
where id = 'd1000000-0000-4000-8000-000000000004';

select is(
  public.media_image_readable('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000004'),
  null,
  'an expired pending image is unreadable, even by its sender'
);

-- Discarding.

select is(
  public.media_image_discard('c1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001'),
  1,
  'a discard answers 1'
);
select is(
  (select state from public.media_images where id = 'd1000000-0000-4000-8000-000000000001'),
  'pending',
  'but another account''s image is left as it was'
);
select is(
  public.media_image_discard('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001'),
  1,
  'the sender discards a pending image'
);
select is(
  public.media_image_readable('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001'),
  null,
  'a deleted image is unreadable'
);

-- Removal: the expired (oldest) and the deleted image are due; the attached ones are not.

select is(
  public.media_images_due(10),
  '["d1000000-0000-4000-8000-000000000004","d1000000-0000-4000-8000-000000000001"]'::jsonb,
  'the deleted and the expired images are due, oldest first'
);
select is(public.media_images_due(1), '["d1000000-0000-4000-8000-000000000004"]'::jsonb, 'at most the limit');
select is(public.media_images_due(-5), '[]'::jsonb, 'a negative limit lists nothing');

-- Erasing Nina's account sets her images' owner to null: all of them fall due.
delete from auth.users where id = 'c1000000-0000-4000-8000-000000000001';

select is(
  (select count(*)::integer from public.media_images where user_id is null),
  4,
  'an erased account''s images lose their owner'
);
select is(
  public.media_image_readable('c1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000002'),
  null,
  'an erased account''s profile photo is unreadable at once'
);
select is(jsonb_array_length(public.media_images_due(10)), 4, 'and every one of them is due');
select is(
  public.media_image_forget(array[
    'd1000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000002',
    'd1000000-0000-4000-8000-0000000000ff'
  ]::uuid[]),
  2,
  'forget deletes the due rows it is given and counts them'
);

-- Privileges.

select ok(
  not has_function_privilege('authenticated', 'public.media_image_readable(uuid, uuid)', 'execute')
    and not has_function_privilege('anon', 'public.media_images_due(integer)', 'execute')
    and has_function_privilege('service_role', 'public.media_image_forget(uuid[])', 'execute')
    and not has_function_privilege('service_role', 'public.media_require_member(uuid)', 'execute'),
  'only the service role runs the media functions, and not the internal check'
);

select * from finish();

rollback;
