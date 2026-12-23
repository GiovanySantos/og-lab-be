-- Images in discussion messages (og-lab-fe contracts/discussions/v1, readings
-- chosen 15; owner, 2026-12-23), as the diaries' (20261223140516). A message,
-- the opening one or a reply, may carry one media v1 image sent with
-- use=message. The app sends the image first, then opens the discussion or
-- posts the reply naming it: only the sender's own pending message image,
-- before it expires, can be attached, and it is attached in the same
-- transaction as the insert. Any other id raises OGD02 (image-unusable) and
-- nothing is written; a refusal for any other reason (locked, forbidden, no
-- nickname) attaches nothing either.
--
-- With an image the text may be empty; without one it stays 1 to 4000
-- characters (OGD03, invalid-input). The image never changes: an edit takes
-- the text alone and may leave it empty only on a message that has an image.
--
-- Who reads the image is decided again on every GET /media/images/{id}
-- (media_image_readable): whoever may view the discussion's forum, while
-- neither the discussion nor the message is removed, and the admins while
-- the message has an open report; its sender, as any attached image, for the
-- export of its data (media v1, reading 9, 20261223150600, which this
-- migration runs after and keeps). A message the moderation removes shows
-- image null and its image is deleted at once; a discussion the moderation
-- removes has the images of all its messages deleted at once. Deleting a
-- message or a discussion, and an account's erasure (the cascades), delete
-- the images of the messages concerned, by triggers, so every path is
-- covered. The hourly removal then deletes the files and the rows.
--
-- The report queue's discussion message entries now carry the message's
-- image (diaries v1, readings chosen 19).
--
-- Additive (expand): a nullable column, a check that only widens, three
-- trigger functions and their triggers, and discussion_start and
-- discussion_send_message, which the Worker before this one never calls; it
-- keeps calling discussion_create and discussion_post_message, which stay.
-- The replaced functions keep their signatures and only gain the key
-- `image`, which that Worker does not read, and a rule it never meets (an
-- empty text).

alter table public.discussion_messages
  add column image_id uuid references public.media_images (id) on delete set null;

create unique index discussion_messages_image_idx on public.discussion_messages (image_id) where image_id is not null;

-- Every existing row has 1 to 4000 characters, so it passes the wider check.
-- Unlike the diaries' check, it does not require an image beside an empty
-- text: the image of a removed message, or of any message of a removed
-- discussion, is deleted while the message stays, and the hourly removal's
-- delete of its row then sets image_id to null. The functions that write a
-- text (discussion_start, discussion_send_message, discussion_edit_message)
-- refuse an empty one without an image.
alter table public.discussion_messages
  drop constraint discussion_messages_body_length;

alter table public.discussion_messages
  add constraint discussion_messages_body_length
    check (char_length(body) <= 4000);

-- After a message is deleted, however, or removed by the moderation: its
-- image is deleted at once, and the hourly removal deletes its file. Runs for
-- the cascades too (a discussion's deletion, an account's erasure).
create function public.discussion_messages_forget_image()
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

create trigger discussion_messages_forget_image
  after delete on public.discussion_messages
  for each row
  when (old.image_id is not null)
  execute function public.discussion_messages_forget_image();

create trigger discussion_messages_removed_forget_image
  after update of removed_at on public.discussion_messages
  for each row
  when (old.removed_at is null and new.removed_at is not null and old.image_id is not null)
  execute function public.discussion_messages_forget_image();

-- After the moderation removes a discussion: the images of all its messages
-- are deleted at once, while the texts stay kept.
create function public.discussions_forget_images()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.media_images
  set state = 'deleted', deleted_at = now()
  where state <> 'deleted'
    and id in (
      select m.image_id
      from public.discussion_messages m
      where m.discussion_id = new.id and m.image_id is not null
    );

  return null;
end;
$$;

create trigger discussions_removed_forget_images
  after update of removed_at on public.discussions
  for each row
  when (old.removed_at is null and new.removed_at is not null)
  execute function public.discussions_forget_images();

-- A message as p_reader reads it, now with its image (readings chosen 15):
-- null for a message with none and for a removed one.
create or replace function public.discussion_message_json(
  p_message public.discussion_messages,
  p_reader uuid,
  p_locked boolean,
  p_participate boolean,
  p_moderate boolean
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_message.id,
    'author', jsonb_build_object('nickname', public.discussion_nickname(p_message.author_id)),
    'text', case when p_message.removed_at is null then p_message.body end,
    'image', case when p_message.removed_at is null then public.diary_image_json(p_message.image_id) end,
    'createdAt', public.access_instant(p_message.created_at),
    'editedAt', case when p_message.edited_at is null then null else public.access_instant(p_message.edited_at) end,
    'isOpening', p_message.is_opening,
    'removed', p_message.removed_at is not null,
    'canEdit', p_message.removed_at is null and p_message.author_id = p_reader and not p_locked,
    'canDelete', p_message.removed_at is null and p_message.author_id = p_reader and not p_message.is_opening,
    'canReport', p_message.removed_at is null and p_message.author_id <> p_reader and p_participate,
    'canRemove', p_message.removed_at is null and p_moderate and not p_message.is_opening
  );
$$;

-- Attaches p_user's own pending message image before it expires, or raises
-- OGD02 (image-unusable), the same for every other id.
create function public.discussion_attach_image(p_user uuid, p_image uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.media_images
  set state = 'attached'
  where id = p_image
    and user_id = p_user
    and use = 'message'
    and state = 'pending'
    and expires_at > now();

  if not found then
    raise exception 'the image cannot be attached'
      using errcode = 'OGD02';
  end if;
end;
$$;

-- POST /discussions: { forumId, topicIds, title, text } or with imageId.
-- create-space on the forum; the opening message with it, carrying p_image
-- when not null. An empty text without an image raises OGD03.
create function public.discussion_start(
  p_user uuid,
  p_forum text,
  p_topics text[],
  p_title text,
  p_title_search text,
  p_text text,
  p_text_search text,
  p_image uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
begin
  perform public.discussion_require_forum(p_user, p_forum);
  perform public.discussion_check_topics(p_forum, p_topics);
  perform public.discussion_require(p_user, p_forum, 'create-space');
  perform public.discussion_require_nickname(p_user);

  if p_text is null or (p_text = '' and p_image is null) then
    raise exception 'a message without an image needs a text'
      using errcode = 'OGD03';
  end if;

  if p_image is not null then
    perform public.discussion_attach_image(p_user, p_image);
  end if;

  insert into public.discussions (forum_id, author_id, title, title_search)
  values (p_forum, p_user, p_title, p_title_search)
  returning * into v_discussion;

  perform public.discussion_write_topics(v_discussion.id, p_forum, p_topics);

  insert into public.discussion_messages (discussion_id, author_id, body, body_search, is_opening, created_at, image_id)
  values (v_discussion.id, p_user, p_text, p_text_search, true, v_discussion.created_at, p_image);

  insert into public.discussion_reads (user_id, discussion_id) values (p_user, v_discussion.id);

  return public.discussion_json(v_discussion, p_user);
end;
$$;

-- POST /discussions/{id}/messages: { text } or { text, imageId }.
-- participate, not locked; moderate passes a lock (reading 6). An empty text
-- without an image raises OGD03; the image is attached in this transaction.
create function public.discussion_send_message(p_user uuid, p_discussion uuid, p_text text, p_image uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
  v_message public.discussion_messages;
  v_moderate boolean;
  v_participate boolean;
begin
  v_discussion := public.discussion_find_for_update(p_user, p_discussion);
  v_moderate := public.discussion_allows(p_user, v_discussion.forum_id, 'moderate');
  v_participate := public.discussion_allows(p_user, v_discussion.forum_id, 'participate');

  if not v_participate and not v_moderate then
    raise exception 'the account cannot reply here'
      using errcode = 'OGA01';
  end if;

  if v_discussion.locked and not v_moderate then
    raise exception 'the discussion is locked'
      using errcode = 'OGQ01';
  end if;

  perform public.discussion_require_nickname(p_user);

  if p_text is null or (p_text = '' and p_image is null) then
    raise exception 'a message without an image needs a text'
      using errcode = 'OGD03';
  end if;

  if p_image is not null then
    perform public.discussion_attach_image(p_user, p_image);
  end if;

  insert into public.discussion_messages (discussion_id, author_id, body, image_id)
  values (p_discussion, p_user, p_text, p_image)
  returning * into v_message;

  update public.discussions
  set last_activity_at = greatest(last_activity_at, v_message.created_at)
  where id = p_discussion;

  return public.discussion_message_json(v_message, p_user, v_discussion.locked, v_participate, v_moderate);
end;
$$;

-- PUT /discussions/{id}/messages/{messageId}: the author, holding
-- participate or moderate on the forum, not locked, not removed. The image
-- stays; an empty text is refused (OGD03, invalid-input) on a message with
-- no image.
create or replace function public.discussion_edit_message(
  p_user uuid,
  p_discussion uuid,
  p_message uuid,
  p_text text,
  p_text_search text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
  v_message public.discussion_messages;
  v_participate boolean;
  v_moderate boolean;
begin
  v_discussion := public.discussion_find(p_user, p_discussion);
  perform public.discussion_find_message(p_discussion, p_message);

  select * into v_message from public.discussion_messages where id = p_message for update;

  if v_message.author_id <> p_user or v_message.removed_at is not null then
    raise exception 'only the author edits a message'
      using errcode = 'OGA01';
  end if;

  v_participate := public.discussion_allows(p_user, v_discussion.forum_id, 'participate');
  v_moderate := public.discussion_allows(p_user, v_discussion.forum_id, 'moderate');

  if not v_participate and not v_moderate then
    raise exception 'the account cannot write in this forum'
      using errcode = 'OGA01';
  end if;

  if v_discussion.locked then
    raise exception 'the discussion is locked'
      using errcode = 'OGQ01';
  end if;

  if p_text = '' and v_message.image_id is null then
    raise exception 'a message without an image needs a text'
      using errcode = 'OGD03';
  end if;

  if v_message.body <> p_text then
    update public.discussion_messages
    set body = p_text,
      body_search = case when is_opening then p_text_search end,
      edited_at = date_trunc('milliseconds', now())
    where id = p_message
    returning * into v_message;
  end if;

  return public.discussion_message_json(v_message, p_user, v_discussion.locked, v_participate, v_moderate);
end;
$$;

-- GET /admin/reports: report_admin_entries' entries, each message entry with
-- the message's image (diaries v1, readings chosen 19): a diary message's and
-- now a discussion message's (discussions v1, readings chosen 15), null for a
-- room's. The partner report entry is unchanged.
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
              'image', 'null'::jsonb,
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
        ) entry
      ),
      '[]'::jsonb
    )
  );
end;
$$;

-- The image's type when p_user may read it now, else null (media v1,
-- readings chosen 1): a pending image by its sender before it expires; an
-- attached image, whatever area attached it, by its own account, for the
-- export of its data (media v1, reading 9, kept from 20261223150600); an
-- attached profile photo by any active member; an attached diary message
-- image by whoever may view the diaries, and by an admin while its message
-- has an open report (diaries v1, readings chosen 19); an attached discussion
-- message image by whoever may view the discussion's forum while neither the
-- discussion nor the message is removed, and by an admin while its message
-- has an open report (discussions v1, readings chosen 15).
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

  return null;
end;
$$;

revoke all on function public.discussion_messages_forget_image() from public, anon, authenticated, service_role;
revoke all on function public.discussions_forget_images() from public, anon, authenticated, service_role;
revoke all on function public.discussion_attach_image(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_start(uuid, text, text[], text, text, text, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_send_message(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.discussion_start(uuid, text, text[], text, text, text, text, uuid) to service_role;
grant execute on function public.discussion_send_message(uuid, uuid, text, uuid) to service_role;

notify pgrst, 'reload schema';
