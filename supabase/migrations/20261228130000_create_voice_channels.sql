-- «Canais», the voice rooms (og-lab-fe docs/specs/voice.md and
-- contracts/voice/v1, readings chosen 1 to 3 and 7). The catalogue gets the
-- area canais (view, participate, moderate), its page and one page per
-- channel, canais.<channel>, after the existing pages and in the channels'
-- order, so a page rule can close or open one channel alone. The area's rules
-- open view and participate to every account from Novato on Básico and
-- moderate to the Moderador function; a rule an admin already set on one of
-- these actions in «Acesso» is kept as it is, its roles included.
--
-- The channels are fixed in v1, written only by migrations: three groups and
-- five channels of 50 people each. Nothing about a room (who is in it, who
-- speaks, a moderator's mute or removal) is ever written to the database:
-- the room lives in a Durable Object of og-lab-be while someone is in it
-- (reading 7). The two functions below only list the channels a reader may
-- see and admit a reader to one, deciding the access on the channel's page.

insert into public.access_areas (id, name, position, actions) values
  ('canais', 'Canais', 8, array['view', 'participate', 'moderate']);

-- The pages go after the catalogue's last page, whatever it is: an admin may
-- have added Comunidade's tabs, and their pages, since 20261227120000.
insert into public.access_pages (id, area_id, name, gate, position, actions)
select page.id, 'canais', page.name, 'rules', base.top + page.n, array['view', 'participate', 'moderate']
from (select coalesce(max(position), 0) as top from public.access_pages) as base
cross join (
  values
    (1, 'canais', 'Canais'),
    (2, 'canais.papo-de-cultivo', 'Papo de cultivo'),
    (3, 'canais.pra-live', 'Pra live'),
    (4, 'canais.boteco', 'Boteco'),
    (5, 'canais.games', 'Games'),
    (6, 'canais.ti', 'Grupo da T.I.')
) as page (n, id, name);

-- Moderador, seeded with this fixed id by 20261208140000, joins the moderate
-- rule only when this migration writes that rule, so a moderate rule an admin
-- already set keeps its own roles.
with seeded as (
  insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values
    ('canais', 'view', 'novato', 'basic'),
    ('canais', 'participate', 'novato', 'basic'),
    ('canais', 'moderate', null, null)
  on conflict (target_id, action) do nothing
  returning target_id, action
)
insert into public.access_rule_roles (target_id, action, role_id)
select seeded.target_id, seeded.action, '00000000-0000-4000-8000-000000000302'::uuid
from seeded
where seeded.action = 'moderate';

create table public.voice_groups (
  id text primary key
    constraint voice_groups_id_slug check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 40),
  name text not null
    constraint voice_groups_name_length check (char_length(name) between 1 and 60),
  position smallint not null unique
);

comment on table public.voice_groups is
  'The fixed groups of the voice channels, in order. Written only by migrations.';

create table public.voice_channels (
  id text primary key
    constraint voice_channels_id_slug check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 40),
  page_id text not null unique
    references public.access_pages (id),
  group_id text not null
    references public.voice_groups (id),
  name text not null
    constraint voice_channels_name_length check (char_length(name) between 1 and 60),
  description text not null
    constraint voice_channels_description_length check (char_length(description) <= 300),
  capacity smallint not null
    constraint voice_channels_capacity_range check (capacity between 2 and 50),
  position smallint not null unique,
  constraint voice_channels_page_named check (page_id = 'canais.' || id)
);

comment on table public.voice_channels is
  'The fixed voice channels, each on its catalogue page canais.<id>. Written only by migrations.';

insert into public.voice_groups (id, name, position) values
  ('comunidade-og', 'Comunidade OG', 1),
  ('boteco', 'Boteco do OG', 2),
  ('ti', 'Grupo da T.I.', 3);

insert into public.voice_channels (id, page_id, group_id, name, description, capacity, position) values
  ('papo-de-cultivo', 'canais.papo-de-cultivo', 'comunidade-og', 'Papo de cultivo', 'Dúvidas e conversa sobre o cultivo do dia a dia.', 50, 1),
  ('pra-live', 'canais.pra-live', 'comunidade-og', 'Pra live', 'Para conversar antes, durante e depois das lives.', 50, 2),
  ('boteco', 'canais.boteco', 'boteco', 'Boteco', 'Papo do dia a dia, sem assunto fixo.', 50, 3),
  ('games', 'canais.games', 'boteco', 'Games', 'Para combinar partida e jogar conversando.', 50, 4),
  ('ti', 'canais.ti', 'ti', 'Grupo da T.I.', 'Projetos, código e eletrônica do cultivo.', 50, 5);

alter table public.voice_groups enable row level security;
alter table public.voice_channels enable row level security;
revoke all on table public.voice_groups from public, anon, authenticated, service_role;
grant select on table public.voice_groups to service_role;
revoke all on table public.voice_channels from public, anon, authenticated, service_role;
grant select on table public.voice_channels to service_role;

-- Whether p_user holds p_action on the channel's page; false for a channel
-- that does not exist.
create function public.voice_allows(p_user uuid, p_channel text, p_action text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select (public.access_decide(p_user, c.page_id, p_action) ->> 'allowed')::boolean
      from public.voice_channels c
      where c.id = p_channel
    ),
    false
  );
$$;

-- A channel as p_reader reads it (the contract's channel without people and
-- micsOn, which only the room knows).
create function public.voice_channel_json(p_channel public.voice_channels, p_reader uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_channel.id,
    'name', p_channel.name,
    'description', p_channel.description,
    'group', (select jsonb_build_object('id', g.id, 'name', g.name) from public.voice_groups g where g.id = p_channel.group_id),
    'capacity', p_channel.capacity,
    'canJoin', public.voice_allows(p_reader, p_channel.id, 'participate'),
    'canModerate', public.voice_allows(p_reader, p_channel.id, 'moderate')
  );
$$;

-- GET /voice/channels: the channels whose page allows the reader view, in
-- their order (reading 2).
create function public.voice_list_channels(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'channels',
    coalesce(
      (
        select jsonb_agg(public.voice_channel_json(c, p_user) order by c.position)
        from public.voice_channels c
        where public.voice_allows(p_user, c.id, 'view')
      ),
      '[]'::jsonb
    )
  );
$$;

-- POST /voice/channels/{channelId}/ticket: what the room needs to seat the
-- reader. OGA02 for a channel the reader may not view (or none), OGA01
-- without participate, OGD01 without a nickname (reading 1).
create function public.voice_admit(p_user uuid, p_channel text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_channel public.voice_channels;
  v_nickname text;
begin
  select * into v_channel from public.voice_channels where id = p_channel;

  if not found or not public.voice_allows(p_user, p_channel, 'view') then
    raise exception 'no such channel'
      using errcode = 'OGA02';
  end if;

  if not public.voice_allows(p_user, p_channel, 'participate') then
    raise exception 'the account cannot join this channel'
      using errcode = 'OGA01';
  end if;

  select p.nickname into v_nickname from public.profiles p where p.user_id = p_user;

  if v_nickname is null then
    raise exception 'a nickname is required'
      using errcode = 'OGD01';
  end if;

  return jsonb_build_object(
    'channelId', v_channel.id,
    'capacity', v_channel.capacity,
    'nickname', v_nickname,
    'moderator', public.voice_allows(p_user, p_channel, 'moderate')
  );
end;
$$;

revoke all on function public.voice_allows(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.voice_channel_json(public.voice_channels, uuid) from public, anon, authenticated, service_role;
revoke all on function public.voice_list_channels(uuid) from public, anon, authenticated, service_role;
revoke all on function public.voice_admit(uuid, text) from public, anon, authenticated, service_role;

grant execute on function public.voice_list_channels(uuid) to service_role;
grant execute on function public.voice_admit(uuid, text) to service_role;

notify pgrst, 'reload schema';
