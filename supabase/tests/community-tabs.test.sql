-- Creating, archiving and deleting Comunidade's tabs (20261227120000,
-- contracts/community/v1, readings chosen 12 and 13): only admins, the ids
-- and names checked, the new tab last in its group or in a new group with
-- its page and no rule, an archived tab seen only by admins and closed to
-- every message write, and a deletion that leaves no trace. Everything rolls
-- back. Runs with `supabase test db`.

begin;

select plan(42);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

create function pg_temp.tab_ids(p_reader uuid)
returns text[]
language sql
as $$
  select coalesce(array_agg(t ->> 'id' order by n), array[]::text[])
  from jsonb_array_elements(public.community_list_tabs(p_reader) -> 'tabs') with ordinality as x(t, n);
$$;

-- Ana: admin. Beto: a Novato member. Caio: Moderador.
select pg_temp.make_user('cd000000-0000-4000-8000-000000000001', 'ana.tabs@example.com', 'anatabs');
select pg_temp.make_user('cd000000-0000-4000-8000-000000000002', 'beto.tabs@example.com', 'betotabs');
select pg_temp.make_user('cd000000-0000-4000-8000-000000000003', 'caio.tabs@example.com', 'caiotabs');

insert into public.user_roles (user_id, role_id) values
  ('cd000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('cd000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000302');

create temporary table sent (n integer primary key, id uuid) on commit drop;

-- Only admins (readings chosen 12).

select throws_ok(
  $$ select public.community_admin_tabs('cd000000-0000-4000-8000-000000000002') $$,
  'OGA01', null, 'a member cannot list the managed tabs'
);
select throws_ok(
  $$ select public.community_admin_create_tab('cd000000-0000-4000-8000-000000000003', 'nova', 'Nova', '', 'boteco', null, null) $$,
  'OGA01', null, 'a moderator cannot create a tab'
);
select throws_ok(
  $$ select public.community_admin_set_archived('cd000000-0000-4000-8000-000000000002', 'memes', true) $$,
  'OGA01', null, 'a member cannot archive a tab'
);
select throws_ok(
  $$ select public.community_admin_delete_tab('cd000000-0000-4000-8000-000000000003', 'memes') $$,
  'OGA01', null, 'a moderator cannot delete a tab'
);

select is(
  (select array_agg(g ->> 'id') from jsonb_array_elements(public.community_admin_tabs('cd000000-0000-4000-8000-000000000001') -> 'groups') g),
  array['comunidade-og', 'boteco', 'ti'],
  'an admin lists the groups in order'
);
select is(
  public.community_admin_tabs('cd000000-0000-4000-8000-000000000001') #> '{tabs,7}',
  '{"id":"memes","name":"Memes","description":"Só os bons.","group":{"id":"boteco","name":"Boteco do OG"},"archived":false,"messageCount":0,"imageCount":0}'::jsonb,
  'and every tab, with the contract''s shape'
);

-- The inputs.

select throws_ok(
  $$ select public.community_admin_create_tab('cd000000-0000-4000-8000-000000000001', 'top-10', 'Top 10', '', 'boteco', null, null) $$,
  'OGA06', null, 'an id with digits is refused'
);
select throws_ok(
  $$ select public.community_admin_create_tab('cd000000-0000-4000-8000-000000000001', 'nova', ' Nova', '', 'boteco', null, null) $$,
  'OGA06', null, 'an untrimmed name is refused'
);
select throws_ok(
  $$ select public.community_admin_create_tab('cd000000-0000-4000-8000-000000000001', 'nova', repeat('a', 41), '', 'boteco', null, null) $$,
  'OGA06', null, 'a name over 40 characters is refused'
);
select throws_ok(
  $$ select public.community_admin_create_tab('cd000000-0000-4000-8000-000000000001', 'nova', 'Nova', repeat('a', 301), 'boteco', null, null) $$,
  'OGA06', null, 'a description over 300 characters is refused'
);
select throws_ok(
  $$ select public.community_admin_create_tab('cd000000-0000-4000-8000-000000000001', 'nova', 'Nova', E'a\nb', 'boteco', null, null) $$,
  'OGA06', null, 'a description with a line break is refused'
);
select throws_ok(
  $$ select public.community_admin_create_tab('cd000000-0000-4000-8000-000000000001', 'nova', 'Nova', '', 'boteco', 'outro', 'Outro') $$,
  'OGA06', null, 'a group and a new group together are refused'
);
select throws_ok(
  $$ select public.community_admin_create_tab('cd000000-0000-4000-8000-000000000001', 'nova', 'Nova', '', 'nenhum', null, null) $$,
  'OGA02', null, 'a group that does not exist is not found'
);
select throws_ok(
  $$ select public.community_admin_create_tab('cd000000-0000-4000-8000-000000000001', 'memes', 'Memes', '', 'ti', null, null) $$,
  'OGA07', null, 'a tab id already taken is refused'
);
select throws_ok(
  $$ select public.community_admin_create_tab('cd000000-0000-4000-8000-000000000001', 'nova', 'Nova', '', null, 'boteco', 'Boteco') $$,
  'OGC01', null, 'a group id already taken is refused'
);

-- Creating (readings chosen 12).

select is(
  public.community_admin_create_tab('cd000000-0000-4000-8000-000000000001', 'sementes', 'Sementes', 'Troca de sementes.', 'comunidade-og', null, null),
  '{"tab":{"id":"sementes","name":"Sementes","description":"Troca de sementes.","group":{"id":"comunidade-og","name":"Comunidade OG"},"archived":false,"messageCount":0,"imageCount":0}}'::jsonb,
  'an admin creates a tab in an existing group'
);
select is(
  public.community_admin_create_tab('cd000000-0000-4000-8000-000000000001', 'plantas-raras', 'Plantas raras', '', null, 'cultivo', 'Cultivo') #>> '{tab,group,name}',
  'Cultivo',
  'and one in a new group'
);
select is(
  pg_temp.tab_ids('cd000000-0000-4000-8000-000000000002'),
  array['apresente-se', 'mural', 'ideias', 'pra-live', 'encontros', 'profissionais', 'sementes', 'boteco', 'memes', 'jukebox',
    'filmes-e-series', 'games', 'ti', 'plantas-raras'],
  'a member sees each new tab last in its group, the new group last'
);
select is(
  (select array_agg(id order by position) from public.community_groups),
  array['comunidade-og', 'boteco', 'ti', 'cultivo'],
  'the new group comes last'
);
select is(
  (select format('%s %s %s %s', area_id, name, gate, array_to_string(actions, ',')) from public.access_pages where id = 'comunidade.sementes'),
  'comunidade Sementes rules view,participate,moderate',
  'the new tab has its catalogue page'
);
select is(
  (select count(*)::integer from public.access_rules where target_id = 'comunidade.sementes'),
  0,
  'with no rule of its own'
);
select ok(
  (public.community_list_tabs('cd000000-0000-4000-8000-000000000002') -> 'tabs') @> '[{"id":"sementes","canPost":true}]'::jsonb,
  'so a member writes in it, as the area allows'
);
select is(
  (select array_agg(action) from public.access_audit_log where details ->> 'tabId' = 'sementes'),
  array['community_tab_created'],
  'the creation is in the audit log'
);

-- Archiving (readings chosen 13).

insert into sent (n, id)
select 1, (public.community_send_message('cd000000-0000-4000-8000-000000000002', 'memes', 'Antes de arquivar', null) ->> 'id')::uuid;

select is(
  public.community_admin_set_archived('cd000000-0000-4000-8000-000000000001', 'memes', true) #>> '{tab,archived}',
  'true',
  'an admin archives a tab'
);
select ok(
  not ('memes' = any (pg_temp.tab_ids('cd000000-0000-4000-8000-000000000002'))),
  'a member no longer sees it'
);
select throws_ok(
  $$ select public.community_get_tab('cd000000-0000-4000-8000-000000000003', 'memes') $$,
  'OGA02', null, 'a moderator finds no such tab'
);
select ok(
  (public.community_list_tabs('cd000000-0000-4000-8000-000000000001') -> 'tabs') @> '[{"id":"memes","canPost":false}]'::jsonb,
  'an admin still sees it, with no posting'
);
select is(
  jsonb_array_length(public.community_list_messages('cd000000-0000-4000-8000-000000000001', 'memes', null, null, 51) -> 'messages'),
  1,
  'and reads its feed'
);
select throws_ok(
  $$ select public.community_send_message('cd000000-0000-4000-8000-000000000001', 'memes', 'Oi', null) $$,
  'OGA01', null, 'nobody posts in an archived tab, admins included'
);
select throws_ok(
  format($$ select public.community_remove_message('cd000000-0000-4000-8000-000000000001', 'memes', %L, 'Motivo') $$, (select id from sent where n = 1)),
  'OGA01', null, 'nor removes a message from it'
);
select is(
  public.community_admin_set_archived('cd000000-0000-4000-8000-000000000001', 'memes', true) #>> '{tab,archived}',
  'true',
  'archiving it again changes nothing'
);
select is(
  public.community_admin_set_archived('cd000000-0000-4000-8000-000000000001', 'memes', false) #>> '{tab,messageCount}',
  '1',
  'unarchiving brings it back with its messages'
);
select ok(
  'memes' = any (pg_temp.tab_ids('cd000000-0000-4000-8000-000000000002')),
  'and a member sees it again'
);
select is(
  (select array_agg(action order by id) from public.access_audit_log where details ->> 'tabId' = 'memes'),
  array['community_tab_archived', 'community_tab_unarchived'],
  'each change is in the audit log once'
);

-- Deleting without a trace (readings chosen 12).

insert into public.media_images (id, user_id, use, content_type, bytes, width, height, expires_at)
values ('cd100000-0000-4000-8000-000000000001', 'cd000000-0000-4000-8000-000000000002', 'message', 'image/jpeg', 100, 800, 600, now() + interval '1 hour');
insert into sent (n, id)
select 2, (public.community_send_message('cd000000-0000-4000-8000-000000000002', 'memes', '', 'cd100000-0000-4000-8000-000000000001') ->> 'id')::uuid;
select public.community_report_message('cd000000-0000-4000-8000-000000000003', 'memes', (select id from sent where n = 1));
select public.community_remove_message('cd000000-0000-4000-8000-000000000003', 'memes', (select id from sent where n = 1), 'Motivo');
select public.community_mark_read('cd000000-0000-4000-8000-000000000002', 'memes');
select public.community_set_pin('cd000000-0000-4000-8000-000000000002', 'memes', true);
insert into public.account_overrides (user_id, target_id, action, effect, reason) values
  ('cd000000-0000-4000-8000-000000000002', 'comunidade.memes', 'view', 'allow', 'Teste.');
insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values ('comunidade.memes', 'view', 'novato', 'basic');

select is(
  (public.community_admin_tabs('cd000000-0000-4000-8000-000000000001') #> '{tabs,8}') - 'description'::text,
  '{"id":"memes","name":"Memes","group":{"id":"boteco","name":"Boteco do OG"},"archived":false,"messageCount":2,"imageCount":1}'::jsonb,
  'the managed tab counts its messages and images'
);

select lives_ok(
  $$ select public.community_admin_delete_tab('cd000000-0000-4000-8000-000000000001', 'memes') $$,
  'an admin deletes a tab'
);
select is(
  (select count(*)::integer from public.community_messages where tab_id = 'memes')
    + (select count(*)::integer from public.community_reads where tab_id = 'memes')
    + (select count(*)::integer from public.community_feed_heads where tab_id = 'memes')
    + (select count(*)::integer from public.community_feed_deletions where tab_id = 'memes')
    + (select count(*)::integer from public.community_report_resolutions where tab_id = 'memes')
    + (select count(*)::integer from public.feed_pins where kind = 'community_tab' and target_id = 'memes'),
  0,
  'its messages, reads, feed, resolutions and pins are gone'
);
select is(
  (select state from public.media_images where id = 'cd100000-0000-4000-8000-000000000001'),
  'deleted',
  'its image is deleted at once'
);
select is(
  (select count(*)::integer from public.access_pages where id = 'comunidade.memes')
    + (select count(*)::integer from public.access_rules where target_id = 'comunidade.memes')
    + (select count(*)::integer from public.account_overrides where target_id = 'comunidade.memes')
    + (select count(*)::integer from public.community_tabs where id = 'memes'),
  0,
  'its page, rules and exceptions are gone'
);
select is(
  (select count(*)::integer from public.access_audit_log
   where details ->> 'tabId' = 'memes' or details ->> 'targetId' = 'comunidade.memes'),
  0,
  'and no audit row names it'
);
select throws_ok(
  $$ delete from public.access_audit_log where details ->> 'tabId' = 'sementes' $$,
  'OGA10', null, 'outside the deletion the audit log stays append-only'
);

select public.community_admin_delete_tab('cd000000-0000-4000-8000-000000000001', 'plantas-raras');

select is(
  (select array_agg(id order by position) from public.community_groups),
  array['comunidade-og', 'boteco', 'ti'],
  'a group left with no tab goes with its last one'
);

select * from finish();

rollback;
