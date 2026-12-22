-- The profile photo (migration 20261222180000, profile v1 reading 13): only
-- the account's own pending avatar image becomes the photo, any member reads
-- it, and a new photo or a removal deletes the previous one at once.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(14);

create function pg_temp.make_user(p_id uuid, p_email text, p_active boolean)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, p_active);
$$;

create function pg_temp.image(p_id uuid, p_user uuid, p_use text, p_expires interval)
returns void
language sql
as $$
  insert into public.media_images (id, user_id, use, content_type, bytes, width, height, expires_at)
  values (p_id, p_user, p_use, 'image/webp', 100, 512, 512, now() + p_expires);
$$;

-- Lia sets photos; Rui is another member; Eva is inactive.
select pg_temp.make_user('e6000000-0000-4000-8000-000000000001', 'lia.photo@example.com', true);
select pg_temp.make_user('e6000000-0000-4000-8000-000000000002', 'rui.photo@example.com', true);
select pg_temp.make_user('e6000000-0000-4000-8000-000000000003', 'eva.photo@example.com', false);

select pg_temp.image('f6000000-0000-4000-8000-000000000001', 'e6000000-0000-4000-8000-000000000001', 'avatar', '1 day');
select pg_temp.image('f6000000-0000-4000-8000-000000000002', 'e6000000-0000-4000-8000-000000000001', 'avatar', '1 day');
select pg_temp.image('f6000000-0000-4000-8000-000000000003', 'e6000000-0000-4000-8000-000000000001', 'message', '1 day');
select pg_temp.image('f6000000-0000-4000-8000-000000000004', 'e6000000-0000-4000-8000-000000000001', 'avatar', '-1 minute');
select pg_temp.image('f6000000-0000-4000-8000-000000000005', 'e6000000-0000-4000-8000-000000000002', 'avatar', '1 day');

select is(
  public.profile_photo_get('e6000000-0000-4000-8000-000000000001'),
  '{"imageId": null}'::jsonb,
  'an account starts with no photo, even with no profile row'
);

select is(
  public.profile_photo_set('e6000000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-000000000001'),
  '{"imageId": "f6000000-0000-4000-8000-000000000001"}'::jsonb,
  'its own pending avatar image becomes the photo'
);
select is(
  public.media_image_readable('e6000000-0000-4000-8000-000000000002', 'f6000000-0000-4000-8000-000000000001'),
  'image/webp',
  'and another member reads it at once'
);
select is(
  public.profile_photo_set('e6000000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-000000000001'),
  '{"imageId": "f6000000-0000-4000-8000-000000000001"}'::jsonb,
  'the same photo again changes nothing'
);

select is(
  public.profile_photo_set('e6000000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-000000000003'),
  '{"unusable": true}'::jsonb,
  'a message image cannot be the photo'
);
select is(
  public.profile_photo_set('e6000000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-000000000004'),
  '{"unusable": true}'::jsonb,
  'nor an expired one'
);
select is(
  public.profile_photo_set('e6000000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-000000000005'),
  '{"unusable": true}'::jsonb,
  'nor another account''s'
);
select is(
  public.profile_photo_set('e6000000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-0000000000ff'),
  '{"unusable": true}'::jsonb,
  'nor an unknown id'
);
select is(
  public.profile_photo_get('e6000000-0000-4000-8000-000000000001'),
  '{"imageId": "f6000000-0000-4000-8000-000000000001"}'::jsonb,
  'and a refusal keeps the photo'
);

select public.profile_photo_set('e6000000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-000000000002');

select is(
  (select state from public.media_images where id = 'f6000000-0000-4000-8000-000000000001'),
  'deleted',
  'a new photo deletes the previous one'
);
select is(
  public.media_image_readable('e6000000-0000-4000-8000-000000000002', 'f6000000-0000-4000-8000-000000000001'),
  null,
  'which nobody reads any more'
);

select is(
  public.profile_photo_set('e6000000-0000-4000-8000-000000000001', null),
  '{"imageId": null}'::jsonb,
  'null removes the photo'
);
select is(
  (select state from public.media_images where id = 'f6000000-0000-4000-8000-000000000002'),
  'deleted',
  'and deletes it'
);

select throws_ok(
  $$ select public.profile_photo_get('e6000000-0000-4000-8000-000000000003') $$,
  'OGP02',
  null,
  'an inactive account has no profile photo'
);

select * from finish();

rollback;
