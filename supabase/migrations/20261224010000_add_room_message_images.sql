-- Images in the messages of the creators' rooms (og-lab-fe
-- contracts/creator-rooms/v1, readings chosen 9; owner, 2026-12-24), as the
-- discussions' (20261223190417). A message, the creator's or a member's, may
-- carry one media v1 image sent with use=message. The app sends the image
-- first, then posts the message naming it: only the sender's own pending
-- message image, before it expires, can be attached
-- (discussion_attach_image), and it is attached in the same transaction as
-- the insert. Any other id raises OGD02 (image-unusable) and nothing is
-- written; a refusal for any other reason (a closed room, no nickname)
-- attaches nothing either.
--
-- With an image the text may be empty; without one it stays 1 to 4000
-- characters (OGD03, invalid-input). The image never changes: an edit takes
-- the text alone and may leave it empty only on a message that has an image.
--
-- Who reads the image is decided again on every GET /media/images/{id}
-- (media_image_readable): whoever may read the room now (view on
-- parceiros.criadores, the space published, not paused, of criadores), and
-- the admins while the message has an open report, even while the space is
-- paused; its sender, as any attached image, for the export of its data
-- (media v1, reading 9). A pause keeps the images, which come back with the
-- room (readings chosen 6). Deleting a message (its author, the space's
-- owner, the admins' delete-message or suspension), the space's deletion and
-- the author's account erasure (the cascades) delete its image at once, by a
-- trigger, so every path is covered; the hourly removal then deletes the
-- files and the rows.
--
-- The report queue's room message entries now carry the message's image
-- (diaries v1, readings chosen 18 and 19), and a summary's lastMessage keeps
-- its shape: its text is "" when the room's newest message is only an image
-- (partners v1).
--
-- Additive (expand): a nullable column, a check that only widens, one
-- trigger function and its trigger, and partner_room_send_message, which the
-- Worker before this one never calls; it keeps calling partner_room_post,
-- which stays. The replaced functions keep their signatures and only gain
-- the key `image`, which that Worker does not read, and a rule it never
-- meets (an empty text).

alter table public.partner_room_messages
  add column image_id uuid references public.media_images (id) on delete set null;

create unique index partner_room_messages_image_idx on public.partner_room_messages (image_id) where image_id is not null;

-- Every existing row has 1 to 4000 characters, so it passes the wider check.
-- As the discussions' check, it does not require an image beside an empty
-- text: the functions that write a text (partner_room_send_message,
-- partner_room_edit) refuse an empty one without an image, and a message is
-- never left without its image while it stays.
alter table public.partner_room_messages
  drop constraint partner_room_messages_body_length;

alter table public.partner_room_messages
  add constraint partner_room_messages_body_length
    check (char_length(body) <= 4000);

-- After a message is deleted, however: its image is deleted at once, and the
-- hourly removal deletes its file. Runs for the cascades too (a space's
-- deletion, an account's erasure).
create function public.partner_room_messages_forget_image()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.media_images
  set state = 'deleted', deleted_at = now()
  where id = old.image_id and state <> 'deleted';

  return null;
end;
$$;

create trigger partner_room_messages_forget_image
  after delete on public.partner_room_messages
  for each row
  when (old.image_id is not null)
  execute function public.partner_room_messages_forget_image();

-- A message as p_reader reads it in a room owned by p_owner, now with its
-- image (readings chosen 9).
create or replace function public.partner_room_message_json(
  p_message public.partner_room_messages,
  p_reader uuid,
  p_owner uuid
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_message.id,
    'author', jsonb_build_object('nickname', (select p.nickname from public.profiles p where p.user_id = p_message.author_id)),
    'isCreator', p_message.author_id = p_owner,
    'text', p_message.body,
    'image', public.diary_image_json(p_message.image_id),
    'createdAt', public.access_instant(p_message.created_at),
    'editedAt', case when p_message.edited_at is null then null else public.access_instant(p_message.edited_at) end,
    'canEdit', p_message.author_id = p_reader,
    'canDelete', p_message.author_id = p_reader or p_owner = p_reader,
    'canReport', p_message.author_id <> p_reader
  );
$$;

-- POST /partners/{id}/messages: { text } or { text, imageId }. view, an open
-- room, and a nickname (reading 1). An empty text without an image raises
-- OGD03; the image is attached in this transaction, after every other check.
create function public.partner_room_send_message(p_user uuid, p_space uuid, p_text text, p_image uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
  v_message public.partner_room_messages;
begin
  v_space := public.partner_room_find(p_user, p_space);
  perform public.diary_require_nickname(p_user);

  if p_text is null or (p_text = '' and p_image is null) then
    raise exception 'a message without an image needs a text'
      using errcode = 'OGD03';
  end if;

  if p_image is not null then
    perform public.discussion_attach_image(p_user, p_image);
  end if;

  insert into public.partner_room_messages (space_id, author_id, body, image_id)
  values (p_space, p_user, p_text, p_image)
  returning * into v_message;

  return public.partner_room_message_json(v_message, p_user, v_space.owner_id);
end;
$$;

-- PUT /partners/{id}/messages/{messageId}: the author alone. The same text
-- changes nothing; an edit keeps the message's image and its reports. An
-- empty text is refused (OGD03, invalid-input) on a message with no image.
create or replace function public.partner_room_edit(p_user uuid, p_space uuid, p_message uuid, p_text text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
  v_message public.partner_room_messages;
begin
  v_space := public.partner_room_find(p_user, p_space);
  perform public.partner_room_find_message(p_space, p_message);

  select * into v_message from public.partner_room_messages where id = p_message for update;

  if v_message.author_id <> p_user then
    raise exception 'only the author edits a message'
      using errcode = 'OGA01';
  end if;

  if p_text = '' and v_message.image_id is null then
    raise exception 'a message without an image needs a text'
      using errcode = 'OGD03';
  end if;

  if v_message.body <> p_text then
    update public.partner_room_messages
    set body = p_text, edited_at = date_trunc('milliseconds', now())
    where id = p_message
    returning * into v_message;
  end if;

  return public.partner_room_message_json(v_message, p_user, v_space.owner_id);
end;
$$;

-- GET /admin/reports: as 20261223200100 wrote it, the room message entries
-- now with the message's image (diaries v1, readings chosen 18 and 19).
create or replace function public.report_admin_entries(p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  return jsonb_build_object(
    'reports',
    coalesce(
      (
        select jsonb_agg(entry.body order by entry.last_reported_at desc, entry.id)
        from (
          select
            (e.body ->> 'lastReportedAt')::timestamptz as last_reported_at,
            coalesce(e.body ->> 'messageId', e.body #>> '{partner,id}') as id,
            case e.body ->> 'source'
              when 'diary' then e.body || jsonb_build_object(
                'image',
                coalesce(
                  public.diary_image_json(
                    (select m.image_id from public.diary_messages m where m.id = (e.body ->> 'messageId')::uuid)
                  ),
                  'null'::jsonb
                )
              )
              when 'discussion' then e.body || jsonb_build_object(
                'image',
                coalesce(
                  public.diary_image_json(
                    (select m.image_id from public.discussion_messages m where m.id = (e.body ->> 'messageId')::uuid)
                  ),
                  'null'::jsonb
                )
              )
              else e.body
            end as body
          from jsonb_array_elements(public.report_admin_list(p_actor) -> 'reports') as e(body)
          union all
          select
            max(r.reported_at) as last_reported_at,
            m.id::text as id,
            jsonb_build_object(
              'messageId', m.id,
              'source', 'room',
              'room', jsonb_build_object('id', s.id, 'name', c.name),
              'author', jsonb_build_object(
                'accountId', m.author_id,
                'nickname', (select p.nickname from public.profiles p where p.user_id = m.author_id),
                'isAdmin', public.access_holds_admin(m.author_id)
              ),
              'text', m.body,
              'image', coalesce(public.diary_image_json(m.image_id), 'null'::jsonb),
              'sentAt', public.access_instant(m.created_at),
              'firstReportedAt', public.access_instant(min(r.reported_at)),
              'lastReportedAt', public.access_instant(max(r.reported_at)),
              'reporters', coalesce(
                jsonb_agg(rp.nickname order by r.reported_at, rp.nickname) filter (where rp.nickname is not null),
                '[]'::jsonb
              )
            ) as body
          from public.partner_room_reports r
          join public.partner_room_messages m on m.id = r.message_id
          join public.partner_spaces s on s.id = m.space_id
          join public.partner_contents c on c.space_id = s.id and c.version = 'published'
          left join public.profiles rp on rp.user_id = r.reporter_id
          where r.resolution_id is null
          group by m.id, s.id, c.name
          union all
          select
            max(r.reported_at) as last_reported_at,
            m.id::text as id,
            jsonb_build_object(
              'messageId', m.id,
              'source', 'community',
              'tab', jsonb_build_object('id', t.id, 'name', t.name),
              'author', jsonb_build_object(
                'accountId', m.author_id,
                'nickname', (select p.nickname from public.profiles p where p.user_id = m.author_id),
                'isAdmin', public.access_holds_admin(m.author_id)
              ),
              'text', m.body,
              'image', coalesce(public.diary_image_json(m.image_id), 'null'::jsonb),
              'sentAt', public.access_instant(m.created_at),
              'firstReportedAt', public.access_instant(min(r.reported_at)),
              'lastReportedAt', public.access_instant(max(r.reported_at)),
              'reporters', coalesce(
                jsonb_agg(rp.nickname order by r.reported_at, rp.nickname) filter (where rp.nickname is not null),
                '[]'::jsonb
              )
            ) as body
          from public.community_reports r
          join public.community_messages m on m.id = r.message_id
          join public.community_tabs t on t.id = m.tab_id
          left join public.profiles rp on rp.user_id = r.reporter_id
          where r.resolution_id is null
          group by m.id, t.id, t.name
        ) entry
      ),
      '[]'::jsonb
    )
  );
end;
$$;

-- The image's type when p_user may read it now, else null (media v1,
-- readings chosen 1): as 20261223200100 wrote it, and an attached room
-- message image by whoever may read the room now (a published, unpaused
-- space of criadores, with view on its section), and by an admin while the
-- message has an open report (creator rooms v1, readings chosen 9). An
-- account also reads its own attached images, whatever area attached them,
-- as 20261223150600 set (media v1, reading 9); this replacement keeps it.
create or replace function public.media_image_readable(p_user uuid, p_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_image public.media_images;
  v_message uuid;
  v_forum text;
  v_tab text;
  v_visible boolean;
begin
  perform public.media_require_member(p_user);

  select * into v_image from public.media_images where id = p_id;

  if not found or v_image.user_id is null then
    return null;
  end if;

  if v_image.state = 'pending' and v_image.user_id = p_user and v_image.expires_at > now() then
    return v_image.content_type;
  end if;

  if v_image.state = 'attached' and (v_image.use = 'avatar' or v_image.user_id = p_user) then
    return v_image.content_type;
  end if;

  if v_image.state <> 'attached' or v_image.use <> 'message' then
    return null;
  end if;

  select m.id into v_message from public.diary_messages m where m.image_id = p_id;

  if v_message is not null then
    if public.diary_allows(p_user, 'view')
      or (
        public.access_holds_admin(p_user)
        and exists (select 1 from public.diary_reports r where r.message_id = v_message and r.resolution_id is null)
      ) then
      return v_image.content_type;
    end if;

    return null;
  end if;

  select m.id, d.forum_id, m.removed_at is null and d.removed_at is null
  into v_message, v_forum, v_visible
  from public.discussion_messages m
  join public.discussions d on d.id = m.discussion_id
  where m.image_id = p_id;

  if v_message is not null and (
    (v_visible and public.discussion_allows(p_user, v_forum, 'view'))
    or (
      public.access_holds_admin(p_user)
      and exists (select 1 from public.discussion_reports r where r.message_id = v_message and r.resolution_id is null)
    )
  ) then
    return v_image.content_type;
  end if;

  if v_message is not null then
    return null;
  end if;

  select m.id, m.tab_id, m.removed_at is null
  into v_message, v_tab, v_visible
  from public.community_messages m
  where m.image_id = p_id;

  if v_message is not null and (
    (v_visible and public.community_allows(p_user, v_tab, 'view'))
    or (
      public.access_holds_admin(p_user)
      and exists (select 1 from public.community_reports r where r.message_id = v_message and r.resolution_id is null)
    )
  ) then
    return v_image.content_type;
  end if;

  if v_message is not null then
    return null;
  end if;

  select m.id, s.section_id = 'criadores' and s.published_at is not null and not s.paused
  into v_message, v_visible
  from public.partner_room_messages m
  join public.partner_spaces s on s.id = m.space_id
  where m.image_id = p_id;

  if v_message is not null and (
    (v_visible and public.partner_allows(p_user, 'criadores', 'view'))
    or (
      public.access_holds_admin(p_user)
      and exists (select 1 from public.partner_room_reports r where r.message_id = v_message and r.resolution_id is null)
    )
  ) then
    return v_image.content_type;
  end if;

  return null;
end;
$$;

revoke all on function public.partner_room_messages_forget_image() from public, anon, authenticated, service_role;
revoke all on function public.partner_room_send_message(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.partner_room_send_message(uuid, uuid, text, uuid) to service_role;

notify pgrst, 'reload schema';
