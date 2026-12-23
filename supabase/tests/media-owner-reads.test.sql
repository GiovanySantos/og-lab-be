-- media v1, reading 9 (20261223150600): an account reads its own attached
-- images, whatever area attached them, for the export of its data; nobody
-- else gains anything. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(6);

create function pg_temp.make_user(p_id uuid, p_email text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
$$;

-- Lia and Teo: active members.
select pg_temp.make_user('c2000000-0000-4000-8000-000000000001', 'lia.owner@example.com');
select pg_temp.make_user('c2000000-0000-4000-8000-000000000002', 'teo.owner@example.com');

insert into public.account_status (user_id, is_active) values
  ('c2000000-0000-4000-8000-000000000001', true),
  ('c2000000-0000-4000-8000-000000000002', true);

-- Lia's image in a message, attached by its area (simulated), and one deleted.
select public.media_image_create(
  'c2000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000001', 'message', 'image/png', 10, 1, 1
);
select public.media_image_create(
  'c2000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000002', 'message', 'image/jpeg', 10, 1, 1
);
update public.media_images set state = 'attached' where id = 'd2000000-0000-4000-8000-000000000001';
update public.media_images set state = 'deleted', deleted_at = now() where id = 'd2000000-0000-4000-8000-000000000002';

select is(
  public.media_image_readable('c2000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000001'),
  'image/png',
  'the owner reads its own attached message image'
);
select is(
  public.media_image_readable('c2000000-0000-4000-8000-000000000002', 'd2000000-0000-4000-8000-000000000001'),
  null,
  'another member does not'
);
select is(
  public.media_image_readable('c2000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000002'),
  null,
  'a deleted image stays unreadable, even by its owner'
);

-- An attached image whose owner was erased: nobody reads it.
update public.media_images set user_id = null where id = 'd2000000-0000-4000-8000-000000000001';

select is(
  public.media_image_readable('c2000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000001'),
  null,
  'an image that lost its owner is unreadable'
);

-- The privileges did not widen.
select ok(
  has_function_privilege('service_role', 'public.media_image_readable(uuid,uuid)', 'execute'),
  'the service role still executes it'
);
select ok(
  not has_function_privilege('authenticated', 'public.media_image_readable(uuid,uuid)', 'execute'),
  'no API role does'
);

select * from finish();
rollback;
