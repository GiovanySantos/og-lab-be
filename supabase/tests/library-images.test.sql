-- The Biblioteca's images (20261229090000; media v1, reading 10; library v1,
-- readings chosen 7): who may send one, attaching it in a chapter's save,
-- who reads it, the 300 per text, and deleting an image that leaves its
-- block. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(22);

create temporary table ids (name text primary key, id uuid) on commit drop;

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) values (p_id, p_nickname);
$$;

create function pg_temp.image(p_id uuid, p_user uuid, p_use text, p_expires interval)
returns void
language sql
as $$
  insert into public.media_images (id, user_id, use, content_type, bytes, width, height, expires_at)
  values (p_id, p_user, p_use, 'image/jpeg', 1000, 20, 20, now() + p_expires);
$$;

create function pg_temp.block(p_id uuid, p_type text, p_text text, p_image uuid)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'id', p_id, 'type', p_type, 'level', null, 'ordered', null,
    'text', p_text, 'imageId', p_image, 'emphasis', '[]'::jsonb
  );
$$;

create function pg_temp.save(p_version integer, p_blocks jsonb)
returns jsonb
language sql
as $$
  select public.library_save_chapter(
    'cf000000-0000-4000-8000-000000000002',
    (select id from ids where name = 'text'), (select id from ids where name = 'chapter'),
    'Raízes', p_version, p_blocks
  );
$$;

create function pg_temp.state(p_id uuid)
returns text
language sql
as $$
  select state from public.media_images where id = p_id;
$$;

-- Paula: Professor. Beto: a Novato member on basic. Caio: Moderador.
select pg_temp.make_user('cf000000-0000-4000-8000-000000000002', 'paula.img@example.com', 'paulaimg');
select pg_temp.make_user('cf000000-0000-4000-8000-000000000004', 'beto.img@example.com', 'betoimg');
select pg_temp.make_user('cf000000-0000-4000-8000-000000000005', 'caio.img@example.com', 'caioimg');

insert into public.user_roles (user_id, role_id) values
  ('cf000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000307'),
  ('cf000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000302');

insert into public.access_rules (target_id, action, min_level_id, min_plan_id)
values ('biblioteca', 'view', 'novato', 'basic')
on conflict (target_id, action) do update set min_level_id = excluded.min_level_id, min_plan_id = excluded.min_plan_id;


-- Who may send one.

select is(public.media_library_allowed('cf000000-0000-4000-8000-000000000002'), true, 'a Professor may send library images');
select is(public.media_library_allowed('cf000000-0000-4000-8000-000000000004'), false, 'a member without create-content may not');
select throws_ok(
  $$ select public.media_image_create('cf000000-0000-4000-8000-000000000004', 'cf100000-0000-4000-8000-000000000099', 'library', 'image/jpeg', 10, 2, 2) $$,
  'OGA01', null, 'media_image_create refuses a library image without create-content'
);
select is(
  public.media_image_create('cf000000-0000-4000-8000-000000000002', 'cf100000-0000-4000-8000-000000000001', 'library', 'image/jpeg', 10, 2, 2) ->> 'use',
  'library', 'a Professor''s library image is recorded pending'
);
select is(
  public.media_image_create('cf000000-0000-4000-8000-000000000004', 'cf100000-0000-4000-8000-000000000098', 'message', 'image/jpeg', 10, 2, 2) ->> 'use',
  'message', 'the other uses are unchanged'
);

select pg_temp.image('cf100000-0000-4000-8000-000000000002', 'cf000000-0000-4000-8000-000000000002', 'library', interval '1 hour');
select pg_temp.image('cf100000-0000-4000-8000-000000000003', 'cf000000-0000-4000-8000-000000000002', 'library', interval '-1 hour');
select pg_temp.image('cf100000-0000-4000-8000-000000000004', 'cf000000-0000-4000-8000-000000000002', 'message', interval '1 hour');
select pg_temp.image('cf100000-0000-4000-8000-000000000005', 'cf000000-0000-4000-8000-000000000005', 'library', interval '1 hour');

insert into ids
select 'text', (public.library_create_text(
  'cf000000-0000-4000-8000-000000000002', 'Raízes e fungos', '', '', '', 'verde', 'app', null
) ->> 'id')::uuid;
insert into ids
select 'chapter', (public.library_create_chapter('cf000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), 'Raízes') ->> 'id')::uuid;

-- Attaching in a save.

select throws_ok(
  format($$ select pg_temp.save(1, %L) $$, jsonb_build_array(pg_temp.block(null, 'image', '', 'cf100000-0000-4000-8000-000000000003'))),
  'OGD02', null, 'an expired image is refused'
);
select throws_ok(
  format($$ select pg_temp.save(1, %L) $$, jsonb_build_array(pg_temp.block(null, 'image', '', 'cf100000-0000-4000-8000-000000000004'))),
  'OGD02', null, 'a message image is refused'
);
select throws_ok(
  format($$ select pg_temp.save(1, %L) $$, jsonb_build_array(pg_temp.block(null, 'image', '', 'cf100000-0000-4000-8000-000000000005'))),
  'OGD02', null, 'someone else''s image is refused'
);
select throws_ok(
  format($$ select pg_temp.save(1, %L) $$, jsonb_build_array(
    pg_temp.block(null, 'image', '', 'cf100000-0000-4000-8000-000000000001'),
    pg_temp.block(null, 'image', '', 'cf100000-0000-4000-8000-000000000001'))),
  'OGD02', null, 'an image cannot be used twice'
);
select throws_ok(
  format($$ select pg_temp.save(1, %L) $$, jsonb_build_array(pg_temp.block(null, 'paragraph', 'Texto', 'cf100000-0000-4000-8000-000000000001'))),
  'OGA06', null, 'only an image block names an image'
);

select is(
  pg_temp.save(1, jsonb_build_array(
    pg_temp.block(null, 'paragraph', 'As raízes comem.', null),
    pg_temp.block(null, 'image', 'Uma raiz.', 'cf100000-0000-4000-8000-000000000001')
  )) #>> '{blocks,1,image,id}',
  'cf100000-0000-4000-8000-000000000001', 'a save attaches the sender''s own pending library image'
);
select is(
  array[pg_temp.state('cf100000-0000-4000-8000-000000000001'),
        (select image_count::text from public.library_chapters where id = (select id from ids where name = 'chapter'))],
  array['attached', '1'], 'the image is attached and counted'
);

insert into ids
select 'image-block', id from public.library_blocks where image_id = 'cf100000-0000-4000-8000-000000000001';

-- Who reads it.

select is(
  public.media_image_readable('cf000000-0000-4000-8000-000000000004', 'cf100000-0000-4000-8000-000000000001'),
  null, 'a reader does not read the image of a draft'
);
select is(
  public.media_image_readable('cf000000-0000-4000-8000-000000000005', 'cf100000-0000-4000-8000-000000000001'),
  'image/jpeg', 'a holder of moderate reads it'
);

select public.library_set_chapter_status('cf000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), (select id from ids where name = 'chapter'), 'published');
select public.library_set_text_status('cf000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), 'published');

select is(
  public.media_image_readable('cf000000-0000-4000-8000-000000000004', 'cf100000-0000-4000-8000-000000000001'),
  'image/jpeg', 'a reader reads the image of a published chapter'
);

-- Keeping, replacing and removing.

select is(
  pg_temp.save(2, jsonb_build_array(pg_temp.block((select id from ids where name = 'image-block'), 'image', 'Outra legenda.', 'cf100000-0000-4000-8000-000000000001')))
    #>> '{blocks,0,text}',
  'Outra legenda.', 'a kept block keeps its image'
);
select is(pg_temp.state('cf100000-0000-4000-8000-000000000001'), 'attached', 'a kept image stays attached');

update public.library_chapters set image_count = 300
where id = (select id from ids where name = 'chapter');
insert into public.library_chapters (text_id, position, title, image_count)
values ((select id from ids where name = 'text'), 2, 'Cheio', 300);

select throws_ok(
  format($$ select pg_temp.save(3, %L) $$, jsonb_build_array(pg_temp.block(null, 'image', '', 'cf100000-0000-4000-8000-000000000002'))),
  'OGL01', null, 'a text cannot pass 300 images'
);

delete from public.library_chapters where title = 'Cheio';

select is(
  pg_temp.save(3, jsonb_build_array(pg_temp.block((select id from ids where name = 'image-block'), 'image', '', 'cf100000-0000-4000-8000-000000000002')))
    #>> '{blocks,0,image,id}',
  'cf100000-0000-4000-8000-000000000002', 'a block can take a new image'
);
select is(pg_temp.state('cf100000-0000-4000-8000-000000000001'), 'deleted', 'the image it left is deleted');

select pg_temp.save(4, '[]');
select is(pg_temp.state('cf100000-0000-4000-8000-000000000002'), 'deleted', 'an image whose block is not sent is deleted');

select pg_temp.image('cf100000-0000-4000-8000-000000000006', 'cf000000-0000-4000-8000-000000000002', 'library', interval '1 hour');
select pg_temp.save(5, jsonb_build_array(pg_temp.block(null, 'image', '', 'cf100000-0000-4000-8000-000000000006')));
select public.library_delete_text('cf000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'));
select is(pg_temp.state('cf100000-0000-4000-8000-000000000006'), 'deleted', 'deleting the text deletes its images');

select * from finish();

rollback;
