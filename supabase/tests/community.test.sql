-- Comunidade (20261223200000 and 20261223200100, contracts/community/v1): the
-- catalogue pages and seeded rules, the fixed tabs and their order, the
-- hidden tab, the nickname guard, the reader's flags, hasNew and reads, the
-- author's edit and delete, pins up to ten of every kind, the feed pages and
-- changes, reports, and the moderation's removal with its audit row.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(68);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

-- The ids of the tabs p_reader sees, in order.
create function pg_temp.tab_ids(p_reader uuid)
returns text[]
language sql
as $$
  select coalesce(array_agg(t ->> 'id' order by n), array[]::text[])
  from jsonb_array_elements(public.community_list_tabs(p_reader) -> 'tabs') with ordinality as x(t, n);
$$;

-- The messages of a tab as p_reader reads them, oldest first.
create function pg_temp.feed(p_reader uuid, p_tab text)
returns setof jsonb
language sql
as $$
  select m
  from jsonb_array_elements(public.community_list_messages(p_reader, p_tab, null, null, 51) -> 'messages') m
  order by m ->> 'createdAt', m ->> 'id';
$$;

-- Alice: admin. Nina and Otto: Novato members. Pia: no nickname yet. Mara:
-- Moderador. Rui: denied view on «Memes» and participate on «Boteco».
select pg_temp.make_user('cc000000-0000-4000-8000-000000000001', 'alice.community@example.com', 'alicecom');
select pg_temp.make_user('cc000000-0000-4000-8000-000000000002', 'nina.community@example.com', 'ninacom');
select pg_temp.make_user('cc000000-0000-4000-8000-000000000003', 'otto.community@example.com', 'ottocom');
select pg_temp.make_user('cc000000-0000-4000-8000-000000000004', 'pia.community@example.com', null);
select pg_temp.make_user('cc000000-0000-4000-8000-000000000005', 'mara.community@example.com', 'maracom');
select pg_temp.make_user('cc000000-0000-4000-8000-000000000006', 'rui.community@example.com', 'ruicom');

insert into public.user_roles (user_id, role_id) values
  ('cc000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('cc000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000302');
insert into public.account_overrides (user_id, target_id, action, effect, reason) values
  ('cc000000-0000-4000-8000-000000000006', 'comunidade.memes', 'view', 'deny', 'Teste.'),
  ('cc000000-0000-4000-8000-000000000006', 'comunidade.boteco', 'participate', 'deny', 'Teste.');

create temporary table sent (n integer primary key, id uuid) on commit drop;
create temporary table version (n integer primary key, value bigint) on commit drop;

-- The catalogue, the rules and the tabs (readings chosen 2 and 3).

select is(
  (select array_agg(id order by position) from public.access_pages where area_id = 'comunidade'),
  array['comunidade', 'comunidade.apresente-se', 'comunidade.mural', 'comunidade.ideias', 'comunidade.pra-live',
    'comunidade.encontros', 'comunidade.profissionais', 'comunidade.boteco', 'comunidade.memes', 'comunidade.jukebox',
    'comunidade.filmes-e-series', 'comunidade.games', 'comunidade.ti'],
  'each tab has a page of its own, in the tabs'' order'
);
select is(
  (select array_agg(distinct array_to_string(actions, ',')) from public.access_pages where area_id = 'comunidade'),
  array['view,participate,moderate'],
  'every tab page has view, participate and moderate'
);
select is(
  (select array_agg(format('%s %s %s %s', r.action, coalesce(r.min_level_id, '-'), coalesce(r.min_plan_id, '-'),
    coalesce((select string_agg(x.role_id::text, ',') from public.access_rule_roles x where x.target_id = r.target_id and x.action = r.action), '-'))
    order by r.action)
   from public.access_rules r where r.target_id = 'comunidade'),
  array['moderate - - 00000000-0000-4000-8000-000000000302', 'participate novato basic -', 'view novato basic -'],
  'the area opens view and participate to Novato on Básico and moderate to Moderador'
);
select is(
  (select count(*)::integer from public.access_rules where target_id like 'comunidade.%'),
  0,
  'no tab page has a rule of its own, so each follows the area'
);
select is(
  pg_temp.tab_ids('cc000000-0000-4000-8000-000000000002'),
  array['apresente-se', 'mural', 'ideias', 'pra-live', 'encontros', 'profissionais', 'boteco', 'memes', 'jukebox',
    'filmes-e-series', 'games', 'ti'],
  'a Novato sees the twelve tabs, in order'
);
select is(
  (select array_agg(t #>> '{group,id}' order by n)
   from jsonb_array_elements(public.community_list_tabs('cc000000-0000-4000-8000-000000000002') -> 'tabs') with ordinality as x(t, n)),
  array['comunidade-og', 'comunidade-og', 'comunidade-og', 'comunidade-og', 'comunidade-og', 'comunidade-og',
    'boteco', 'boteco', 'boteco', 'boteco', 'boteco', 'ti'],
  'in their three groups'
);
select is(
  public.community_list_tabs('cc000000-0000-4000-8000-000000000002') #> '{tabs,0}',
  '{"id":"apresente-se","name":"Apresente-se","description":"Chegou agora? Conte quem é, de onde fala e o que cultiva.","group":{"id":"comunidade-og","name":"Comunidade OG"},"lastMessage":null,"lastActivityAt":null,"hasNew":false,"pinned":false,"canPost":true}'::jsonb,
  'an empty tab, with the contract''s shape'
);
select is(
  (select array_agg(id || '|' || page_id || '|' || name order by position) from public.community_tabs),
  (select array_agg(id || '|' || 'comunidade.' || id || '|' || name order by position)
   from (select substr(id, 12) as id, name, position from public.access_pages where id like 'comunidade.%') p),
  'each tab is named as its catalogue page'
);
select ok(
  (public.access_decide('cc000000-0000-4000-8000-000000000005', 'comunidade.boteco', 'moderate') ->> 'allowed')::boolean
    and not (public.access_decide('cc000000-0000-4000-8000-000000000002', 'comunidade.boteco', 'moderate') ->> 'allowed')::boolean,
  'Moderador moderates, a Novato does not'
);
select ok(
  not ('memes' = any (pg_temp.tab_ids('cc000000-0000-4000-8000-000000000006'))),
  'a tab without view is left out of the list'
);
select throws_ok(
  $$ select public.community_get_tab('cc000000-0000-4000-8000-000000000006', 'memes') $$,
  'OGA02', null, 'and answers not found, like an unknown tab'
);
select throws_ok(
  $$ select public.community_get_tab('cc000000-0000-4000-8000-000000000002', 'nada') $$,
  'OGA02', null, 'an unknown tab is not found'
);
select is(
  (public.community_get_tab('cc000000-0000-4000-8000-000000000006', 'boteco') ->> 'canPost')::boolean,
  false,
  'canPost follows participate'
);

-- Posting (readings chosen 1 and 8).

select throws_ok(
  $$ select public.community_send_message('cc000000-0000-4000-8000-000000000004', 'boteco', 'Oi', null) $$,
  'OGD01', null, 'an account without a nickname cannot post'
);
select throws_ok(
  $$ select public.community_send_message('cc000000-0000-4000-8000-000000000006', 'boteco', 'Oi', null) $$,
  'OGA01', null, 'nor an account without participate'
);
select throws_ok(
  $$ select public.community_send_message('cc000000-0000-4000-8000-000000000006', 'memes', 'Oi', null) $$,
  'OGA02', null, 'and a hidden tab is not found'
);
select throws_ok(
  $$ select public.community_send_message('cc000000-0000-4000-8000-000000000002', 'boteco', '', null) $$,
  'OGD03', null, 'a message without an image needs a text'
);

insert into sent
select 1, (public.community_send_message('cc000000-0000-4000-8000-000000000002', 'boteco', 'Bom dia, boteco!', null) ->> 'id')::uuid;

select is(
  (select m - 'id' - 'createdAt' from pg_temp.feed('cc000000-0000-4000-8000-000000000002', 'boteco') m),
  '{"author":{"nickname":"ninacom"},"text":"Bom dia, boteco!","image":null,"editedAt":null,"removed":false,"canEdit":true,"canDelete":true,"canReport":false,"canRemove":false}'::jsonb,
  'the author reads their message with the contract''s shape'
);
select is(
  (select m - 'id' - 'createdAt' - 'author' - 'text' - 'image' - 'editedAt' - 'removed' from pg_temp.feed('cc000000-0000-4000-8000-000000000003', 'boteco') m),
  '{"canEdit":false,"canDelete":false,"canReport":true,"canRemove":false}'::jsonb,
  'another member may report it'
);
select is(
  (select m - 'id' - 'createdAt' - 'author' - 'text' - 'image' - 'editedAt' - 'removed' from pg_temp.feed('cc000000-0000-4000-8000-000000000005', 'boteco') m),
  '{"canEdit":false,"canDelete":false,"canReport":true,"canRemove":true}'::jsonb,
  'Moderador may remove it'
);
select is(
  (select m -> 'canReport' from pg_temp.feed('cc000000-0000-4000-8000-000000000006', 'boteco') m),
  'false'::jsonb,
  'a member without participate may not report'
);
select is(
  public.community_get_tab('cc000000-0000-4000-8000-000000000003', 'boteco') - 'description' - 'group',
  jsonb_build_object(
    'id', 'boteco',
    'name', 'Boteco',
    'lastMessage', jsonb_build_object(
      'author', jsonb_build_object('nickname', 'ninacom'),
      'text', 'Bom dia, boteco!',
      'hasImage', false,
      'removed', false,
      'createdAt', public.access_instant((select created_at from public.community_messages where id = (select id from sent where n = 1)))
    ),
    'lastActivityAt', public.access_instant((select created_at from public.community_messages where id = (select id from sent where n = 1))),
    'hasNew', true,
    'pinned', false,
    'canPost', true
  ),
  'another reader sees the newest message, the activity and something new'
);
select is(
  (public.community_get_tab('cc000000-0000-4000-8000-000000000002', 'boteco') ->> 'hasNew')::boolean,
  false,
  'one''s own message is nothing new'
);
select is(public.community_mark_read('cc000000-0000-4000-8000-000000000003', 'boteco'), 1, 'a reader marks the tab read');
select is(
  (public.community_get_tab('cc000000-0000-4000-8000-000000000003', 'boteco') ->> 'hasNew')::boolean,
  false,
  'and has nothing new after'
);
update public.community_reads set read_at = now() - interval '8 days' where user_id = 'cc000000-0000-4000-8000-000000000003';
update public.community_messages set created_at = now() - interval '9 days' where id = (select id from sent where n = 1);
select is(
  (public.community_get_tab('cc000000-0000-4000-8000-000000000002', 'boteco') ->> 'hasNew')::boolean
    or (public.community_get_tab('cc000000-0000-4000-8000-000000000005', 'boteco') ->> 'hasNew')::boolean,
  false,
  'a message older than 7 days is nothing new to one who never read the tab'
);
update public.community_messages set created_at = date_trunc('milliseconds', now()) where id = (select id from sent where n = 1);

-- Editing.

select throws_ok(
  format($$ select public.community_edit_message('cc000000-0000-4000-8000-000000000003', 'boteco', %L, 'Meu.') $$, (select id from sent where n = 1)),
  'OGA01', null, 'only the author edits a message'
);
select throws_ok(
  format($$ select public.community_edit_message('cc000000-0000-4000-8000-000000000002', 'mural', %L, 'Meu.') $$, (select id from sent where n = 1)),
  'OGA02', null, 'a message of another tab is not found'
);
select throws_ok(
  format($$ select public.community_edit_message('cc000000-0000-4000-8000-000000000002', 'boteco', %L, '') $$, (select id from sent where n = 1)),
  'OGD03', null, 'an edit cannot empty a message with no image'
);
select is(
  (select (m ->> 'text') || ' ' || ((m ->> 'editedAt') is not null)::text
   from (select public.community_edit_message('cc000000-0000-4000-8000-000000000002', 'boteco', (select id from sent where n = 1), 'Bom dia, boteco! Café passado.') as m) e),
  'Bom dia, boteco! Café passado. true',
  'the author edits the text, which gains editedAt'
);
insert into public.account_overrides (user_id, target_id, action, effect, reason)
values ('cc000000-0000-4000-8000-000000000002', 'comunidade.boteco', 'participate', 'deny', 'Pausa.');
select throws_ok(
  format($$ select public.community_edit_message('cc000000-0000-4000-8000-000000000002', 'boteco', %L, 'Outra.') $$, (select id from sent where n = 1)),
  'OGA01', null, 'an author who lost participate no longer edits'
);
select is(
  (select m -> 'canEdit' from pg_temp.feed('cc000000-0000-4000-8000-000000000002', 'boteco') m),
  'false'::jsonb,
  'and reads canEdit false'
);
delete from public.account_overrides where user_id = 'cc000000-0000-4000-8000-000000000002';

-- Pins (reading 5).

select is(
  (public.community_set_pin('cc000000-0000-4000-8000-000000000002', 'boteco', true) ->> 'pinned')::boolean,
  true,
  'a reader pins a tab'
);
select is(
  (public.community_set_pin('cc000000-0000-4000-8000-000000000002', 'mural', false) ->> 'pinned')::boolean,
  false,
  'unpinning a tab not pinned changes nothing'
);
select public.community_set_pin('cc000000-0000-4000-8000-000000000002', 'jukebox', true);
select is(
  (select array_agg(t ->> 'id' order by n)
   from jsonb_array_elements(public.community_get_pinned('cc000000-0000-4000-8000-000000000002') -> 'tabs') with ordinality as x(t, n)),
  array['jukebox', 'boteco'],
  'the pinned tabs, the most recently pinned first'
);
insert into public.feed_pins (user_id, kind, target_id)
select 'cc000000-0000-4000-8000-000000000002', 'discussion', gen_random_uuid()::text from generate_series(1, 8);
select throws_ok(
  $$ select public.community_set_pin('cc000000-0000-4000-8000-000000000002', 'games', true) $$,
  'OGQ03', null, 'an eleventh pinned feed of any kind is refused'
);
select is(
  (select count(*)::integer from public.feed_pins where user_id = 'cc000000-0000-4000-8000-000000000002'),
  10,
  'with nothing changed'
);
select is(
  (public.community_set_pin('cc000000-0000-4000-8000-000000000002', 'boteco', true) ->> 'pinned')::boolean,
  true,
  'pinning a tab already pinned is no eleventh'
);
insert into public.account_overrides (user_id, target_id, action, effect, reason)
values ('cc000000-0000-4000-8000-000000000002', 'comunidade.jukebox', 'view', 'deny', 'Pausa.');
select is(
  (select array_agg(t ->> 'id') from jsonb_array_elements(public.community_get_pinned('cc000000-0000-4000-8000-000000000002') -> 'tabs') t),
  array['boteco'],
  'a pinned tab the reader may no longer view is left out'
);
select throws_ok(
  $$ select public.community_set_pin('cc000000-0000-4000-8000-000000000002', 'boteco', null) $$,
  'OGA06', null, 'a pin needs a value'
);

-- Reports (reading 7).

select throws_ok(
  format($$ select public.community_report_message('cc000000-0000-4000-8000-000000000002', 'boteco', %L) $$, (select id from sent where n = 1)),
  'OGA01', null, 'an author cannot report their own message'
);
select throws_ok(
  format($$ select public.community_report_message('cc000000-0000-4000-8000-000000000006', 'boteco', %L) $$, (select id from sent where n = 1)),
  'OGA01', null, 'nor a member without participate'
);
select is(public.community_report_message('cc000000-0000-4000-8000-000000000003', 'boteco', (select id from sent where n = 1)), 1, 'a member reports it');
select is(public.community_report_message('cc000000-0000-4000-8000-000000000003', 'boteco', (select id from sent where n = 1)), 1, 'a repeat succeeds');
select is(
  (select count(*)::integer from public.community_reports where message_id = (select id from sent where n = 1)),
  1,
  'and changes nothing'
);

-- The moderation's removal (reading 6).

insert into version select 1, coalesce(max(version), 0) from public.community_feed_heads where tab_id = 'boteco';

select throws_ok(
  format($$ select public.community_remove_message('cc000000-0000-4000-8000-000000000003', 'boteco', %L, 'Não.') $$, (select id from sent where n = 1)),
  'OGA01', null, 'only a holder of moderate removes'
);
select throws_ok(
  format($$ select public.community_remove_message('cc000000-0000-4000-8000-000000000005', 'boteco', %L, '') $$, (select id from sent where n = 1)),
  'OGA06', null, 'a removal needs a reason'
);
select is(
  public.community_remove_message('cc000000-0000-4000-8000-000000000005', 'boteco', (select id from sent where n = 1), 'Fora das regras.'),
  1,
  'Moderador removes the message'
);
select is(
  (select m - 'id' - 'createdAt' - 'editedAt' from pg_temp.feed('cc000000-0000-4000-8000-000000000003', 'boteco') m),
  '{"author":{"nickname":"ninacom"},"text":null,"image":null,"removed":true,"canEdit":false,"canDelete":false,"canReport":false,"canRemove":false}'::jsonb,
  'the removed message stays, with no text and no flag'
);
select is(
  (select (removed_by::text, removal_reason, body)::text from public.community_messages where id = (select id from sent where n = 1)),
  '(cc000000-0000-4000-8000-000000000005,"Fora das regras.","Bom dia, boteco! Café passado.")',
  'og-lab-be keeps who removed it and why, and its text'
);
select is(
  (select (z.action, z.reports, z.actor_id)::text
   from public.community_reports r join public.community_report_resolutions z on z.id = r.resolution_id
   where r.message_id = (select id from sent where n = 1)),
  '(message-removed,1,cc000000-0000-4000-8000-000000000005)',
  'the removal closes its open reports'
);
select is(
  (select details from public.access_audit_log where action = 'community_message_removed' and actor_id = 'cc000000-0000-4000-8000-000000000005'),
  jsonb_build_object('tabId', 'boteco', 'messageId', (select id from sent where n = 1), 'reason', 'Fora das regras.'),
  'and writes an audit row'
);
select is(
  (public.community_get_tab('cc000000-0000-4000-8000-000000000003', 'boteco') -> 'lastMessage') - 'createdAt',
  '{"author":{"nickname":"ninacom"},"text":null,"hasImage":false,"removed":true}'::jsonb,
  'the tab''s newest message reads removed'
);
select is(
  public.community_get_tab('cc000000-0000-4000-8000-000000000003', 'boteco') -> 'lastActivityAt',
  'null'::jsonb,
  'and a tab with only removed messages has no activity'
);
select throws_ok(
  format($$ select public.community_edit_message('cc000000-0000-4000-8000-000000000002', 'boteco', %L, 'De novo.') $$, (select id from sent where n = 1)),
  'OGA01', null, 'a removed message cannot be edited'
);
select throws_ok(
  format($$ select public.community_delete_message('cc000000-0000-4000-8000-000000000002', 'boteco', %L) $$, (select id from sent where n = 1)),
  'OGA01', null, 'nor deleted'
);
select throws_ok(
  format($$ select public.community_remove_message('cc000000-0000-4000-8000-000000000005', 'boteco', %L, 'De novo.') $$, (select id from sent where n = 1)),
  'OGA01', null, 'nor removed again'
);
select throws_ok(
  format($$ select public.community_report_message('cc000000-0000-4000-8000-000000000003', 'boteco', %L) $$, (select id from sent where n = 1)),
  'OGA01', null, 'nor reported'
);
select throws_ok(
  format($$ select public.community_report_message('cc000000-0000-4000-8000-000000000006', 'mural', %L) $$, (select id from sent where n = 1)),
  'OGA02', null, 'nor reached through another tab'
);

-- Deleting, and the feed changes.

insert into sent
select 2, (public.community_send_message('cc000000-0000-4000-8000-000000000002', 'boteco', 'Apago já.', null) ->> 'id')::uuid;
select throws_ok(
  format($$ select public.community_delete_message('cc000000-0000-4000-8000-000000000003', 'boteco', %L) $$, (select id from sent where n = 2)),
  'OGA01', null, 'only the author deletes a message'
);
select is(public.community_delete_message('cc000000-0000-4000-8000-000000000002', 'boteco', (select id from sent where n = 2)), 1, 'the author deletes it');
select is(
  (select count(*)::integer from public.community_messages where id = (select id from sent where n = 2)),
  0,
  'for good'
);
select is(
  public.community_feed_changes('cc000000-0000-4000-8000-000000000003', 'boteco', null, 100) - 'feedVersion',
  '{"reset":false,"messages":[],"deletedIds":[]}'::jsonb,
  'without since, the changes name the current version alone'
);
select is(
  (select (c -> 'messages' -> 0 ->> 'removed') || ' ' || jsonb_array_length(c -> 'messages')::text || ' ' || (c -> 'deletedIds' ->> 0)
   from (select public.community_feed_changes('cc000000-0000-4000-8000-000000000003', 'boteco', (select value from version where n = 1), 100) as c) x),
  'true 1 ' || (select id from sent where n = 2)::text,
  'since a version, the removed message and the deleted id'
);
select is(
  (public.community_feed_changes('cc000000-0000-4000-8000-000000000003', 'boteco', (select value from version where n = 1) + 100, 100) ->> 'reset')::boolean,
  true,
  'a version newer than the feed resets'
);
select is(
  jsonb_array_length(public.community_list_messages('cc000000-0000-4000-8000-000000000003', 'boteco', now() - interval '1 year', 'cc000000-0000-4000-8000-000000000001', 51) -> 'messages'),
  0,
  'a page before a cursor older than every message is empty'
);
select throws_ok(
  $$ select public.community_list_messages('cc000000-0000-4000-8000-000000000003', 'boteco', null, null, 0) $$,
  'OGA06', null, 'a page size out of range is refused'
);

-- A page rule closes one tab alone (reading 3).

select public.admin_set_access_rule(
  'cc000000-0000-4000-8000-000000000001', 'comunidade.ti', 'view',
  '{"levelAndPlan": null, "roleIds": ["00000000-0000-4000-8000-000000000301"]}', null
);
select is(
  pg_temp.tab_ids('cc000000-0000-4000-8000-000000000002'),
  array['apresente-se', 'mural', 'ideias', 'pra-live', 'encontros', 'profissionais', 'boteco', 'memes',
    'filmes-e-series', 'games'],
  'a page rule closes one tab alone (and the exception on «Jukebox» still hides it)'
);

select * from finish();

rollback;
