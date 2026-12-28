-- Creating and deleting «Canais»' channels (og-lab-fe contracts/voice/v1,
-- readings chosen 10, approved by the owner on 2026-12-28 with the canvas
-- section «Moderadores: criar e excluir canais»). Until now the groups and
-- channels were written only by migrations (20261228130000); from here
-- whoever holds moderate on the page canais (the function Moderador as
-- seeded, and admins) also writes them, through the functions below, under
-- the service role, each deciding that access again.
--
-- - Creating: a channel, last in an existing group or in a new group that
--   comes last, with its catalogue page canais.<id> (view, participate,
--   moderate) and no rule of its own, so it follows the area canais. The
--   backend makes the ids from the names; OGA07 when a channel or a page
--   already has the id, OGC01 when a group already has it.
-- - Deleting: the channel, its page with its rules, their roles and the
--   exceptions on it, and its group once empty. The room itself lives only in
--   its Durable Object, which the backend closes after this function; nothing
--   else about a room was ever stored (reading 7). The audit rows that name
--   the page, written by «Acesso», are kept: they record admins' actions.
--
-- Additive (expand): new functions and comments only. The Worker before this
-- one keeps listing whatever channels exist, so it meets a new or a deleted
-- channel as it would a change of access.

comment on table public.voice_groups is
  'The groups of the voice channels, in order. Written by migrations and by voice_manage_create_channel and voice_manage_delete_channel.';

comment on table public.voice_channels is
  'The voice channels, each on its catalogue page canais.<id>. Written by migrations and by the voice_manage_* functions.';

-- OGA01 unless p_actor holds moderate on the page canais (reading 10).
create function public.voice_require_manager(p_actor uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not coalesce((public.access_decide(p_actor, 'canais', 'moderate') ->> 'allowed')::boolean, false) then
    raise exception 'the account cannot manage voice channels'
      using errcode = 'OGA01';
  end if;
end;
$$;

-- GET /voice/manage: the groups, in order, for a manager.
create function public.voice_manage_groups(p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.voice_require_manager(p_actor);

  return jsonb_build_object(
    'groups',
    coalesce(
      (select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) order by g.position) from public.voice_groups g),
      '[]'::jsonb
    )
  );
end;
$$;

-- POST /voice/channels: p_group names an existing group, or, when it is
-- null, p_new_group and p_group_name a new one. The ids come from the
-- backend; OGA06 when an input is off-form, OGA02 when p_group names none,
-- OGA07 when the channel's id is taken, OGC01 when the new group's id is.
create function public.voice_manage_create_channel(
  p_actor uuid,
  p_id text,
  p_name text,
  p_description text,
  p_capacity integer,
  p_group text,
  p_new_group text,
  p_group_name text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_slug constant text := '^[a-z]+(-[a-z]+)*$';
  v_group text := p_group;
  v_after smallint;
  v_page_position smallint;
begin
  perform public.voice_require_manager(p_actor);

  if p_id is null or p_id !~ v_slug or char_length(p_id) > 40
    or not public.community_name_valid(p_name, 1, 40)
    or p_description is null or (p_description <> '' and not public.community_name_valid(p_description, 1, 300))
    or p_capacity is null or p_capacity not between 2 and 50
    or (p_group is null) = (p_new_group is null)
    or (p_new_group is not null and (
      p_new_group !~ v_slug or char_length(p_new_group) > 40 or not public.community_name_valid(p_group_name, 1, 60)
    )) then
    raise exception 'invalid channel'
      using errcode = 'OGA06';
  end if;

  -- One change at a time, so the positions stay whole.
  perform pg_advisory_xact_lock(hashtextextended('voice_channels:layout', 0));

  if exists (select 1 from public.voice_channels where id = p_id)
    or exists (select 1 from public.access_pages where id = 'canais.' || p_id) then
    raise exception 'a channel already has this id'
      using errcode = 'OGA07';
  end if;

  if p_group is not null then
    if not exists (select 1 from public.voice_groups where id = p_group) then
      raise exception 'no such group'
        using errcode = 'OGA02';
    end if;

    select max(position) into v_after from public.voice_channels where group_id = p_group;
  else
    if exists (select 1 from public.voice_groups where id = p_new_group) then
      raise exception 'a group already has this id'
        using errcode = 'OGC01';
    end if;

    insert into public.voice_groups (id, name, position)
    select p_new_group, p_group_name, coalesce(max(position), 0) + 1 from public.voice_groups;

    v_group := p_new_group;
  end if;

  v_after := coalesce(v_after, (select max(position) from public.voice_channels), 0);

  -- The channels after the new one move down by one, through negative
  -- positions so the unique position never collides midway.
  update public.voice_channels set position = -position - 1 where position > v_after;
  update public.voice_channels set position = -position where position < 0;

  select coalesce(max(position), 0) + 1 into v_page_position from public.access_pages;

  insert into public.access_pages (id, area_id, name, gate, position, actions)
  values ('canais.' || p_id, 'canais', p_name, 'rules', v_page_position, array['view', 'participate', 'moderate']);

  insert into public.voice_channels (id, page_id, group_id, name, description, capacity, position)
  values (p_id, 'canais.' || p_id, v_group, p_name, p_description, p_capacity, v_after + 1);

  return jsonb_build_object('channel', jsonb_build_object('id', p_id, 'name', p_name));
end;
$$;

-- DELETE /voice/channels/{channelId}: the channel, its page and rules, and
-- its group once empty (reading 10); OGA02 when it does not exist.
create function public.voice_manage_delete_channel(p_actor uuid, p_channel text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_channel public.voice_channels;
begin
  perform public.voice_require_manager(p_actor);
  perform pg_advisory_xact_lock(hashtextextended('voice_channels:layout', 0));

  select * into v_channel from public.voice_channels where id = p_channel for update;

  if not found then
    raise exception 'no such channel'
      using errcode = 'OGA02';
  end if;

  delete from public.access_rule_roles where target_id = v_channel.page_id;
  delete from public.access_rules where target_id = v_channel.page_id;
  delete from public.account_overrides where target_id = v_channel.page_id;
  delete from public.voice_channels where id = p_channel;
  delete from public.access_pages where id = v_channel.page_id;
  delete from public.voice_groups g
  where g.id = v_channel.group_id and not exists (select 1 from public.voice_channels c where c.group_id = g.id);

  return 1;
end;
$$;

-- GET /voice/channels/{channelId}/people: OGA02 unless the reader may view
-- the channel (reading 11); the people themselves come from the room.
create function public.voice_require_view(p_user uuid, p_channel text)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.voice_allows(p_user, p_channel, 'view') then
    raise exception 'no such channel'
      using errcode = 'OGA02';
  end if;

  return 1;
end;
$$;

revoke all on function public.voice_require_manager(uuid) from public, anon, authenticated, service_role;
revoke all on function public.voice_manage_groups(uuid) from public, anon, authenticated, service_role;
revoke all on function public.voice_manage_create_channel(uuid, text, text, text, integer, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.voice_manage_delete_channel(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.voice_require_view(uuid, text) from public, anon, authenticated, service_role;

grant execute on function public.voice_manage_groups(uuid) to service_role;
grant execute on function public.voice_manage_create_channel(uuid, text, text, text, integer, text, text, text) to service_role;
grant execute on function public.voice_manage_delete_channel(uuid, text) to service_role;
grant execute on function public.voice_require_view(uuid, text) to service_role;

notify pgrst, 'reload schema';
