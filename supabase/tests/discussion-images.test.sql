-- Images in discussion messages (migration 20261223190417, discussions v1
-- readings chosen 15): only the sender's own pending message image is
-- attached, to an opening message or a reply, in the same transaction as the
-- message; a refused post attaches nothing; an empty text needs an image; an
-- edit keeps the image; whoever may view the discussion reads it, admins
-- while it is reported, and its sender (media v1, reading 9); the moderation's removal shows image null and deletes
-- it; every way of deleting a message deletes its image. Everything rolls
-- back. Runs with `supabase test db`.

begin;

select plan(57);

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
  values (p_id, p_user, p_use, 'image/jpeg', 100, 2048, 1536, now() + p_expires);
$$;

create function pg_temp.state(p_id uuid)
returns text
language sql
as $$
  select state from public.media_images where id = p_id;
$$;

-- The messages of a discussion as p_reader reads them, oldest first.
create function pg_temp.feed(p_reader uuid, p_discussion uuid)
returns setof jsonb
language sql
as $$
  select m
  from jsonb_array_elements(public.discussion_list_messages(p_reader, p_discussion, null, null, 51) -> 'messages') m
  order by m ->> 'createdAt', m ->> 'id';
$$;

-- Alice: an admin. Nina and Otto: Novato members who post. Rui: a member
-- denied view on discussoes. Mara: Moderador. Lu: a member whose account is
-- erased.
select pg_temp.make_user('d8000000-0000-4000-8000-000000000001', 'alice.dimages@example.com', 'alicedimg');
select pg_temp.make_user('d8000000-0000-4000-8000-000000000002', 'nina.dimages@example.com', 'ninadimg');
select pg_temp.make_user('d8000000-0000-4000-8000-000000000003', 'otto.dimages@example.com', 'ottodimg');
select pg_temp.make_user('d8000000-0000-4000-8000-000000000004', 'rui.dimages@example.com', 'ruidimg');
select pg_temp.make_user('d8000000-0000-4000-8000-000000000005', 'mara.dimages@example.com', 'maradimg');
select pg_temp.make_user('d8000000-0000-4000-8000-000000000006', 'lu.dimages@example.com', 'ludimg');

insert into public.user_roles (user_id, role_id) values
  ('d8000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('d8000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000302');
insert into public.account_overrides (user_id, target_id, action, effect, reason)
values ('d8000000-0000-4000-8000-000000000004', 'discussoes', 'view', 'deny', 'Teste.');

-- Nina's images: two pending message images for openings, and one for a
-- discussion she deletes. Otto's: pending message images for his replies, a
-- pending avatar, an expired message image and a deleted one. Rui's and
-- Lu's: one pending message image each.
select pg_temp.image('e8000000-0000-4000-8000-000000000001', 'd8000000-0000-4000-8000-000000000002', 'message', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-000000000002', 'd8000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-000000000003', 'd8000000-0000-4000-8000-000000000003', 'avatar', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-000000000004', 'd8000000-0000-4000-8000-000000000002', 'message', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-000000000005', 'd8000000-0000-4000-8000-000000000003', 'message', '-1 minute');
select pg_temp.image('e8000000-0000-4000-8000-000000000006', 'd8000000-0000-4000-8000-000000000003', 'message', '1 day');
update public.media_images set state = 'deleted', deleted_at = now() where id = 'e8000000-0000-4000-8000-000000000006';
select pg_temp.image('e8000000-0000-4000-8000-000000000007', 'd8000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-000000000008', 'd8000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-000000000009', 'd8000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-00000000000a', 'd8000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-00000000000b', 'd8000000-0000-4000-8000-000000000002', 'message', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-00000000000c', 'd8000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-00000000000d', 'd8000000-0000-4000-8000-000000000002', 'message', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-00000000000e', 'd8000000-0000-4000-8000-000000000006', 'message', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-00000000000f', 'd8000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('e8000000-0000-4000-8000-000000000010', 'd8000000-0000-4000-8000-000000000004', 'message', '1 day');

create temporary table disc (n integer primary key, id uuid) on commit drop;
create temporary table sent (n integer primary key, id uuid) on commit drop;
create temporary table answer (value jsonb) on commit drop;

-- Opening a discussion with an image.

select throws_ok(
  $$ select public.discussion_start('d8000000-0000-4000-8000-000000000002', 'duvidas', array['pragas'], 'Sem nada', 'sem nada', '', '', null) $$,
  'OGD03', null, 'an opening message needs a text or an image'
);
select throws_ok(
  $$ select public.discussion_start('d8000000-0000-4000-8000-000000000002', 'duvidas', array['pragas'], 'Alheia', 'alheia', '', '', 'e8000000-0000-4000-8000-000000000002') $$,
  'OGD02', null, 'nor opens with another account''s image'
);
select is(
  (select count(*)::integer from public.discussions where author_id = 'd8000000-0000-4000-8000-000000000002'),
  0,
  'a refused opening creates no discussion'
);
select is(pg_temp.state('e8000000-0000-4000-8000-000000000002'), 'pending', 'and attaches nothing');

insert into disc
select 1, (public.discussion_start(
  'd8000000-0000-4000-8000-000000000002', 'duvidas', array['pragas'], 'Manchas nas folhas', 'manchas nas folhas', '', '',
  'e8000000-0000-4000-8000-000000000001'
) ->> 'id')::uuid;

select is(
  (select m - 'id' - 'createdAt' from pg_temp.feed('d8000000-0000-4000-8000-000000000002', (select id from disc where n = 1)) m limit 1),
  '{"author":{"nickname":"ninadimg"},"text":"","image":{"id":"e8000000-0000-4000-8000-000000000001","width":2048,"height":1536},"editedAt":null,"isOpening":true,"removed":false,"canEdit":true,"canDelete":false,"canReport":false,"canRemove":false}'::jsonb,
  'the opening message may be only an image, read with its size'
);
select is(pg_temp.state('e8000000-0000-4000-8000-000000000001'), 'attached', 'the image is attached at once');
select is(
  (select title from public.discussions where id = (select id from disc where n = 1)),
  'Manchas nas folhas',
  'and the discussion keeps its title'
);

-- Replying with an image.

delete from answer;
insert into answer
select public.discussion_send_message(
  'd8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), 'Parece deficiência.', 'e8000000-0000-4000-8000-000000000002'
);
insert into sent select 1, ((select value from answer) ->> 'id')::uuid;

select is(
  (select value from answer) - 'id' - 'createdAt',
  '{"author":{"nickname":"ottodimg"},"text":"Parece deficiência.","image":{"id":"e8000000-0000-4000-8000-000000000002","width":2048,"height":1536},"editedAt":null,"isOpening":false,"removed":false,"canEdit":true,"canDelete":true,"canReport":false,"canRemove":false}'::jsonb,
  'a reply with its own pending image answers the image with its size'
);
select is(pg_temp.state('e8000000-0000-4000-8000-000000000002'), 'attached', 'the reply''s image is attached');
select is(
  (select image_id from public.discussion_messages where id = (select id from sent where n = 1)),
  'e8000000-0000-4000-8000-000000000002'::uuid,
  'and the message names it'
);

select throws_ok(
  $$ select public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), 'De novo.', 'e8000000-0000-4000-8000-000000000002') $$,
  'OGD02', null, 'an image already attached cannot be attached again'
);
select throws_ok(
  $$ select public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), 'Avatar.', 'e8000000-0000-4000-8000-000000000003') $$,
  'OGD02', null, 'nor an avatar image'
);
select throws_ok(
  $$ select public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), 'Alheia.', 'e8000000-0000-4000-8000-000000000004') $$,
  'OGD02', null, 'nor another account''s image'
);
select throws_ok(
  $$ select public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), 'Expirada.', 'e8000000-0000-4000-8000-000000000005') $$,
  'OGD02', null, 'nor an expired one'
);
select throws_ok(
  $$ select public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), 'Apagada.', 'e8000000-0000-4000-8000-000000000006') $$,
  'OGD02', null, 'nor a deleted one'
);
select throws_ok(
  $$ select public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), 'Nenhuma.', 'e8000000-0000-4000-8000-0000000000ff') $$,
  'OGD02', null, 'nor an id never sent'
);
select throws_ok(
  $$ select public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), '', null) $$,
  'OGD03', null, 'an empty reply without an image is refused'
);
select is(
  (select count(*)::integer from public.discussion_messages where discussion_id = (select id from disc where n = 1)),
  2,
  'a refused reply writes no message'
);
select is(pg_temp.state('e8000000-0000-4000-8000-000000000004'), 'pending', 'and leaves the other account''s image pending');

update public.discussions set locked = true where id = (select id from disc where n = 1);
select throws_ok(
  $$ select public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), 'Trancada.', 'e8000000-0000-4000-8000-00000000000a') $$,
  'OGQ01', null, 'a locked discussion refuses a reply with an image'
);
select is(pg_temp.state('e8000000-0000-4000-8000-00000000000a'), 'pending', 'and the image stays pending');
update public.discussions set locked = false where id = (select id from disc where n = 1);

select throws_ok(
  $$ select public.discussion_send_message('d8000000-0000-4000-8000-000000000004', (select id from disc where n = 1), 'Oi.', 'e8000000-0000-4000-8000-000000000010') $$,
  'OGA02', null, 'without view the discussion is not found'
);
select is(pg_temp.state('e8000000-0000-4000-8000-000000000010'), 'pending', 'and that image stays pending too');

insert into sent
select 2, (public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), '', 'e8000000-0000-4000-8000-000000000007') ->> 'id')::uuid;
insert into sent
select 3, (public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), 'Só texto.', null) ->> 'id')::uuid;

select is(
  (select jsonb_agg(jsonb_build_array(m ->> 'text', m #>> '{image,id}') order by m #>> '{image,id}', m ->> 'text')
   from pg_temp.feed('d8000000-0000-4000-8000-000000000002', (select id from disc where n = 1)) m),
  '[["", "e8000000-0000-4000-8000-000000000001"], ["Parece deficiência.", "e8000000-0000-4000-8000-000000000002"], ["", "e8000000-0000-4000-8000-000000000007"], ["Só texto.", null]]'::jsonb,
  'the feed carries each message''s image, null for one with none'
);
select is(
  (select count(*)::integer
   from jsonb_array_elements(public.discussion_feed_changes('d8000000-0000-4000-8000-000000000002', (select id from disc where n = 1), 0, 101) -> 'messages') m
   where m -> 'image' <> 'null'::jsonb),
  3,
  'and so do the feed changes'
);
select lives_ok(
  $$ select public.discussion_post_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), 'Pela função antiga.') $$,
  'the posting function of the Worker before this one still works'
);

-- Editing.

select throws_ok(
  $$ select public.discussion_edit_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), (select id from sent where n = 3), '', '') $$,
  'OGD03', null, 'an edit cannot empty a message with no image'
);
select is(
  (select public.discussion_edit_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), (select id from sent where n = 1), '', '') - 'id' - 'createdAt' - 'editedAt'),
  '{"author":{"nickname":"ottodimg"},"text":"","image":{"id":"e8000000-0000-4000-8000-000000000002","width":2048,"height":1536},"isOpening":false,"removed":false,"canEdit":true,"canDelete":true,"canReport":false,"canRemove":false}'::jsonb,
  'an edit may empty the text of a message with an image, which keeps it'
);
select is(
  public.discussion_edit_message(
    'd8000000-0000-4000-8000-000000000002',
    (select id from disc where n = 1),
    (select m.id from public.discussion_messages m where m.discussion_id = (select id from disc where n = 1) and m.is_opening),
    'Agora com texto.',
    'agora com texto.'
  ) #>> '{image,id}',
  'e8000000-0000-4000-8000-000000000001',
  'the opening message gains a text and keeps its image'
);
select is(
  (select body_search from public.discussion_messages where discussion_id = (select id from disc where n = 1) and is_opening),
  'agora com texto.',
  'and its search text follows'
);

-- Reading the image.

select is(
  public.media_image_readable('d8000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-000000000002'),
  'image/jpeg',
  'whoever may view the discussion reads an attached message image'
);
select is(
  public.media_image_readable('d8000000-0000-4000-8000-000000000005', 'e8000000-0000-4000-8000-000000000002'),
  'image/jpeg',
  'the moderation too'
);
select is(
  public.media_image_readable('d8000000-0000-4000-8000-000000000004', 'e8000000-0000-4000-8000-000000000002'),
  null,
  'a member without view does not'
);
select is(
  public.media_image_readable('d8000000-0000-4000-8000-000000000003', 'e8000000-0000-4000-8000-000000000002'),
  'image/jpeg',
  'its sender reads it, as any attached image of their own (media v1, reading 9, kept from 20261223150600)'
);
select is(
  public.media_image_readable('d8000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-000000000008'),
  null,
  'another member does not read a pending message image'
);

-- The report queue, and the moderation's removal.

insert into sent
select 4, (public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), '', 'e8000000-0000-4000-8000-000000000008') ->> 'id')::uuid;
insert into sent
select 5, (public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), 'Cinco.', 'e8000000-0000-4000-8000-000000000009') ->> 'id')::uuid;
select public.discussion_report_message('d8000000-0000-4000-8000-000000000002', (select id from disc where n = 1), (select id from sent where n = 4));
select public.discussion_report_message('d8000000-0000-4000-8000-000000000002', (select id from disc where n = 1), (select id from sent where n = 5));
select public.discussion_report_message('d8000000-0000-4000-8000-000000000002', (select id from disc where n = 1), (select id from sent where n = 3));

select is(
  (select e -> 'image' from jsonb_array_elements(public.report_admin_entries('d8000000-0000-4000-8000-000000000001') -> 'reports') e
   where (e ->> 'messageId')::uuid = (select id from sent where n = 4)),
  '{"id":"e8000000-0000-4000-8000-000000000008","width":2048,"height":1536}'::jsonb,
  'a reported discussion message carries its image in the queue'
);
select is(
  (select e -> 'image' from jsonb_array_elements(public.report_admin_entries('d8000000-0000-4000-8000-000000000001') -> 'reports') e
   where (e ->> 'messageId')::uuid = (select id from sent where n = 3)),
  'null'::jsonb,
  'and one with no image carries null'
);

select is(
  public.media_image_readable('d8000000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-000000000008'),
  'image/jpeg',
  'an admin reads the image of a reported message'
);

select public.discussion_remove_message('d8000000-0000-4000-8000-000000000005', (select id from disc where n = 1), (select id from sent where n = 4), 'Fora do tema.');
select is(
  (select m - 'id' - 'createdAt' from pg_temp.feed('d8000000-0000-4000-8000-000000000002', (select id from disc where n = 1)) m
   where (m ->> 'id')::uuid = (select id from sent where n = 4)),
  '{"author":{"nickname":"ottodimg"},"text":null,"image":null,"editedAt":null,"isOpening":false,"removed":true,"canEdit":false,"canDelete":false,"canReport":false,"canRemove":false}'::jsonb,
  'a message the moderation removed reads image null'
);
select is(pg_temp.state('e8000000-0000-4000-8000-000000000008'), 'deleted', 'and its image is deleted at once');
select is(
  public.media_image_readable('d8000000-0000-4000-8000-000000000003', 'e8000000-0000-4000-8000-000000000008'),
  null,
  'which not even its author reads'
);
select ok(
  public.media_images_due(1000) ? 'e8000000-0000-4000-8000-000000000008',
  'and whose file is due for removal'
);
select is(
  public.media_image_forget(array['e8000000-0000-4000-8000-000000000008']::uuid[]),
  1,
  'the hourly removal forgets the row of the removed message''s image'
);
select is(
  (select (body, image_id is null, removed_at is not null)::text from public.discussion_messages where id = (select id from sent where n = 4)),
  '("",t,t)',
  'and the removed message stays, its empty text kept, with no image'
);

select public.report_admin_delete_message('d8000000-0000-4000-8000-000000000001', (select id from sent where n = 5));
select is(pg_temp.state('e8000000-0000-4000-8000-000000000009'), 'deleted', 'an admin''s delete-message removes the message and deletes its image');
select is(
  (select m -> 'image' from pg_temp.feed('d8000000-0000-4000-8000-000000000002', (select id from disc where n = 1)) m
   where (m ->> 'id')::uuid = (select id from sent where n = 5)),
  'null'::jsonb,
  'and the removed message reads image null'
);

-- Deleting, every way.

insert into sent
select 6, (public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), 'Seis.', 'e8000000-0000-4000-8000-00000000000f') ->> 'id')::uuid;
select public.discussion_delete_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 1), (select id from sent where n = 6));
select is(pg_temp.state('e8000000-0000-4000-8000-00000000000f'), 'deleted', 'the author deleting a reply deletes its image');

-- The moderation removes a whole discussion: every message's image goes,
-- while the texts stay kept.
insert into disc
select 2, (public.discussion_start(
  'd8000000-0000-4000-8000-000000000002', 'duvidas', array['mineral'], 'Removida', 'removida', 'Abertura.', 'abertura.',
  'e8000000-0000-4000-8000-00000000000b'
) ->> 'id')::uuid;
select public.discussion_send_message('d8000000-0000-4000-8000-000000000003', (select id from disc where n = 2), '', 'e8000000-0000-4000-8000-00000000000c');
select public.discussion_remove('d8000000-0000-4000-8000-000000000005', (select id from disc where n = 2), 'Fora das regras.');
select is(
  array[pg_temp.state('e8000000-0000-4000-8000-00000000000b'), pg_temp.state('e8000000-0000-4000-8000-00000000000c')],
  array['deleted', 'deleted'],
  'removing a discussion deletes the images of all its messages'
);
select is(
  (select count(*)::integer from public.discussion_messages where discussion_id = (select id from disc where n = 2)),
  2,
  'while its messages stay kept'
);
select lives_ok(
  $$ select public.media_image_forget(array['e8000000-0000-4000-8000-00000000000b', 'e8000000-0000-4000-8000-00000000000c']::uuid[]) $$,
  'and the hourly removal forgets their rows, an image-only message''s included'
);

-- The author deletes a discussion nobody else wrote in.
insert into disc
select 3, (public.discussion_start(
  'd8000000-0000-4000-8000-000000000002', 'duvidas', array['mineral'], 'Apagada', 'apagada', 'Abertura.', 'abertura.',
  'e8000000-0000-4000-8000-00000000000d'
) ->> 'id')::uuid;
select public.discussion_delete('d8000000-0000-4000-8000-000000000002', (select id from disc where n = 3));
select is(pg_temp.state('e8000000-0000-4000-8000-00000000000d'), 'deleted', 'the author deleting a discussion deletes its images');

-- An account's erasure.
insert into sent
select 7, (public.discussion_send_message('d8000000-0000-4000-8000-000000000006', (select id from disc where n = 1), 'Sete.', 'e8000000-0000-4000-8000-00000000000e') ->> 'id')::uuid;
select is(pg_temp.state('e8000000-0000-4000-8000-00000000000e'), 'attached', 'Lu''s image is attached');
select lives_ok(
  $$ select public.account_erase('d8000000-0000-4000-8000-000000000006') $$,
  'erasing the author goes through with an image attached'
);
select ok(
  not exists (select 1 from public.discussion_messages where id = (select id from sent where n = 7)),
  'the erased author''s message is gone'
);
select is(pg_temp.state('e8000000-0000-4000-8000-00000000000e'), 'deleted', 'and its image is deleted');

-- The table and the privileges.

select throws_ok(
  $$ insert into public.discussion_messages (discussion_id, author_id, body) values ((select id from disc where n = 1), 'd8000000-0000-4000-8000-000000000003', repeat('a', 4001)) $$,
  '23514', null, 'the table still refuses a text over 4000 characters'
);
select ok(
  has_function_privilege('service_role', 'public.discussion_start(uuid, text, text[], text, text, text, text, uuid)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.discussion_send_message(uuid, uuid, text, uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.discussion_attach_image(uuid, uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.discussion_messages_forget_image()', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.discussions_forget_images()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.discussion_send_message(uuid, uuid, text, uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.discussion_start(uuid, text, text[], text, text, text, text, uuid)', 'EXECUTE'),
  'the service role executes discussion_start and discussion_send_message alone'
);

select * from finish();

rollback;
