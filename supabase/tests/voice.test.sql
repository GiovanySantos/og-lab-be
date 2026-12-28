-- «Canais» (20261228120000, contracts/voice/v1): the catalogue area, pages
-- and seeded rules, the fixed channels and their order, a hidden channel,
-- the reader's flags, and the admission with its refusals.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(18);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

-- The ids of the channels p_reader sees, in order.
create function pg_temp.channel_ids(p_reader uuid)
returns text[]
language sql
as $$
  select coalesce(array_agg(c ->> 'id' order by n), array[]::text[])
  from jsonb_array_elements(public.voice_list_channels(p_reader) -> 'channels') with ordinality as x(c, n);
$$;

-- Alice: admin. Nina: Novato member. Pia: no nickname yet. Mara: Moderador.
-- Rui: denied view on «Games» and participate on «Boteco».
select pg_temp.make_user('dd000000-0000-4000-8000-000000000001', 'alice.voice@example.com', 'alicevoz');
select pg_temp.make_user('dd000000-0000-4000-8000-000000000002', 'nina.voice@example.com', 'ninavoz');
select pg_temp.make_user('dd000000-0000-4000-8000-000000000004', 'pia.voice@example.com', null);
select pg_temp.make_user('dd000000-0000-4000-8000-000000000005', 'mara.voice@example.com', 'maravoz');
select pg_temp.make_user('dd000000-0000-4000-8000-000000000006', 'rui.voice@example.com', 'ruivoz');

insert into public.user_roles (user_id, role_id) values
  ('dd000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('dd000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000302');
insert into public.account_overrides (user_id, target_id, action, effect, reason) values
  ('dd000000-0000-4000-8000-000000000006', 'canais.games', 'view', 'deny', 'Teste.'),
  ('dd000000-0000-4000-8000-000000000006', 'canais.boteco', 'participate', 'deny', 'Teste.');

-- The catalogue, the rules and the channels (readings chosen 2 and 3).

select is(
  (select array[name, array_to_string(actions, ',')] from public.access_areas where id = 'canais'),
  array['Canais', 'view,participate,moderate'],
  'the area canais has view, participate and moderate'
);
select is(
  (select position from public.access_areas where id = 'canais'),
  (select max(position) from public.access_areas),
  'the area comes after every other'
);
select is(
  (select array_agg(id order by position) from public.access_pages where area_id = 'canais'),
  array['canais', 'canais.papo-de-cultivo', 'canais.pra-live', 'canais.boteco', 'canais.games', 'canais.ti'],
  'the area and each channel have a page of their own, in the channels'' order'
);
select is(
  (select array_agg(format('%s %s %s %s', r.action, coalesce(r.min_level_id, '-'), coalesce(r.min_plan_id, '-'),
    coalesce((select string_agg(x.role_id::text, ',') from public.access_rule_roles x where x.target_id = r.target_id and x.action = r.action), '-'))
    order by r.action)
   from public.access_rules r where r.target_id = 'canais'),
  array['moderate - - 00000000-0000-4000-8000-000000000302', 'participate novato basic -', 'view novato basic -'],
  'the area opens view and participate to Novato on Básico and moderate to Moderador'
);
select is(
  (select array_agg(format('%s/%s/%s/%s', c.group_id, c.id, c.name, c.capacity) order by c.position) from public.voice_channels c),
  array['comunidade-og/papo-de-cultivo/Papo de cultivo/50', 'comunidade-og/pra-live/Pra live/50', 'boteco/boteco/Boteco/50',
    'boteco/games/Games/50', 'ti/ti/Grupo da T.I./50'],
  'five fixed channels of 50 people, in three groups'
);

-- The list.

select is(
  pg_temp.channel_ids('dd000000-0000-4000-8000-000000000002'),
  array['papo-de-cultivo', 'pra-live', 'boteco', 'games', 'ti'],
  'a member sees every channel, in order'
);
select is(
  pg_temp.channel_ids('dd000000-0000-4000-8000-000000000006'),
  array['papo-de-cultivo', 'pra-live', 'boteco', 'ti'],
  'a channel denied view is not listed'
);
select is(
  public.voice_list_channels('dd000000-0000-4000-8000-000000000002') -> 'channels' -> 0,
  jsonb_build_object(
    'id', 'papo-de-cultivo',
    'name', 'Papo de cultivo',
    'description', 'Dúvidas e conversa sobre o cultivo do dia a dia.',
    'group', jsonb_build_object('id', 'comunidade-og', 'name', 'Comunidade OG'),
    'capacity', 50,
    'canJoin', true,
    'canModerate', false
  ),
  'a channel as a member reads it'
);
select is(
  (select array_agg((c ->> 'canJoin') || '/' || (c ->> 'canModerate') order by n)
   from jsonb_array_elements(public.voice_list_channels('dd000000-0000-4000-8000-000000000006') -> 'channels') with ordinality as x(c, n)),
  array['true/false', 'true/false', 'false/false', 'true/false'],
  'canJoin follows participate, channel by channel'
);
select is(
  (select array_agg(distinct c ->> 'canModerate')
   from jsonb_array_elements(public.voice_list_channels('dd000000-0000-4000-8000-000000000005') -> 'channels') c),
  array['true'],
  'a Moderador may moderate every channel'
);

-- The admission.

select is(
  public.voice_admit('dd000000-0000-4000-8000-000000000002', 'boteco'),
  jsonb_build_object('channelId', 'boteco', 'capacity', 50, 'nickname', 'ninavoz', 'moderator', false),
  'a member is admitted with their nickname'
);
select is(
  public.voice_admit('dd000000-0000-4000-8000-000000000005', 'ti') ->> 'moderator',
  'true',
  'a Moderador is admitted as moderator'
);
select is(
  public.voice_admit('dd000000-0000-4000-8000-000000000001', 'games') ->> 'moderator',
  'true',
  'an admin passes everything'
);
select throws_ok(
  $$select public.voice_admit('dd000000-0000-4000-8000-000000000002', 'nenhum')$$,
  'OGA02', 'no such channel',
  'an unknown channel is not found'
);
select throws_ok(
  $$select public.voice_admit('dd000000-0000-4000-8000-000000000006', 'games')$$,
  'OGA02', 'no such channel',
  'a channel denied view reads as one that does not exist'
);
select throws_ok(
  $$select public.voice_admit('dd000000-0000-4000-8000-000000000006', 'boteco')$$,
  'OGA01', 'the account cannot join this channel',
  'a channel denied participate is forbidden'
);
select throws_ok(
  $$select public.voice_admit('dd000000-0000-4000-8000-000000000004', 'boteco')$$,
  'OGD01', 'a nickname is required',
  'an account without a nickname is refused'
);
select is(
  (select count(*)::integer from public.access_audit_log where actor_id::text like 'dd000000-%'),
  0,
  'nothing about a voice room is written'
);

select * from finish();

rollback;
