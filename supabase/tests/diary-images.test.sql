-- Images in diary messages (migration 20261223140516, diaries v1 readings
-- chosen 19): only the sender's own pending message image is attached, in the
-- same transaction as the message; an empty text needs an image; whoever may
-- view the diaries reads it, and admins while it is reported; every way of
-- deleting a message deletes its image; the public routes never carry one.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(54);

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
  values (p_id, p_user, p_use, 'image/jpeg', 100, 1536, 2048, now() + p_expires);
$$;

create function pg_temp.state(p_id uuid)
returns text
language sql
as $$
  select state from public.media_images where id = p_id;
$$;

-- Alice: an admin. Nina owns the diaries. Otto and Lu: members who post.
-- Rui: a member denied view on diarios.
select pg_temp.make_user('d7000000-0000-4000-8000-000000000001', 'alice.images@example.com', 'aliceimg');
select pg_temp.make_user('d7000000-0000-4000-8000-000000000002', 'nina.images@example.com', 'ninaimg');
select pg_temp.make_user('d7000000-0000-4000-8000-000000000003', 'otto.images@example.com', 'ottoimg');
select pg_temp.make_user('d7000000-0000-4000-8000-000000000004', 'rui.images@example.com', 'ruiimg');
select pg_temp.make_user('d7000000-0000-4000-8000-000000000005', 'lu.images@example.com', 'luimg');

insert into public.user_roles (user_id, role_id) values
  ('d7000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001');
insert into public.account_overrides (user_id, target_id, action, effect, reason)
values ('d7000000-0000-4000-8000-000000000004', 'diarios', 'view', 'deny', 'Teste.');

create temporary table diary on commit drop as
select (public.diary_create('d7000000-0000-4000-8000-000000000002', 'Com fotos', array['Skunk'], 'public', E'com fotos\nskunk') ->> 'id')::uuid as id;

-- Otto's images: a pending message image, a pending avatar, an expired
-- message image, a deleted one, and the ones for later messages. Nina's: a
-- pending message image.
select pg_temp.image('e7000000-0000-4000-8000-000000000001', 'd7000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('e7000000-0000-4000-8000-000000000002', 'd7000000-0000-4000-8000-000000000003', 'avatar', '1 day');
select pg_temp.image('e7000000-0000-4000-8000-000000000003', 'd7000000-0000-4000-8000-000000000002', 'message', '1 day');
select pg_temp.image('e7000000-0000-4000-8000-000000000004', 'd7000000-0000-4000-8000-000000000003', 'message', '-1 minute');
select pg_temp.image('e7000000-0000-4000-8000-000000000005', 'd7000000-0000-4000-8000-000000000003', 'message', '1 day');
update public.media_images set state = 'deleted', deleted_at = now() where id = 'e7000000-0000-4000-8000-000000000005';
select pg_temp.image('e7000000-0000-4000-8000-000000000006', 'd7000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('e7000000-0000-4000-8000-000000000007', 'd7000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('e7000000-0000-4000-8000-000000000008', 'd7000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('e7000000-0000-4000-8000-000000000009', 'd7000000-0000-4000-8000-000000000005', 'message', '1 day');
select pg_temp.image('e7000000-0000-4000-8000-00000000000a', 'd7000000-0000-4000-8000-000000000005', 'message', '1 day');

-- Attaching.

create temporary table sent (n integer primary key, id uuid) on commit drop;
create temporary table answer (value jsonb) on commit drop;
insert into answer
select public.diary_send_message(
  'd7000000-0000-4000-8000-000000000003', (select id from diary), 'Semana 3.', 'e7000000-0000-4000-8000-000000000001'
);
insert into sent select 1, ((select value from answer) ->> 'id')::uuid;

select is(
  (select value from answer) - 'id' - 'createdAt',
  '{"author":{"nickname":"ottoimg"},"text":"Semana 3.","image":{"id":"e7000000-0000-4000-8000-000000000001","width":1536,"height":2048},"editedAt":null,"canEdit":true,"canDelete":true,"canReport":false}'::jsonb,
  'a message with its own pending image answers the image with its size'
);
select is(pg_temp.state('e7000000-0000-4000-8000-000000000001'), 'attached', 'the image is attached at once');
select is(
  (select image_id from public.diary_messages where id = (select id from sent where n = 1)),
  'e7000000-0000-4000-8000-000000000001'::uuid,
  'and the message names it'
);

select throws_ok(
  $$ select public.diary_send_message('d7000000-0000-4000-8000-000000000003', (select id from diary), 'De novo.', 'e7000000-0000-4000-8000-000000000001') $$,
  'OGD02', null, 'an image already attached cannot be attached again'
);
select throws_ok(
  $$ select public.diary_send_message('d7000000-0000-4000-8000-000000000003', (select id from diary), 'Avatar.', 'e7000000-0000-4000-8000-000000000002') $$,
  'OGD02', null, 'nor an avatar image'
);
select throws_ok(
  $$ select public.diary_send_message('d7000000-0000-4000-8000-000000000003', (select id from diary), 'Alheia.', 'e7000000-0000-4000-8000-000000000003') $$,
  'OGD02', null, 'nor another account''s image'
);
select throws_ok(
  $$ select public.diary_send_message('d7000000-0000-4000-8000-000000000003', (select id from diary), 'Expirada.', 'e7000000-0000-4000-8000-000000000004') $$,
  'OGD02', null, 'nor an expired one'
);
select throws_ok(
  $$ select public.diary_send_message('d7000000-0000-4000-8000-000000000003', (select id from diary), 'Apagada.', 'e7000000-0000-4000-8000-000000000005') $$,
  'OGD02', null, 'nor a deleted one'
);
select throws_ok(
  $$ select public.diary_send_message('d7000000-0000-4000-8000-000000000003', (select id from diary), 'Nenhuma.', 'e7000000-0000-4000-8000-0000000000ff') $$,
  'OGD02', null, 'nor an id never sent'
);
select is(
  (select count(*)::integer from public.diary_messages where diary_id = (select id from diary)),
  1,
  'a refused image writes no message'
);
select is(pg_temp.state('e7000000-0000-4000-8000-000000000003'), 'pending', 'and leaves the other account''s image pending');

select throws_ok(
  $$ select public.diary_send_message('d7000000-0000-4000-8000-000000000003', (select id from diary), '', null) $$,
  'OGD03', null, 'an empty text without an image is refused'
);
select throws_ok(
  $$ select public.diary_send_message('d7000000-0000-4000-8000-000000000004', (select id from diary), 'Oi.', 'e7000000-0000-4000-8000-000000000006') $$,
  'OGA01', null, 'without view on diarios nobody posts'
);
select is(pg_temp.state('e7000000-0000-4000-8000-000000000006'), 'pending', 'and the image stays pending');

delete from answer;
insert into answer
select public.diary_send_message(
  'd7000000-0000-4000-8000-000000000003', (select id from diary), '', 'e7000000-0000-4000-8000-000000000006'
);
insert into sent select 2, ((select value from answer) ->> 'id')::uuid;

select is(
  (select value from answer) -> 'text',
  '""'::jsonb,
  'with an image the text may be empty'
);
select is(
  (select value from answer) #>> '{image,id}',
  'e7000000-0000-4000-8000-000000000006',
  'and the message carries the image'
);

insert into sent
select 3, (public.diary_send_message('d7000000-0000-4000-8000-000000000003', (select id from diary), 'Só texto.', null) ->> 'id')::uuid;

select is(
  (select jsonb_agg(m -> 'image' order by m ->> 'createdAt', m ->> 'id')
   from jsonb_array_elements(public.diary_list_messages('d7000000-0000-4000-8000-000000000002', (select id from diary), null, null, 51) -> 'messages') m
   where (m ->> 'id')::uuid = (select id from sent where n = 3)),
  '[null]'::jsonb,
  'a message with no image reads image null'
);
select is(
  (select count(*)::integer
   from jsonb_array_elements(public.diary_list_messages('d7000000-0000-4000-8000-000000000002', (select id from diary), null, null, 51) -> 'messages') m
   where m -> 'image' <> 'null'::jsonb),
  2,
  'the member feed carries both images'
);
select is(
  (select count(*)::integer
   from jsonb_array_elements(public.diary_feed_changes('d7000000-0000-4000-8000-000000000002', (select id from diary), 0, 101) -> 'messages') m
   where m -> 'image' <> 'null'::jsonb),
  2,
  'and so do the member changes'
);

-- The constraint keeps an empty text for a message with an image.
select throws_ok(
  $$ insert into public.diary_messages (diary_id, author_id, body) values ((select id from diary), 'd7000000-0000-4000-8000-000000000003', '') $$,
  '23514', null, 'the table refuses an empty text without an image'
);

-- Reading the image.

select is(
  public.media_image_readable('d7000000-0000-4000-8000-000000000002', 'e7000000-0000-4000-8000-000000000001'),
  'image/jpeg',
  'whoever may view the diaries reads an attached message image'
);
select is(
  public.media_image_readable('d7000000-0000-4000-8000-000000000003', 'e7000000-0000-4000-8000-000000000001'),
  'image/jpeg',
  'its author too'
);
select is(
  public.media_image_readable('d7000000-0000-4000-8000-000000000004', 'e7000000-0000-4000-8000-000000000001'),
  null,
  'a member without view does not'
);
select is(
  public.media_image_readable('d7000000-0000-4000-8000-000000000002', 'e7000000-0000-4000-8000-000000000007'),
  null,
  'another member does not read a pending message image'
);

-- Editing.

select throws_ok(
  $$ select public.diary_edit_message('d7000000-0000-4000-8000-000000000003', (select id from diary), (select id from sent where n = 3), '') $$,
  'OGD03', null, 'an edit cannot empty a message with no image'
);
select is(
  public.diary_edit_message('d7000000-0000-4000-8000-000000000003', (select id from diary), (select id from sent where n = 2), 'Agora com texto.') ->> 'text',
  'Agora com texto.',
  'an image-only message gains a text'
);

-- The public routes.

create temporary table version_before (v bigint) on commit drop;
insert into version_before select (public.diary_public_feed_changes((select id from diary), null, 101) ->> 'feedVersion')::bigint;

select is(
  public.diary_edit_message('d7000000-0000-4000-8000-000000000003', (select id from diary), (select id from sent where n = 1), '') ->> 'text',
  '',
  'an edit may empty the text of a message with an image'
);
select is(
  (select jsonb_agg(m ->> 'text' order by m ->> 'text')
   from jsonb_array_elements(public.diary_public_messages((select id from diary), null, null, 51) -> 'messages') m),
  '["Agora com texto.", "Só texto."]'::jsonb,
  'the public feed leaves out a message whose text is empty'
);
select ok(
  not exists (
    select 1 from jsonb_array_elements(public.diary_public_messages((select id from diary), null, null, 51) -> 'messages') m
    where m ? 'image'
  ),
  'and a public message has no image key'
);
select is(
  public.diary_public_feed_changes((select id from diary), (select v from version_before), 101) -> 'deletedIds',
  jsonb_build_array((select id from sent where n = 1)),
  'the public changes list the emptied message among the deleted ids'
);
select is(
  public.diary_public_feed_changes((select id from diary), (select v from version_before), 101) -> 'messages',
  '[]'::jsonb,
  'and not among the messages'
);
select ok(
  not exists (
    select 1 from jsonb_array_elements(public.diary_public_feed_changes((select id from diary), 0, 101) -> 'messages') m
    where m ? 'image' or m ->> 'text' = ''
  ),
  'no public change carries an image or an empty text'
);
select is(
  public.diary_feed_changes('d7000000-0000-4000-8000-000000000002', (select id from diary), (select v from version_before), 101) #> '{messages,0,image,id}',
  '"e7000000-0000-4000-8000-000000000001"'::jsonb,
  'while the member changes keep the emptied message with its image'
);

-- The report queue, and the admins.

select public.diary_report_message('d7000000-0000-4000-8000-000000000002', (select id from diary), (select id from sent where n = 2));
select public.diary_report_message('d7000000-0000-4000-8000-000000000002', (select id from diary), (select id from sent where n = 3));

select is(
  (select e -> 'image' from jsonb_array_elements(public.report_admin_entries('d7000000-0000-4000-8000-000000000001') -> 'reports') e
   where (e ->> 'messageId')::uuid = (select id from sent where n = 2)),
  '{"id":"e7000000-0000-4000-8000-000000000006","width":1536,"height":2048}'::jsonb,
  'a reported diary message carries its image in the queue'
);
select is(
  (select e -> 'image' from jsonb_array_elements(public.report_admin_entries('d7000000-0000-4000-8000-000000000001') -> 'reports') e
   where (e ->> 'messageId')::uuid = (select id from sent where n = 3)),
  'null'::jsonb,
  'and one with no image carries null'
);
select is(
  public.media_image_readable('d7000000-0000-4000-8000-000000000001', 'e7000000-0000-4000-8000-000000000006'),
  'image/jpeg',
  'an admin reads the image of a reported message'
);

-- Deleting, every way.

select public.diary_delete_message('d7000000-0000-4000-8000-000000000003', (select id from diary), (select id from sent where n = 1));
select is(pg_temp.state('e7000000-0000-4000-8000-000000000001'), 'deleted', 'the author deleting a message deletes its image');
select is(
  public.media_image_readable('d7000000-0000-4000-8000-000000000002', 'e7000000-0000-4000-8000-000000000001'),
  null,
  'which nobody reads any more'
);
select ok(
  public.media_images_due(1000) ? 'e7000000-0000-4000-8000-000000000001',
  'and whose file is due for removal'
);

select public.report_admin_delete_message('d7000000-0000-4000-8000-000000000001', (select id from sent where n = 2));
select is(pg_temp.state('e7000000-0000-4000-8000-000000000006'), 'deleted', 'an admin''s delete-message deletes its image');

insert into sent
select 4, (public.diary_send_message('d7000000-0000-4000-8000-000000000003', (select id from diary), 'Quatro.', 'e7000000-0000-4000-8000-000000000007') ->> 'id')::uuid;
select public.diary_delete_message('d7000000-0000-4000-8000-000000000002', (select id from diary), (select id from sent where n = 4));
select is(pg_temp.state('e7000000-0000-4000-8000-000000000007'), 'deleted', 'the diary''s owner deleting a message deletes its image');

insert into sent
select 5, (public.diary_send_message('d7000000-0000-4000-8000-000000000005', (select id from diary), 'Cinco.', 'e7000000-0000-4000-8000-000000000009') ->> 'id')::uuid;
select public.diary_report_message('d7000000-0000-4000-8000-000000000002', (select id from diary), (select id from sent where n = 5));
select public.report_admin_suspend('d7000000-0000-4000-8000-000000000001', (select id from sent where n = 5), '7d', 'Spam.', false);
select is(pg_temp.state('e7000000-0000-4000-8000-000000000009'), 'attached', 'a suspension that keeps the message keeps its image');

update public.account_access set standing = 'ok', standing_until = null, standing_reason = null where user_id = 'd7000000-0000-4000-8000-000000000005';
select public.diary_report_message('d7000000-0000-4000-8000-000000000003', (select id from diary), (select id from sent where n = 5));
select public.report_admin_suspend('d7000000-0000-4000-8000-000000000001', (select id from sent where n = 5), '7d', 'Spam.', true);
select is(pg_temp.state('e7000000-0000-4000-8000-000000000009'), 'deleted', 'a suspension with deleteMessage deletes its image');

insert into sent
select 6, (public.diary_send_message('d7000000-0000-4000-8000-000000000003', (select id from diary), 'Seis.', 'e7000000-0000-4000-8000-000000000008') ->> 'id')::uuid;
select public.diary_delete('d7000000-0000-4000-8000-000000000002', (select id from diary));
select is(pg_temp.state('e7000000-0000-4000-8000-000000000008'), 'deleted', 'deleting the diary deletes the images of its messages');
select is(
  public.media_image_readable('d7000000-0000-4000-8000-000000000003', 'e7000000-0000-4000-8000-000000000008'),
  null,
  'even for their author'
);

-- An account's erasure: the messages it wrote in another's diary go, and
-- their images with them.
update public.account_access set standing = 'ok', standing_until = null, standing_reason = null where user_id = 'd7000000-0000-4000-8000-000000000005';
create temporary table other_diary on commit drop as
select (public.diary_create('d7000000-0000-4000-8000-000000000002', 'Outro', array['Haze'], 'members', E'outro\nhaze') ->> 'id')::uuid as id;
insert into sent
select 7, (public.diary_send_message('d7000000-0000-4000-8000-000000000005', (select id from other_diary), 'Sete.', 'e7000000-0000-4000-8000-00000000000a') ->> 'id')::uuid;
select is(pg_temp.state('e7000000-0000-4000-8000-00000000000a'), 'attached', 'Lu''s image is attached');

select lives_ok(
  $$ select public.account_erase('d7000000-0000-4000-8000-000000000005') $$,
  'erasing the author goes through with an image attached'
);
select ok(
  not exists (select 1 from public.diary_messages where id = (select id from sent where n = 7)),
  'the erased author''s message is gone'
);
select is(pg_temp.state('e7000000-0000-4000-8000-00000000000a'), 'deleted', 'and its image is deleted');
select ok(
  public.media_images_due(1000) ? 'e7000000-0000-4000-8000-00000000000a',
  'and due for removal'
);

-- Another member's message in an erased owner's diary.
select pg_temp.image('e7000000-0000-4000-8000-00000000000b', 'd7000000-0000-4000-8000-000000000003', 'message', '1 day');
insert into sent
select 8, (public.diary_send_message('d7000000-0000-4000-8000-000000000003', (select id from other_diary), '', 'e7000000-0000-4000-8000-00000000000b') ->> 'id')::uuid;
select lives_ok(
  $$ select public.account_erase('d7000000-0000-4000-8000-000000000002') $$,
  'erasing the diary''s owner goes through'
);
select is(pg_temp.state('e7000000-0000-4000-8000-00000000000b'), 'deleted', 'and deletes the images of every message of its diaries');

-- The hourly removal forgets the rows of removed files.
select ok(
  public.media_image_forget(array['e7000000-0000-4000-8000-00000000000a', 'e7000000-0000-4000-8000-00000000000b']::uuid[]) = 2,
  'the removal forgets the deleted images'' rows'
);

select ok(
  has_function_privilege('service_role', 'public.diary_send_message(uuid, uuid, text, uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.diary_image_json(uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.diary_messages_forget_image()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.diary_send_message(uuid, uuid, text, uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.diary_send_message(uuid, uuid, text, uuid)', 'EXECUTE'),
  'the service role executes diary_send_message alone'
);

select * from finish();

rollback;
