-- The creators' rooms (20261220120000; creator rooms v1, partners v1 reading
-- 12, diaries v1 reading 18): a creator's content has no coupons and no
-- products; members and the creator write in the room of a published,
-- unpaused creator's space; the author edits and deletes, the owner deletes
-- any message; reports reach report_admin_entries and the queue's actions;
-- a summary carries the room's newest message. Everything rolls back. Runs
-- with `supabase test db`.

begin;

select plan(44);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

create function pg_temp.content(p_name text, p_coupons jsonb, p_products jsonb)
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
    'coupons', p_coupons,
    'products', p_products
  );
$$;

-- Creates, sends and approves a space (Mara moderates); returns its id.
create function pg_temp.publish(p_owner uuid, p_section text, p_content jsonb)
returns uuid
language plpgsql
as $$
declare
  v_body jsonb;
  v_id uuid;
begin
  v_body := public.partner_create(p_owner, p_section, p_content, lower(p_content ->> 'name'), lower(p_content ->> 'name'));
  v_id := (v_body ->> 'id')::uuid;
  v_body := public.partner_submit(p_owner, v_id, (v_body ->> 'updatedAt')::timestamptz);
  perform public.partner_decide('f5000000-0000-4000-8000-000000000004', v_id, 'approve', null, (v_body ->> 'updatedAt')::timestamptz);

  return v_id;
end;
$$;

-- Alice: admin. Gil: Parceiro OG Lab. Caio: Criador de conteúdo. Mara:
-- Moderador. Ana and Zé (no nickname): Novato members.
select pg_temp.make_user('f5000000-0000-4000-8000-000000000001', 'alice.rooms@example.com', 'alice');
select pg_temp.make_user('f5000000-0000-4000-8000-000000000002', 'gil.rooms@example.com', 'growboxsul');
select pg_temp.make_user('f5000000-0000-4000-8000-000000000003', 'caio.rooms@example.com', 'canal.do.cultivo');
select pg_temp.make_user('f5000000-0000-4000-8000-000000000004', 'mara.rooms@example.com', 'mara');
select pg_temp.make_user('f5000000-0000-4000-8000-000000000005', 'ana.rooms@example.com', 'aninha');
select pg_temp.make_user('f5000000-0000-4000-8000-000000000006', 'ze.rooms@example.com', null);

insert into public.user_roles (user_id, role_id) values
  ('f5000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('f5000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000304'),
  ('f5000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000306'),
  ('f5000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000302');

-- No coupons and no products for a creator ------------------------------------

select throws_ok(
  $$ select public.partner_create('f5000000-0000-4000-8000-000000000003', 'criadores',
       pg_temp.content('Canal do Cultivo', '[{"id": null, "percent": 10, "code": "CANAL10", "scope": "Em tudo", "validUntil": null}]'::jsonb, '[]'::jsonb),
       'canal', 'canal') $$,
  'OGA06',
  null,
  'a creator''s space takes no coupon'
);
select throws_ok(
  $$ select public.partner_create('f5000000-0000-4000-8000-000000000003', 'criadores',
       pg_temp.content('Canal do Cultivo', '[]'::jsonb, '[{"id": null, "name": "Ep. 13", "description": "", "url": null}]'::jsonb),
       'canal', 'canal') $$,
  'OGA06',
  null,
  'nor a product'
);

create temporary table spaces (name text primary key, id uuid) on commit drop;
insert into spaces values
  ('canal', pg_temp.publish('f5000000-0000-4000-8000-000000000003', 'criadores', pg_temp.content('@canal.do.cultivo', '[]'::jsonb, '[]'::jsonb))),
  ('growbox', pg_temp.publish('f5000000-0000-4000-8000-000000000002', 'oficiais',
     pg_temp.content('Growbox Sul', '[{"id": null, "percent": 10, "code": "OGLAB10", "scope": "Em tudo", "validUntil": null}]'::jsonb, '[]'::jsonb)));

select is(
  (select count(*)::integer from public.partner_coupons where space_id = (select id from spaces where name = 'growbox')),
  2,
  'the other sections keep their coupons, draft and published'
);

-- Writing in the room -------------------------------------------------------------

select is(
  public.partner_room_messages_page('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), null, null, 51) -> 'messages',
  '[]'::jsonb,
  'a new room has no message'
);
select throws_ok(
  $$ select public.partner_room_messages_page('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'growbox'), null, null, 51) $$,
  'OGA02',
  null,
  'a space outside criadores has no room'
);
select throws_ok(
  $$ select public.partner_room_messages_page('f5000000-0000-4000-8000-000000000005', 'f5000000-0000-4000-8000-0000000000ff', null, null, 51) $$,
  'OGA02',
  null,
  'nor an unknown id'
);
select throws_ok(
  $$ select public.partner_room_messages_page('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), now(), null, 51) $$,
  'OGA06',
  null,
  'half a cursor is invalid'
);
select throws_ok(
  $$ select public.partner_room_post('f5000000-0000-4000-8000-000000000006', (select id from spaces where name = 'canal'), 'Oi!') $$,
  'OGD01',
  null,
  'an account with no nickname cannot write'
);

create temporary table messages (name text primary key, body jsonb) on commit drop;
insert into messages values
  ('creator', public.partner_room_post('f5000000-0000-4000-8000-000000000003', (select id from spaces where name = 'canal'), 'Saiu o ep. 13. Contem como foi.'));
-- One transaction shares one now(): the creator's message is a minute older.
update public.partner_room_messages set created_at = created_at - interval '1 minute'
where id = (select (body ->> 'id')::uuid from messages where name = 'creator');
create temporary table marks (name text primary key, version bigint) on commit drop;
insert into marks values ('before_ana', (public.partner_room_feed_state((select id from spaces where name = 'canal'))).version);
insert into messages values
  ('ana', public.partner_room_post('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), 'Testei no meu solo vivo.'));

select is(
  (select body -> 'isCreator' from messages where name = 'creator'),
  'true'::jsonb,
  'the owner''s message is the creator''s'
);
select is(
  (select format('%s %s %s %s', body -> 'isCreator', body -> 'canEdit', body -> 'canDelete', body -> 'canReport') from messages where name = 'ana'),
  'false true true false',
  'a member''s own message: edit and delete, no report'
);
select is(
  (select format('%s %s %s', m -> 'canEdit', m -> 'canDelete', m -> 'canReport')
   from jsonb_array_elements(public.partner_room_messages_page('f5000000-0000-4000-8000-000000000003', (select id from spaces where name = 'canal'), null, null, 51) -> 'messages') m
   where m ->> 'id' = (select body ->> 'id' from messages where name = 'ana')),
  'false true true',
  'the owner deletes and reports a member''s message, but does not edit it'
);
select is(
  (select array_agg(m.value ->> 'text' order by m.ordinality)
   from jsonb_array_elements(public.partner_room_messages_page('f5000000-0000-4000-8000-000000000002', (select id from spaces where name = 'canal'), null, null, 51) -> 'messages') with ordinality m(value, ordinality)),
  array['Testei no meu solo vivo.', 'Saiu o ep. 13. Contem como foi.'],
  'the page is newest first'
);
select is(
  jsonb_array_length(public.partner_room_messages_page('f5000000-0000-4000-8000-000000000002', (select id from spaces where name = 'canal'), null, null, 1) -> 'messages'),
  1,
  'the page takes p_limit'
);

select throws_ok(
  $$ select public.partner_room_edit('f5000000-0000-4000-8000-000000000003', (select id from spaces where name = 'canal'), (select (body ->> 'id')::uuid from messages where name = 'ana'), 'Outro texto') $$,
  'OGA01',
  null,
  'only the author edits, not the owner'
);
select is(
  (select format('%s %s', b ->> 'text', (b -> 'editedAt' <> 'null'::jsonb)::text)
   from (select public.partner_room_edit('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), (select (body ->> 'id')::uuid from messages where name = 'ana'), 'Testei no meu solo vivo, deu certo.') as b) x),
  'Testei no meu solo vivo, deu certo. true',
  'the author edits'
);
select throws_ok(
  $$ select public.partner_room_edit('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'growbox'), (select (body ->> 'id')::uuid from messages where name = 'ana'), 'x') $$,
  'OGA02',
  null,
  'a message is found only in its room'
);

-- Changes --------------------------------------------------------------------

select is(
  (select format('%s %s', b -> 'reset', jsonb_array_length(b -> 'messages'))
   from (select public.partner_room_changes('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), null, 100) as b) x),
  'false 0',
  'without since, the version alone'
);
select is(
  (select array_agg(m ->> 'text')
   from jsonb_array_elements(public.partner_room_changes('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), (select version from marks where name = 'before_ana'), 100) -> 'messages') m),
  array['Testei no meu solo vivo, deu certo.'],
  'since a version, the messages posted or edited after it'
);
select is(
  public.partner_room_changes('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), 999, 100) -> 'reset',
  'true'::jsonb,
  'a version newer than the feed is a reset'
);
select throws_ok(
  $$ select public.partner_room_changes('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), -1, 100) $$,
  'OGA06',
  null,
  'a negative version is invalid'
);

-- The summary's lastMessage ----------------------------------------------------

select is(
  (select p -> 'lastMessage' ->> 'text'
   from jsonb_array_elements(public.partner_list('f5000000-0000-4000-8000-000000000005', 'criadores', '', null, null, 21) -> 'partners') p),
  'Testei no meu solo vivo, deu certo.',
  'a creator''s summary carries the room''s newest message'
);
select is(
  (select p -> 'lastMessage'
   from jsonb_array_elements(public.partner_list('f5000000-0000-4000-8000-000000000005', 'oficiais', '', null, null, 21) -> 'partners') p),
  'null'::jsonb,
  'any other summary has none'
);

-- Reports and the admins' queue ------------------------------------------------

select throws_ok(
  $$ select public.partner_room_report('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), (select (body ->> 'id')::uuid from messages where name = 'ana')) $$,
  'OGA01',
  null,
  'an author cannot report their own message'
);
select is(
  public.partner_room_report('f5000000-0000-4000-8000-000000000002', (select id from spaces where name = 'canal'), (select (body ->> 'id')::uuid from messages where name = 'ana')),
  1,
  'a member reports'
);
select is(
  public.partner_room_report('f5000000-0000-4000-8000-000000000002', (select id from spaces where name = 'canal'), (select (body ->> 'id')::uuid from messages where name = 'ana')),
  1,
  'a repeat succeeds'
);
select is(
  (select count(*)::integer from public.partner_room_reports),
  1,
  'and counts once'
);
select throws_ok(
  $$ select public.report_admin_entries('f5000000-0000-4000-8000-000000000005') $$,
  'OGA01',
  null,
  'the queue is the admins'''
);
select is(
  (select e - 'firstReportedAt' - 'lastReportedAt' - 'sentAt' - 'messageId'
   from jsonb_array_elements(public.report_admin_entries('f5000000-0000-4000-8000-000000000001') -> 'reports') e
   where e ->> 'source' = 'room'),
  jsonb_build_object(
    'source', 'room',
    'room', jsonb_build_object('id', (select id from spaces where name = 'canal'), 'name', '@canal.do.cultivo'),
    'author', jsonb_build_object('accountId', 'f5000000-0000-4000-8000-000000000005', 'nickname', 'aninha', 'isAdmin', false),
    'text', 'Testei no meu solo vivo, deu certo.',
    'image', null,
    'reporters', jsonb_build_array('growboxsul')
  ),
  'the room message entry names the room, the author and the reporters'
);
select is(
  (select count(*)::integer from jsonb_array_elements(public.report_admin_list('f5000000-0000-4000-8000-000000000001') -> 'reports') e
   where e ->> 'source' = 'room'),
  0,
  'report_admin_list, now a helper of report_admin_entries, lists no room message'
);
select is(
  public.report_admin_ignore('f5000000-0000-4000-8000-000000000001', (select (body ->> 'id')::uuid from messages where name = 'ana')),
  1,
  'ignore closes the reports'
);
select is(
  (select format('%s %s', count(*) filter (where resolution_id is null), count(*)) from public.partner_room_reports),
  '0 1',
  'the report is closed, the message stays'
);
select is(
  (select action from public.access_audit_log where target_user_id = 'f5000000-0000-4000-8000-000000000005' order by id desc limit 1),
  'room_report_ignored',
  'with its audit row'
);
select throws_ok(
  $$ select public.report_admin_ignore('f5000000-0000-4000-8000-000000000001', (select (body ->> 'id')::uuid from messages where name = 'ana')) $$,
  'OGA02',
  null,
  'a message with no open report is not found'
);

select public.partner_room_report('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), (select (body ->> 'id')::uuid from messages where name = 'creator'));
select is(
  public.report_admin_suspend('f5000000-0000-4000-8000-000000000001', (select (body ->> 'id')::uuid from messages where name = 'creator'), '7d', 'Spam.', true),
  1,
  'suspend, deleting the message'
);
select is(
  (select format('%s %s', standing, (select count(*) from public.partner_room_messages where author_id = 'f5000000-0000-4000-8000-000000000003'))
   from public.account_access where user_id = 'f5000000-0000-4000-8000-000000000003'),
  'suspended 0',
  'the author is suspended and the message gone'
);

update public.account_access set standing = 'ok', standing_until = null, standing_reason = null
where user_id = 'f5000000-0000-4000-8000-000000000003';
insert into messages values
  ('again', public.partner_room_post('f5000000-0000-4000-8000-000000000003', (select id from spaces where name = 'canal'), 'Voltei.'));
select public.partner_room_report('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), (select (body ->> 'id')::uuid from messages where name = 'again'));
select is(
  public.report_admin_delete_message('f5000000-0000-4000-8000-000000000001', (select (body ->> 'id')::uuid from messages where name = 'again')),
  1,
  'delete-message deletes a room message'
);
select is(
  (select count(*)::integer from public.access_audit_log
   where target_user_id = 'f5000000-0000-4000-8000-000000000003' and action = 'room_report_message_deleted'),
  1,
  'with its audit row'
);
select throws_ok(
  $$ select public.report_admin_pause('f5000000-0000-4000-8000-000000000001', (select (body ->> 'id')::uuid from messages where name = 'ana'), 'Pausa.') $$,
  'OGA02',
  null,
  'pause on a room message is not found'
);

-- Deleting, and a pause --------------------------------------------------------

select throws_ok(
  $$ select public.partner_room_delete('f5000000-0000-4000-8000-000000000002', (select id from spaces where name = 'canal'), (select (body ->> 'id')::uuid from messages where name = 'ana')) $$,
  'OGA01',
  null,
  'another member cannot delete'
);
select is(
  public.partner_room_delete('f5000000-0000-4000-8000-000000000003', (select id from spaces where name = 'canal'), (select (body ->> 'id')::uuid from messages where name = 'ana')),
  1,
  'the owner deletes a member''s message'
);
select ok(
  public.partner_room_changes('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), (select version from marks where name = 'before_ana'), 100) -> 'deletedIds'
    ? (select body ->> 'id' from messages where name = 'ana'),
  'the deletion is in the changes'
);
select is(
  (select count(*)::integer from public.partner_room_messages),
  0,
  'the room is empty'
);

update public.partner_spaces set paused = true, pause_reason = 'Revisão.', paused_at = now()
where id = (select id from spaces where name = 'canal');
select throws_ok(
  $$ select public.partner_room_post('f5000000-0000-4000-8000-000000000003', (select id from spaces where name = 'canal'), 'Oi') $$,
  'OGA02',
  null,
  'a paused space has no room, for its owner too'
);
select throws_ok(
  $$ select public.partner_room_changes('f5000000-0000-4000-8000-000000000005', (select id from spaces where name = 'canal'), null, 100) $$,
  'OGA02',
  null,
  'and its changes stop'
);

select * from finish();

rollback;
