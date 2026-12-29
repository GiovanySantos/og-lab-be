-- The Biblioteca's page blocks (20261229210000; library v1, «Block»): a page
-- holds an image as an image block does, with the page's text hidden from
-- the reader but counted, searched and read aloud. Everything rolls back.
-- Runs with `supabase test db`.

begin;

select plan(9);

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


select pg_temp.image('cf100000-0000-4000-8000-000000000001', 'cf000000-0000-4000-8000-000000000002', 'library', interval '1 hour');
select pg_temp.image('cf100000-0000-4000-8000-000000000002', 'cf000000-0000-4000-8000-000000000002', 'library', interval '1 hour');
select pg_temp.image('cf100000-0000-4000-8000-000000000003', 'cf000000-0000-4000-8000-000000000002', 'library', interval '1 hour');
select pg_temp.image('cf100000-0000-4000-8000-000000000004', 'cf000000-0000-4000-8000-000000000002', 'message', interval '1 hour');

insert into ids
select 'text', (public.library_create_text(
  'cf000000-0000-4000-8000-000000000002', 'Raízes e fungos', '', '', '', 'verde', 'app', null
) ->> 'id')::uuid;
insert into ids
select 'chapter', (public.library_create_chapter('cf000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), 'Raízes') ->> 'id')::uuid;

-- Saving pages.

select throws_ok(
  format($$ select pg_temp.save(1, %L) $$, jsonb_build_array(pg_temp.block(null, 'page', 'Texto', null))),
  'OGA06', null, 'a page names its image'
);
select throws_ok(
  format($$ select pg_temp.save(1, %L) $$, jsonb_build_array(pg_temp.block(null, 'page', 'Texto', 'cf100000-0000-4000-8000-000000000004'))),
  'OGD02', null, 'a page follows the image rules: a message image is refused'
);

select is(
  pg_temp.save(1, jsonb_build_array(
    pg_temp.block(null, 'page', E'MÓDULO 1\nAs raízes crescem no escuro.', 'cf100000-0000-4000-8000-000000000001'),
    pg_temp.block(null, 'page', '', 'cf100000-0000-4000-8000-000000000002')
  )) #> '{blocks}' #>> '{0,text}',
  E'MÓDULO 1\nAs raízes crescem no escuro.', 'a page keeps the text read from it'
);
select is(
  (select array[type, image_id::text] from public.library_blocks where image_id = 'cf100000-0000-4000-8000-000000000002'),
  array['page', 'cf100000-0000-4000-8000-000000000002'], 'a page without text is a page too (a scanned one)'
);
select is(
  array[pg_temp.state('cf100000-0000-4000-8000-000000000001'), pg_temp.state('cf100000-0000-4000-8000-000000000002')],
  array['attached', 'attached'], 'the pages'' images are attached'
);
select is(
  (select array[image_count, word_count] from public.library_chapters where id = (select id from ids where name = 'chapter')),
  array[2, 7], 'the pages count toward the images, and their text toward the words'
);

select public.library_set_chapter_status('cf000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), (select id from ids where name = 'chapter'), 'published');
select public.library_set_text_status('cf000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), 'published');

select is(
  public.library_search('cf000000-0000-4000-8000-000000000004', (select id from ids where name = 'text'), 'raízes') #>> '{results,0,blockId}',
  (select id::text from public.library_blocks where image_id = 'cf100000-0000-4000-8000-000000000001'),
  'search finds the text of a page'
);
select is(
  public.media_image_readable('cf000000-0000-4000-8000-000000000004', 'cf100000-0000-4000-8000-000000000001'),
  'image/jpeg', 'a reader reads a page of a published chapter'
);

select pg_temp.save(2, '[]');
select is(pg_temp.state('cf100000-0000-4000-8000-000000000001'), 'deleted', 'a page that is not sent deletes its image');

select * from finish();

rollback;
