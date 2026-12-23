-- Comunidade's images, the admins' report queue and the LGPD functions
-- (20261223200100 and 20261223200200; contracts/community/v1, readings
-- chosen 7 and 8; contracts/diaries/v1, readings chosen 20): only the
-- sender's own pending message image is attached, in the same transaction;
-- whoever may view the tab reads it, and admins while it is reported; the
-- queue lists, ignores, removes and suspends; every removal and delete
-- deletes the image; erasure, export and the retention purge cover the
-- community tables; erasing a moderator who removed a discussion message
-- works. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(52);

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

-- The queue's community entry for a message, as an admin reads it.
create function pg_temp.entry(p_message uuid)
returns jsonb
language sql
as $$
  select e
  from jsonb_array_elements(public.report_admin_entries('cd000000-0000-4000-8000-000000000001') -> 'reports') e
  where (e ->> 'messageId')::uuid = p_message;
$$;

-- Alice: an admin. Nina and Otto: Novato members. Rui: denied view on
-- «Memes». Mara: Moderador. Lu: a member whose account is erased.
select pg_temp.make_user('cd000000-0000-4000-8000-000000000001', 'alice.cqueue@example.com', 'alicecq');
select pg_temp.make_user('cd000000-0000-4000-8000-000000000002', 'nina.cqueue@example.com', 'ninacq');
select pg_temp.make_user('cd000000-0000-4000-8000-000000000003', 'otto.cqueue@example.com', 'ottocq');
select pg_temp.make_user('cd000000-0000-4000-8000-000000000004', 'rui.cqueue@example.com', 'ruicq');
select pg_temp.make_user('cd000000-0000-4000-8000-000000000005', 'mara.cqueue@example.com', 'maracq');
select pg_temp.make_user('cd000000-0000-4000-8000-000000000006', 'lu.cqueue@example.com', 'lucq');

insert into public.user_roles (user_id, role_id) values
  ('cd000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('cd000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000302');
insert into public.account_overrides (user_id, target_id, action, effect, reason)
values ('cd000000-0000-4000-8000-000000000004', 'comunidade.memes', 'view', 'deny', 'Teste.');

-- Otto's images: pending message images, a pending avatar, an expired
-- message image and a deleted one. Nina's: one pending message image. Lu's:
-- one.
select pg_temp.image('cf000000-0000-4000-8000-000000000001', 'cd000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('cf000000-0000-4000-8000-000000000002', 'cd000000-0000-4000-8000-000000000003', 'avatar', '1 day');
select pg_temp.image('cf000000-0000-4000-8000-000000000003', 'cd000000-0000-4000-8000-000000000003', 'message', '-1 minute');
select pg_temp.image('cf000000-0000-4000-8000-000000000004', 'cd000000-0000-4000-8000-000000000003', 'message', '1 day');
update public.media_images set state = 'deleted', deleted_at = now() where id = 'cf000000-0000-4000-8000-000000000004';
select pg_temp.image('cf000000-0000-4000-8000-000000000005', 'cd000000-0000-4000-8000-000000000002', 'message', '1 day');
select pg_temp.image('cf000000-0000-4000-8000-000000000006', 'cd000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('cf000000-0000-4000-8000-000000000007', 'cd000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('cf000000-0000-4000-8000-000000000008', 'cd000000-0000-4000-8000-000000000003', 'message', '1 day');
select pg_temp.image('cf000000-0000-4000-8000-000000000009', 'cd000000-0000-4000-8000-000000000006', 'message', '1 day');

create temporary table sent (n integer primary key, id uuid) on commit drop;

-- Attaching (readings chosen 8).

select throws_ok(
  $$ select public.community_send_message('cd000000-0000-4000-8000-000000000003', 'memes', '', 'cf000000-0000-4000-8000-000000000005') $$,
  'OGD02', null, 'a message cannot carry another account''s image'
);
select throws_ok(
  $$ select public.community_send_message('cd000000-0000-4000-8000-000000000003', 'memes', '', 'cf000000-0000-4000-8000-000000000002') $$,
  'OGD02', null, 'nor an avatar'
);
select throws_ok(
  $$ select public.community_send_message('cd000000-0000-4000-8000-000000000003', 'memes', '', 'cf000000-0000-4000-8000-000000000003') $$,
  'OGD02', null, 'nor an expired image'
);
select throws_ok(
  $$ select public.community_send_message('cd000000-0000-4000-8000-000000000003', 'memes', '', 'cf000000-0000-4000-8000-000000000004') $$,
  'OGD02', null, 'nor a deleted one'
);
select throws_ok(
  $$ select public.community_send_message('cd000000-0000-4000-8000-000000000004', 'memes', '', 'cf000000-0000-4000-8000-000000000001') $$,
  'OGA02', null, 'a hidden tab refuses before the image is looked at'
);
select is(
  (select count(*)::integer from public.community_messages where tab_id = 'memes'),
  0,
  'a refused post creates nothing'
);
select is(pg_temp.state('cf000000-0000-4000-8000-000000000001'), 'pending', 'and attaches nothing');

insert into sent
select 1, (public.community_send_message('cd000000-0000-4000-8000-000000000003', 'memes', '', 'cf000000-0000-4000-8000-000000000001') ->> 'id')::uuid;

select is(
  (select m - 'id' - 'createdAt'
   from jsonb_array_elements(public.community_list_messages('cd000000-0000-4000-8000-000000000003', 'memes', null, null, 51) -> 'messages') m),
  '{"author":{"nickname":"ottocq"},"text":"","image":{"id":"cf000000-0000-4000-8000-000000000001","width":2048,"height":1536},"editedAt":null,"removed":false,"canEdit":true,"canDelete":true,"canReport":false,"canRemove":false}'::jsonb,
  'a message may be only an image, read with its size'
);
select is(pg_temp.state('cf000000-0000-4000-8000-000000000001'), 'attached', 'the image is attached at once');
select throws_ok(
  $$ select public.community_send_message('cd000000-0000-4000-8000-000000000003', 'boteco', '', 'cf000000-0000-4000-8000-000000000001') $$,
  'OGD02', null, 'an image already attached cannot be attached again'
);
select is(
  (public.community_get_tab('cd000000-0000-4000-8000-000000000002', 'memes') -> 'lastMessage') - 'createdAt',
  '{"author":{"nickname":"ottocq"},"text":"","hasImage":true,"removed":false}'::jsonb,
  'the tab''s newest message says it has an image'
);
select is(
  public.community_edit_message('cd000000-0000-4000-8000-000000000003', 'memes', (select id from sent where n = 1), '') ->> 'text',
  '',
  'an edit may leave the text empty on a message with an image'
);

-- Reading the image.

select is(
  public.media_image_readable('cd000000-0000-4000-8000-000000000002', 'cf000000-0000-4000-8000-000000000001'),
  'image/jpeg',
  'whoever may view the tab reads the image'
);
select is(
  public.media_image_readable('cd000000-0000-4000-8000-000000000004', 'cf000000-0000-4000-8000-000000000001'),
  null,
  'a member without view on the tab does not'
);

-- An account reads its own attached images, whatever area attached them
-- (media v1, reading 9, dev's 20261223150600), here even while it may no
-- longer view the tab.
insert into public.account_overrides (user_id, target_id, action, effect, reason)
values ('cd000000-0000-4000-8000-000000000003', 'comunidade.memes', 'view', 'deny', 'Teste.');
select is(
  public.media_image_readable('cd000000-0000-4000-8000-000000000003', 'cf000000-0000-4000-8000-000000000001'),
  'image/jpeg',
  'the author reads their own community image'
);
delete from public.account_overrides
where user_id = 'cd000000-0000-4000-8000-000000000003' and target_id = 'comunidade.memes';

-- The admins' queue (diaries v1, readings chosen 20).

insert into sent
select 2, (public.community_send_message('cd000000-0000-4000-8000-000000000003', 'boteco', 'Vendo clone.', 'cf000000-0000-4000-8000-000000000006') ->> 'id')::uuid;
insert into sent
select 3, (public.community_send_message('cd000000-0000-4000-8000-000000000003', 'boteco', 'Três.', null) ->> 'id')::uuid;
insert into sent
select 4, (public.community_send_message('cd000000-0000-4000-8000-000000000003', 'boteco', 'Quatro.', 'cf000000-0000-4000-8000-000000000007') ->> 'id')::uuid;
select public.community_report_message('cd000000-0000-4000-8000-000000000002', 'boteco', (select id from sent where n = 2));
select public.community_report_message('cd000000-0000-4000-8000-000000000004', 'boteco', (select id from sent where n = 2));
select public.community_report_message('cd000000-0000-4000-8000-000000000002', 'boteco', (select id from sent where n = 3));
select public.community_report_message('cd000000-0000-4000-8000-000000000002', 'boteco', (select id from sent where n = 4));

select is(
  pg_temp.entry((select id from sent where n = 2)) - 'sentAt' - 'firstReportedAt' - 'lastReportedAt',
  jsonb_build_object(
    'messageId', (select id from sent where n = 2),
    'source', 'community',
    'tab', jsonb_build_object('id', 'boteco', 'name', 'Boteco'),
    'author', jsonb_build_object('accountId', 'cd000000-0000-4000-8000-000000000003', 'nickname', 'ottocq', 'isAdmin', false),
    'text', 'Vendo clone.',
    'image', jsonb_build_object('id', 'cf000000-0000-4000-8000-000000000006', 'width', 2048, 'height', 1536),
    'reporters', jsonb_build_array('ninacq', 'ruicq')
  ),
  'a reported community message is a community message entry, with its tab and image'
);
select is(
  pg_temp.entry((select id from sent where n = 3)) -> 'image',
  'null'::jsonb,
  'and one with no image carries null'
);
select is(
  public.media_image_readable('cd000000-0000-4000-8000-000000000001', 'cf000000-0000-4000-8000-000000000006'),
  'image/jpeg',
  'an admin reads the image of a reported message'
);
select throws_ok(
  format($$ select public.report_admin_pause('cd000000-0000-4000-8000-000000000001', %L, 'Pausa.') $$, (select id from sent where n = 2)),
  'OGA02', null, 'pause on a community message is not found'
);

select is(public.report_admin_ignore('cd000000-0000-4000-8000-000000000001', (select id from sent where n = 3)), 1, 'an admin ignores a report');
select is(
  (select (z.action, z.reports, z.actor_id)::text
   from public.community_reports r join public.community_report_resolutions z on z.id = r.resolution_id
   where r.message_id = (select id from sent where n = 3)),
  '(ignored,1,cd000000-0000-4000-8000-000000000001)',
  'which closes its open reports'
);
select is(
  (select details from public.access_audit_log where action = 'community_report_ignored'),
  jsonb_build_object('messageId', (select id from sent where n = 3), 'tabId', 'boteco', 'reports', 1),
  'and writes community_report_ignored'
);
select is(pg_temp.entry((select id from sent where n = 3)), null, 'and leaves the queue');
select throws_ok(
  format($$ select public.report_admin_ignore('cd000000-0000-4000-8000-000000000001', %L) $$, (select id from sent where n = 3)),
  'OGA02', null, 'a message with no open report is not found'
);
select throws_ok(
  format($$ select public.report_admin_ignore('cd000000-0000-4000-8000-000000000005', %L) $$, (select id from sent where n = 2)),
  'OGA01', null, 'the queue stays the admins'''
);

select is(public.report_admin_delete_message('cd000000-0000-4000-8000-000000000001', (select id from sent where n = 2)), 1, 'an admin deletes a reported message');
select is(
  (select (removed_at is not null, removed_by::text, removal_reason)::text from public.community_messages where id = (select id from sent where n = 2)),
  '(t,cd000000-0000-4000-8000-000000000001,"Removida em «Denúncias».")',
  'as the moderation''s removal, with the queue''s reason'
);
select is(pg_temp.state('cf000000-0000-4000-8000-000000000006'), 'deleted', 'and its image is deleted at once');
select is(
  (select array_agg(details ->> 'reason') from public.access_audit_log where action = 'community_message_removed' and actor_id = 'cd000000-0000-4000-8000-000000000001'),
  array['Removida em «Denúncias».'],
  'with the removal''s audit row'
);
select is(
  (select array_agg(distinct z.action) from public.community_reports r join public.community_report_resolutions z on z.id = r.resolution_id
   where r.message_id = (select id from sent where n = 2)),
  array['message-removed'],
  'closing both its reports'
);
select is(
  public.media_image_readable('cd000000-0000-4000-8000-000000000001', 'cf000000-0000-4000-8000-000000000006'),
  null,
  'nobody reads the image of a removed message'
);

select is(
  public.report_admin_suspend('cd000000-0000-4000-8000-000000000001', (select id from sent where n = 4), '7d', 'Spam repetido.', true),
  1,
  'an admin suspends the author and removes the message'
);
select is(
  (select standing from public.account_access where user_id = 'cd000000-0000-4000-8000-000000000003'),
  'suspended',
  'the author is suspended'
);
select is(
  (select (removal_reason, removed_at is not null)::text from public.community_messages where id = (select id from sent where n = 4)),
  '("Spam repetido.",t)',
  'the message is removed with the suspension''s reason'
);
select is(pg_temp.state('cf000000-0000-4000-8000-000000000007'), 'deleted', 'and its image is deleted');
select is(
  (select details - 'reports' from public.access_audit_log where action = 'community_report_author_suspended'),
  jsonb_build_object('messageId', (select id from sent where n = 4), 'tabId', 'boteco', 'duration', '7d', 'messageRemoved', true),
  'with community_report_author_suspended'
);
update public.account_access set standing = 'ok', standing_until = null, standing_reason = null
where user_id = 'cd000000-0000-4000-8000-000000000003';

-- The author's delete deletes the image.

insert into sent
select 5, (public.community_send_message('cd000000-0000-4000-8000-000000000003', 'boteco', 'Cinco.', 'cf000000-0000-4000-8000-000000000008') ->> 'id')::uuid;
select public.community_delete_message('cd000000-0000-4000-8000-000000000003', 'boteco', (select id from sent where n = 5));
select is(pg_temp.state('cf000000-0000-4000-8000-000000000008'), 'deleted', 'the author deleting a message deletes its image');

-- The moderation's removal deletes the image.

select public.community_remove_message('cd000000-0000-4000-8000-000000000005', 'memes', (select id from sent where n = 1), 'Fora do tema.');
select is(pg_temp.state('cf000000-0000-4000-8000-000000000001'), 'deleted', 'the moderation''s removal deletes the image');

-- Export (LGPD art. 18, II and V).

select public.community_mark_read('cd000000-0000-4000-8000-000000000002', 'boteco');
select public.community_set_pin('cd000000-0000-4000-8000-000000000002', 'boteco', true);
insert into sent
select 6, (public.community_send_message('cd000000-0000-4000-8000-000000000002', 'ti', 'Da Nina.', null) ->> 'id')::uuid;

select is(
  (select jsonb_agg(m - 'id' - 'createdAt') from jsonb_array_elements(public.account_export('cd000000-0000-4000-8000-000000000002') -> 'communityMessages') m),
  '[{"tabId":"ti","body":"Da Nina.","editedAt":null,"removedAt":null,"removalReason":null}]'::jsonb,
  'the export carries the account''s community messages'
);
select is(
  (select array_agg(r ->> 'kind' order by r ->> 'kind') from jsonb_array_elements(public.account_export('cd000000-0000-4000-8000-000000000002') -> 'reportsFiled') r),
  array['community-message', 'community-message', 'community-message'],
  'the community messages it reported'
);
select is(
  (select jsonb_agg(r - 'readAt') from jsonb_array_elements(public.account_export('cd000000-0000-4000-8000-000000000002') -> 'reads') r),
  '[{"kind":"community-tab","target":"boteco"}]'::jsonb,
  'the tabs it read'
);
select is(
  (select jsonb_agg(p - 'pinnedAt') from jsonb_array_elements(public.account_export('cd000000-0000-4000-8000-000000000002') -> 'pins') p),
  '[{"kind":"community_tab","target":"boteco"}]'::jsonb,
  'and the tabs it pinned'
);
select ok(
  not (public.account_export('cd000000-0000-4000-8000-000000000003')::text like '%Da Nina%'),
  'and never another account''s message'
);

-- Erasure.

insert into sent
select 7, (public.community_send_message('cd000000-0000-4000-8000-000000000006', 'boteco', 'Da Lu.', 'cf000000-0000-4000-8000-000000000009') ->> 'id')::uuid;
select public.community_report_message('cd000000-0000-4000-8000-000000000002', 'boteco', (select id from sent where n = 7));
select public.report_admin_ignore('cd000000-0000-4000-8000-000000000001', (select id from sent where n = 7));
select public.account_erase('cd000000-0000-4000-8000-000000000006');
select is(
  (select count(*)::integer from public.community_messages where author_id = 'cd000000-0000-4000-8000-000000000006'),
  0,
  'an erased account''s community messages go with it'
);
select is(pg_temp.state('cf000000-0000-4000-8000-000000000009'), 'deleted', 'and their images at once');
select is(
  (select count(*)::integer from public.community_report_resolutions where author_id = 'cd000000-0000-4000-8000-000000000006'),
  0,
  'and the resolutions of the reports against them'
);

-- A Moderador who removed a community message and a discussion message is
-- erased: the removals stay, without them.
insert into sent
select 8, (public.discussion_start(
  'cd000000-0000-4000-8000-000000000002', 'duvidas', array['pragas'], 'Uma dúvida', 'uma duvida', 'Abertura.', 'abertura.', null
) ->> 'id')::uuid;
insert into sent
select 9, (public.discussion_send_message('cd000000-0000-4000-8000-000000000003', (select id from sent where n = 8), 'Resposta.', null) ->> 'id')::uuid;
select public.discussion_remove_message('cd000000-0000-4000-8000-000000000005', (select id from sent where n = 8), (select id from sent where n = 9), 'Fora do tema.');
select lives_ok(
  $$ select public.account_erase('cd000000-0000-4000-8000-000000000005') $$,
  'a moderator who removed messages can be erased'
);
select is(
  (select (removed_at is not null, removed_by, removal_reason)::text from public.community_messages where id = (select id from sent where n = 1)),
  '(t,,"Fora do tema.")',
  'the community removal stays, without who made it'
);
select is(
  (select (removed_at is not null, removed_by, removal_reason)::text from public.discussion_messages where id = (select id from sent where n = 9)),
  '(t,,"Fora do tema.")',
  'and so does the discussion removal'
);
select public.account_erase('cd000000-0000-4000-8000-000000000001');
select is(
  (select array_agg(distinct actor_id) from public.community_report_resolutions where message_id = (select id from sent where n = 3)),
  array['00000000-0000-0000-0000-000000000000'::uuid],
  'an erased admin''s resolutions name no one'
);

-- The retention purge.

update public.community_report_resolutions set resolved_at = now() - interval '13 months' where message_id = (select id from sent where n = 3);
insert into public.community_feed_deletions (tab_id, version, message_id, deleted_at)
values ('jukebox', 1, gen_random_uuid(), now() - interval '31 days');
insert into public.community_feed_heads (tab_id, version) values ('jukebox', 1);
select is(
  (select jsonb_build_object('a', value -> 'communityReportResolutions', 'b', value -> 'communityFeedDeletions')
   from (select public.privacy_purge() as value) p),
  '{"a": 1, "b": 1}'::jsonb,
  'the purge erases community resolutions older than a year and deletions older than 30 days'
);
select is(
  (select (version, floor)::text from public.community_feed_heads where tab_id = 'jukebox'),
  '(1,1)',
  'raising the feed''s floor'
);

select * from finish();

rollback;
