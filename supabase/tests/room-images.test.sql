-- Images in the creators' rooms (migration 20261224010000, creator rooms v1
-- readings chosen 9): only the sender's own pending message image is
-- attached, in the same transaction as the message; a refused post attaches
-- nothing; an empty text needs an image; an edit keeps the image and may
-- empty its caption; whoever reads the open room reads the image, admins
-- while it is reported (a paused room included), and its sender; the report
-- queue carries it; every way of deleting a message deletes its image.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(35);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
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

create function pg_temp.content(p_name text)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'name', p_name,
    'headline', 'Vídeos semanais de cultivo.',
    'description', 'Toda terça sai um episódio.',
    'location', '',
    'delivery', '',
    'tags', jsonb_build_array('Orgânico'),
    'links', jsonb_build_array(jsonb_build_object('label', 'YouTube', 'url', 'https://exemplo.example')),
    'coupons', '[]'::jsonb,
    'products', '[]'::jsonb
  );
$$;

-- Creates, sends and approves a creator's space (Mara moderates); returns its id.
create function pg_temp.publish(p_owner uuid, p_name text)
returns uuid
language plpgsql
as $$
declare
  v_body jsonb;
  v_id uuid;
begin
  v_body := public.partner_create(p_owner, 'criadores', pg_temp.content(p_name), lower(p_name), lower(p_name));
  v_id := (v_body ->> 'id')::uuid;
  v_body := public.partner_submit(p_owner, v_id, (v_body ->> 'updatedAt')::timestamptz);
  perform public.partner_decide('f6000000-0000-4000-8000-000000000004', v_id, 'approve', null, (v_body ->> 'updatedAt')::timestamptz);

  return v_id;
end;
$$;

-- Alice: admin. Caio: Criador de conteúdo. Mara: Moderador. Ana: a member
-- who posts. Rui: a member denied view on parceiros.criadores. Zé: no
-- nickname. Lu: a member whose account is erased.
select pg_temp.make_user('f6000000-0000-4000-8000-000000000001', 'alice.rimages@example.com', 'alicerimg');
select pg_temp.make_user('f6000000-0000-4000-8000-000000000003', 'caio.rimages@example.com', 'caiorimg');
select pg_temp.make_user('f6000000-0000-4000-8000-000000000004', 'mara.rimages@example.com', 'mararimg');
select pg_temp.make_user('f6000000-0000-4000-8000-000000000005', 'ana.rimages@example.com', 'anarimg');
select pg_temp.make_user('f6000000-0000-4000-8000-000000000006', 'rui.rimages@example.com', 'ruirimg');
select pg_temp.make_user('f6000000-0000-4000-8000-000000000007', 'ze.rimages@example.com', null);
select pg_temp.make_user('f6000000-0000-4000-8000-000000000008', 'lu.rimages@example.com', 'lurimg');

insert into public.user_roles (user_id, role_id) values
  ('f6000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('f6000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000306'),
  ('f6000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000302');
insert into public.account_overrides (user_id, target_id, action, effect, reason)
values ('f6000000-0000-4000-8000-000000000006', 'parceiros.criadores', 'view', 'deny', 'Teste.');

create temporary table spaces (name text primary key, id uuid) on commit drop;
insert into spaces values ('canal', pg_temp.publish('f6000000-0000-4000-8000-000000000003', 'Canal Imagens'));

-- Ana's images: 01 and 02 pending message images, 03 a pending avatar, 04 an
-- expired message image, 05 a deleted one, 06 and 07 more pending ones.
-- Caio's: 08. Zé's: 09. Lu's: 0a.
select pg_temp.image('e9000000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-000000000005', 'message', '1 day');
select pg_temp.image('e9000000-0000-4000-8000-000000000002', 'f6000000-0000-4000-8000-000000000005', 'message', '1 day');
select pg_temp.image('e9000000-0000-4000-8000-000000000003', 'f6000000-0000-4000-8000-000000000005', 'avatar', '1 day');
select pg_temp.image('e9000000-0000-4000-8000-000000000004', 'f6000000-0000-4000-8000-000000000005', 'message', '-1 minute');
select pg_temp.image('e9000000-0000-4000-8000-000000000005', 'f6000000-0000-4000-8000-000000000005', 'message', '1 day');
update public.media_images set state = 'deleted', deleted_at = now() where id = 'e9000000-0000-4000-8000-000000000005';
select pg_temp.image('e9000000-0000-4000-8000-000000000006', 'f6000000-0000-4000-8000-000000000005', 'message', '1 day');
select pg_temp.image('e9000000-0000-4000-8000-000000000007', 'f6000000-0000-4000-8000-000000000005', 'message', '1 day');
select pg_temp.image('e9000000-0000-4000-8000-000000000008', 'f6000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('e9000000-0000-4000-8000-000000000009', 'f6000000-0000-4000-8000-000000000007', 'message', '1 day');
select pg_temp.image('e9000000-0000-4000-8000-00000000000a', 'f6000000-0000-4000-8000-000000000008', 'message', '1 day');

create temporary table sent (n integer primary key, id uuid) on commit drop;

-- Posting ---------------------------------------------------------------------

insert into sent
select 1, (public.partner_room_send_message('f6000000-0000-4000-8000-000000000005', (select id from spaces), '', 'e9000000-0000-4000-8000-000000000001') ->> 'id')::uuid;

select is(pg_temp.state('e9000000-0000-4000-8000-000000000001'), 'attached', 'a message that is only an image attaches it at once');
select is(
  public.partner_room_message_json(
    (select m from public.partner_room_messages m where m.id = (select id from sent where n = 1)),
    'f6000000-0000-4000-8000-000000000003',
    'f6000000-0000-4000-8000-000000000003'
  ) - 'id' - 'createdAt',
  '{"author":{"nickname":"anarimg"},"isCreator":false,"text":"","image":{"id":"e9000000-0000-4000-8000-000000000001","width":1536,"height":2048},"editedAt":null,"canEdit":false,"canDelete":true,"canReport":true}'::jsonb,
  'the message carries its image, the text empty'
);
select is(
  (public.partner_room_send_message('f6000000-0000-4000-8000-000000000005', (select id from spaces), 'Só texto.', null) -> 'image'),
  'null'::jsonb,
  'a message with no image has image null'
);

select throws_ok(
  $$ select public.partner_room_send_message('f6000000-0000-4000-8000-000000000005', (select id from spaces), '', null) $$,
  'OGD03', null, 'an empty text without an image is refused'
);
select throws_ok(
  $$ select public.partner_room_send_message('f6000000-0000-4000-8000-000000000005', (select id from spaces), 'x', 'e9000000-0000-4000-8000-000000000001') $$,
  'OGD02', null, 'an image already attached is unusable'
);
select throws_ok(
  $$ select public.partner_room_send_message('f6000000-0000-4000-8000-000000000005', (select id from spaces), 'x', 'e9000000-0000-4000-8000-000000000003') $$,
  'OGD02', null, 'so is an avatar'
);
select throws_ok(
  $$ select public.partner_room_send_message('f6000000-0000-4000-8000-000000000005', (select id from spaces), 'x', 'e9000000-0000-4000-8000-000000000004') $$,
  'OGD02', null, 'an expired one'
);
select throws_ok(
  $$ select public.partner_room_send_message('f6000000-0000-4000-8000-000000000005', (select id from spaces), 'x', 'e9000000-0000-4000-8000-000000000005') $$,
  'OGD02', null, 'a deleted one'
);
select throws_ok(
  $$ select public.partner_room_send_message('f6000000-0000-4000-8000-000000000005', (select id from spaces), 'x', 'e9000000-0000-4000-8000-000000000008') $$,
  'OGD02', null, 'and another account''s'
);
select is(pg_temp.state('e9000000-0000-4000-8000-000000000008'), 'pending', 'which stays pending');
select throws_ok(
  $$ select public.partner_room_send_message('f6000000-0000-4000-8000-000000000007', (select id from spaces), 'x', 'e9000000-0000-4000-8000-000000000009') $$,
  'OGD01', null, 'an account with no nickname is refused first'
);
select is(pg_temp.state('e9000000-0000-4000-8000-000000000009'), 'pending', 'and its image stays pending');
select throws_ok(
  $$ select public.partner_room_send_message('f6000000-0000-4000-8000-000000000006', (select id from spaces), 'x', null) $$,
  'OGA02', null, 'a member who cannot view the section has no room'
);

-- The newest message by created_at: the earlier ones go back a minute.
update public.partner_room_messages set created_at = created_at - interval '1 minute'
where space_id = (select id from spaces);

insert into sent
select 2, (public.partner_room_send_message('f6000000-0000-4000-8000-000000000003', (select id from spaces), 'Ep. 13 com foto.', 'e9000000-0000-4000-8000-000000000008') ->> 'id')::uuid;
select is(
  (select p -> 'lastMessage' ->> 'text' from public.partner_summary_json((select s from public.partner_spaces s where s.id = (select id from spaces))) p),
  'Ep. 13 com foto.',
  'the summary''s lastMessage keeps its shape'
);

-- Editing ----------------------------------------------------------------------

select is(
  public.partner_room_edit('f6000000-0000-4000-8000-000000000005', (select id from spaces), (select id from sent where n = 1), 'Legenda.') -> 'image' ->> 'id',
  'e9000000-0000-4000-8000-000000000001',
  'an edit keeps the image'
);
select is(
  public.partner_room_edit('f6000000-0000-4000-8000-000000000005', (select id from spaces), (select id from sent where n = 1), '') ->> 'text',
  '',
  'and may empty the caption of a message with an image'
);
select throws_ok(
  $$ select public.partner_room_edit('f6000000-0000-4000-8000-000000000005', (select id from spaces),
       (select id from public.partner_room_messages where body = 'Só texto.'), '') $$,
  'OGD03', null, 'but not the text of a message with none'
);

-- Who reads the image ------------------------------------------------------------

select is(
  public.media_image_readable('f6000000-0000-4000-8000-000000000003', 'e9000000-0000-4000-8000-000000000001'),
  'image/jpeg',
  'the creator reads a member''s image in their room'
);
select is(
  public.media_image_readable('f6000000-0000-4000-8000-000000000004', 'e9000000-0000-4000-8000-000000000008'),
  'image/jpeg',
  'any member who views the section reads it'
);
select is(
  public.media_image_readable('f6000000-0000-4000-8000-000000000006', 'e9000000-0000-4000-8000-000000000008'),
  null,
  'a member denied the section does not'
);

insert into public.partner_room_reports (message_id, reporter_id)
values ((select id from sent where n = 1), 'f6000000-0000-4000-8000-000000000004');

select is(
  (select e -> 'image' ->> 'id'
   from jsonb_array_elements(public.report_admin_entries('f6000000-0000-4000-8000-000000000001') -> 'reports') e
   where e ->> 'messageId' = (select id::text from sent where n = 1)),
  'e9000000-0000-4000-8000-000000000001',
  'the report queue''s room message entry carries the image'
);
select is(
  (select e -> 'image'
   from jsonb_array_elements(public.report_admin_entries('f6000000-0000-4000-8000-000000000001') -> 'reports') e
   where e ->> 'source' = 'room' and e ->> 'messageId' <> (select id::text from sent where n = 1)
   limit 1),
  null,
  'and no other room entry of this test'
);

update public.partner_spaces set paused = true, pause_reason = 'Revisão.', paused_at = now() where id = (select id from spaces);

select is(
  public.media_image_readable('f6000000-0000-4000-8000-000000000004', 'e9000000-0000-4000-8000-000000000001'),
  null,
  'a paused room''s images are not read by members'
);
select is(
  public.media_image_readable('f6000000-0000-4000-8000-000000000003', 'e9000000-0000-4000-8000-000000000001'),
  null,
  'nor by its owner'
);
select is(
  public.media_image_readable('f6000000-0000-4000-8000-000000000005', 'e9000000-0000-4000-8000-000000000001'),
  'image/jpeg',
  'its sender still reads their own (media v1, reading 9)'
);
select is(
  public.media_image_readable('f6000000-0000-4000-8000-000000000001', 'e9000000-0000-4000-8000-000000000001'),
  'image/jpeg',
  'and an admin reads a reported one while it is reported'
);
select is(pg_temp.state('e9000000-0000-4000-8000-000000000001'), 'attached', 'a pause keeps the images');
select is(
  public.media_image_readable('f6000000-0000-4000-8000-000000000001', 'e9000000-0000-4000-8000-000000000008'),
  null,
  'an admin reads no unreported image of a paused room'
);

update public.partner_spaces set paused = false, pause_reason = null, paused_at = null where id = (select id from spaces);

-- Deleting -----------------------------------------------------------------------

select lives_ok(
  $$ select public.report_admin_delete_message('f6000000-0000-4000-8000-000000000001', (select id from sent where n = 1)) $$,
  'an admin''s delete-message goes through'
);
select is(pg_temp.state('e9000000-0000-4000-8000-000000000001'), 'deleted', 'and deletes the image at once');

insert into sent
select 3, (public.partner_room_send_message('f6000000-0000-4000-8000-000000000005', (select id from spaces), 'Três.', 'e9000000-0000-4000-8000-000000000002') ->> 'id')::uuid;
select lives_ok(
  $$ select public.partner_room_delete('f6000000-0000-4000-8000-000000000003', (select id from spaces), (select id from sent where n = 3)) $$,
  'the room''s owner deletes a member''s message'
);
select is(pg_temp.state('e9000000-0000-4000-8000-000000000002'), 'deleted', 'and its image is deleted');

insert into sent
select 4, (public.partner_room_send_message('f6000000-0000-4000-8000-000000000008', (select id from spaces), '', 'e9000000-0000-4000-8000-00000000000a') ->> 'id')::uuid;
select lives_ok(
  $$ select public.account_erase('f6000000-0000-4000-8000-000000000008') $$,
  'erasing the author goes through with an image attached'
);
select is(pg_temp.state('e9000000-0000-4000-8000-00000000000a'), 'deleted', 'and its image is deleted');

select ok(
  has_function_privilege('service_role', 'public.partner_room_send_message(uuid, uuid, text, uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.partner_room_messages_forget_image()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.partner_room_send_message(uuid, uuid, text, uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.partner_room_send_message(uuid, uuid, text, uuid)', 'EXECUTE'),
  'the service role executes partner_room_send_message alone'
);

select * from finish();

rollback;
