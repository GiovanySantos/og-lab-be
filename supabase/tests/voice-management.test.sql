-- Managing «Canais»' channels (20261228140000, contracts/voice/v1, readings
-- chosen 10 and 11): who may manage, the groups, creating a channel in a
-- group or a new one with its page and positions, its refusals, deleting a
-- channel with its page, rules and exceptions and its empty group, and the
-- view check for who is in a room.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(24);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

-- The channels, group by group, in order.
create function pg_temp.layout()
returns text[]
language sql
as $$
  select array_agg(c.group_id || '/' || c.id order by c.position) from public.voice_channels c;
$$;

-- Alice: admin. Nina: Novato member. Mara: Moderador. Rui: denied view on «Games».
select pg_temp.make_user('de000000-0000-4000-8000-000000000001', 'alice.voicem@example.com', 'alicevm');
select pg_temp.make_user('de000000-0000-4000-8000-000000000002', 'nina.voicem@example.com', 'ninavm');
select pg_temp.make_user('de000000-0000-4000-8000-000000000005', 'mara.voicem@example.com', 'maravm');
select pg_temp.make_user('de000000-0000-4000-8000-000000000006', 'rui.voicem@example.com', 'ruivm');

insert into public.user_roles (user_id, role_id) values
  ('de000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('de000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000302');
insert into public.account_overrides (user_id, target_id, action, effect, reason) values
  ('de000000-0000-4000-8000-000000000006', 'canais.games', 'view', 'deny', 'Teste.');

-- Who may manage, and the groups.

select is(
  public.voice_manage_groups('de000000-0000-4000-8000-000000000005'),
  jsonb_build_object('groups', jsonb_build_array(
    jsonb_build_object('id', 'comunidade-og', 'name', 'Comunidade OG'),
    jsonb_build_object('id', 'boteco', 'name', 'Boteco do OG'),
    jsonb_build_object('id', 'ti', 'name', 'Grupo da T.I.')
  )),
  'a Moderador reads the groups, in order'
);
select lives_ok(
  $$select public.voice_manage_groups('de000000-0000-4000-8000-000000000001')$$,
  'an admin reads them too'
);
select throws_ok(
  $$select public.voice_manage_groups('de000000-0000-4000-8000-000000000002')$$,
  'OGA01', 'the account cannot manage voice channels',
  'a member does not'
);
select throws_ok(
  $$select public.voice_manage_create_channel('de000000-0000-4000-8000-000000000002', 'nova', 'Nova', '', 10, 'ti', null, null)$$,
  'OGA01', 'the account cannot manage voice channels',
  'nor creates a channel'
);
select throws_ok(
  $$select public.voice_manage_delete_channel('de000000-0000-4000-8000-000000000002', 'ti')$$,
  'OGA01', 'the account cannot manage voice channels',
  'nor deletes one'
);

-- Creating.

select is(
  public.voice_manage_create_channel('de000000-0000-4000-8000-000000000005', 'cultivo-indoor', 'Cultivo indoor', 'Estufa e luz.', 20, 'comunidade-og', null, null),
  jsonb_build_object('channel', jsonb_build_object('id', 'cultivo-indoor', 'name', 'Cultivo indoor')),
  'a Moderador creates a channel'
);
select is(
  pg_temp.layout(),
  array['comunidade-og/papo-de-cultivo', 'comunidade-og/pra-live', 'comunidade-og/cultivo-indoor', 'boteco/boteco', 'boteco/games', 'ti/ti'],
  'the channel goes last in its group, the ones after it moving down'
);
select is(
  (select format('%s/%s/%s/%s', c.page_id, c.capacity, c.description, p.area_id) from public.voice_channels c join public.access_pages p on p.id = c.page_id where c.id = 'cultivo-indoor'),
  'canais.cultivo-indoor/20/Estufa e luz./canais',
  'with its capacity, description and catalogue page'
);
select is(
  (select position from public.access_pages where id = 'canais.cultivo-indoor'),
  (select max(position) from public.access_pages),
  'its page comes after every other'
);
select is(
  (select count(*)::integer from public.access_rules where target_id = 'canais.cultivo-indoor'),
  0,
  'it has no rule of its own, so it follows the area'
);
select is(
  public.voice_admit('de000000-0000-4000-8000-000000000002', 'cultivo-indoor') ->> 'capacity',
  '20',
  'a member may join it at once'
);
select is(
  public.voice_manage_create_channel('de000000-0000-4000-8000-000000000001', 'radio', 'Rádio', '', 2, null, 'radio-og', 'Rádio OG')
    -> 'channel' ->> 'id',
  'radio',
  'an admin creates a channel in a new group'
);
select is(
  (select array_agg(id order by position) from public.voice_groups),
  array['comunidade-og', 'boteco', 'ti', 'radio-og'],
  'the new group comes last'
);
select throws_ok(
  $$select public.voice_manage_create_channel('de000000-0000-4000-8000-000000000005', 'boteco', 'Boteco', '', 10, 'ti', null, null)$$,
  'OGA07', 'a channel already has this id',
  'a channel''s id cannot be taken twice'
);
select throws_ok(
  $$select public.voice_manage_create_channel('de000000-0000-4000-8000-000000000005', 'nova', 'Nova', '', 10, null, 'ti', 'Grupo da T.I.')$$,
  'OGC01', 'a group already has this id',
  'nor a group''s'
);
select throws_ok(
  $$select public.voice_manage_create_channel('de000000-0000-4000-8000-000000000005', 'nova', 'Nova', '', 10, 'nenhum', null, null)$$,
  'OGA02', 'no such group',
  'an unknown group is not found'
);
select throws_ok(
  $$select public.voice_manage_create_channel('de000000-0000-4000-8000-000000000005', 'nova', 'Nova', '', 51, 'ti', null, null)$$,
  'OGA06', 'invalid channel',
  'a capacity past 50 is refused'
);
select throws_ok(
  $$select public.voice_manage_create_channel('de000000-0000-4000-8000-000000000005', 'nova-1', 'Nova', '', 10, 'ti', 'x', 'X')$$,
  'OGA06', 'invalid channel',
  'an off-form id or both kinds of group are refused'
);

-- Deleting.

insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values ('canais.radio', 'moderate', null, null);
insert into public.access_rule_roles (target_id, action, role_id) values ('canais.radio', 'moderate', '00000000-0000-4000-8000-000000000302');
insert into public.account_overrides (user_id, target_id, action, effect, reason) values
  ('de000000-0000-4000-8000-000000000002', 'canais.radio', 'view', 'deny', 'Teste.');

select is(
  public.voice_manage_delete_channel('de000000-0000-4000-8000-000000000005', 'radio'),
  1,
  'a Moderador deletes a channel'
);
select is(
  array[
    (select count(*)::integer from public.voice_channels where id = 'radio'),
    (select count(*)::integer from public.access_pages where id = 'canais.radio'),
    (select count(*)::integer from public.access_rules where target_id = 'canais.radio'),
    (select count(*)::integer from public.access_rule_roles where target_id = 'canais.radio'),
    (select count(*)::integer from public.account_overrides where target_id = 'canais.radio'),
    (select count(*)::integer from public.voice_groups where id = 'radio-og')
  ],
  array[0, 0, 0, 0, 0, 0],
  'its page, rules, their roles, the exceptions on it and its emptied group go with it'
);
select is(
  public.voice_manage_delete_channel('de000000-0000-4000-8000-000000000005', 'pra-live')
    + (select count(*)::integer from public.voice_groups where id = 'comunidade-og'),
  2,
  'a seeded channel may be deleted, and a group that still has channels stays'
);
select throws_ok(
  $$select public.voice_manage_delete_channel('de000000-0000-4000-8000-000000000005', 'pra-live')$$,
  'OGA02', 'no such channel',
  'a channel already deleted is not found'
);

-- Who is in a room: the view check.

select is(
  public.voice_require_view('de000000-0000-4000-8000-000000000002', 'games'),
  1,
  'a member who may view the channel passes'
);
select throws_ok(
  $$select public.voice_require_view('de000000-0000-4000-8000-000000000006', 'games')$$,
  'OGA02', 'no such channel',
  'a channel denied view reads as one that does not exist'
);

select * from finish();

rollback;
