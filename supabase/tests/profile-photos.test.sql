-- Other members' profile photos by nickname (migration 20261229200000,
-- profile v1 reading 15): one entry per distinct nickname asked, in order,
-- with a null imageId for no photo and for an unknown nickname alike, and
-- only for an active member. Everything rolls back. Runs with
-- `supabase test db`.

begin;

select plan(5);

create function pg_temp.make_user(p_id uuid, p_email text, p_active boolean)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, p_active);
$$;

-- Lia has a photo; Rui has a nickname and no photo; Eva is inactive.
select pg_temp.make_user('e7000000-0000-4000-8000-000000000001', 'lia.photos@example.com', true);
select pg_temp.make_user('e7000000-0000-4000-8000-000000000002', 'rui.photos@example.com', true);
select pg_temp.make_user('e7000000-0000-4000-8000-000000000003', 'eva.photos@example.com', false);

insert into public.media_images (id, user_id, use, content_type, bytes, width, height, expires_at)
values ('f7000000-0000-4000-8000-000000000001', 'e7000000-0000-4000-8000-000000000001', 'avatar', 'image/webp', 100, 512, 512, now() + interval '1 day');

insert into public.profiles (user_id, nickname) values
  ('e7000000-0000-4000-8000-000000000001', 'lia.fotos'),
  ('e7000000-0000-4000-8000-000000000002', 'rui.fotos');

select public.profile_photo_set('e7000000-0000-4000-8000-000000000001', 'f7000000-0000-4000-8000-000000000001');

select is(
  public.profile_photos_of('e7000000-0000-4000-8000-000000000002', array['lia.fotos', 'rui.fotos']),
  '[{"nickname": "lia.fotos", "imageId": "f7000000-0000-4000-8000-000000000001"}, {"nickname": "rui.fotos", "imageId": null}]'::jsonb,
  'another member reads each nickname''s photo, null for one with none'
);
select is(
  public.profile_photos_of('e7000000-0000-4000-8000-000000000002', array['ninguem.aqui', 'lia.fotos', 'ninguem.aqui']),
  '[{"nickname": "ninguem.aqui", "imageId": null}, {"nickname": "lia.fotos", "imageId": "f7000000-0000-4000-8000-000000000001"}]'::jsonb,
  'an unknown nickname reads null, as one with no photo, and a repeat is answered once'
);
select is(
  public.profile_photos_of('e7000000-0000-4000-8000-000000000001', array[]::text[]),
  '[]'::jsonb,
  'no nickname, no entry'
);

select public.profile_photo_set('e7000000-0000-4000-8000-000000000001', null);

select is(
  public.profile_photos_of('e7000000-0000-4000-8000-000000000002', array['lia.fotos']),
  '[{"nickname": "lia.fotos", "imageId": null}]'::jsonb,
  'a removed photo is gone at once'
);

select throws_ok(
  $$ select public.profile_photos_of('e7000000-0000-4000-8000-000000000003', array['lia.fotos']) $$,
  'OGP02',
  null,
  'an inactive account reads no photo'
);

select * from finish();

rollback;
