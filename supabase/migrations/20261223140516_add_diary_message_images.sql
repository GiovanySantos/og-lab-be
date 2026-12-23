-- Images in diary messages (og-lab-fe contracts/diaries/v1, readings chosen
-- 19; owner, 2026-12-23, from the approved prototype). A message may carry
-- one media v1 image sent with use=message. The app sends the image first,
-- then posts the message naming it: only the sender's own pending message
-- image, before it expires, can be attached, and it is attached in the same
-- transaction as the insert, as profile_photo_set attaches a photo.
--
-- With an image the text may be empty; without one it stays 1 to 4000
-- characters. The image never changes: an edit takes the text alone and may
-- leave it empty only on a message that has an image.
--
-- Whoever may view the diaries reads the image, decided again on every
-- GET /media/images/{id} (media_image_readable), and so do the admins while
-- the message has an open report. Deleting a message in any way (its author,
-- the diary's owner, an admin's delete-message or suspension, the diary's
-- deletion, the author's or the owner's account erasure) marks its image
-- deleted at once, by a trigger on diary_messages, so the hourly removal
-- deletes its file.
--
-- The public routes never carry an image: the public message keeps its
-- shape, a message whose text is empty is left out of the public feed, and an
-- edit that empties a message's text puts its id in the public changes'
-- deletedIds. The report queue's message entries gain `image`, always null
-- for a discussion's and a room's.
--
-- Additive (expand): a nullable column, a wider check, two helpers, one
-- trigger and diary_send_message, which the Worker before this one never
-- calls; it keeps calling diary_post_message, which stays. The replaced
-- functions keep their signatures and only gain the key `image`, which that
-- Worker does not read, and rules it never meets (an empty text).

alter table public.diary_messages
  add column image_id uuid references public.media_images (id) on delete set null;

create unique index diary_messages_image_idx on public.diary_messages (image_id) where image_id is not null;

-- Every existing row has 1 to 4000 characters, so it passes the wider check.
alter table public.diary_messages
  drop constraint diary_messages_body_length;

alter table public.diary_messages
  add constraint diary_messages_body_length
    check (char_length(body) <= 4000 and (char_length(body) >= 1 or image_id is not null));

-- A message's image as the contract writes it, or null.
create function public.diary_image_json(p_image uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', i.id, 'width', i.width, 'height', i.height)
  from public.media_images i
  where i.id = p_image;
$$;

-- After a message is deleted, however: its image is deleted at once, and the
-- hourly removal deletes its file. Runs for the cascades too (a diary's
-- deletion, an account's erasure).
create function public.diary_messages_forget_image()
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

create trigger diary_messages_forget_image
  after delete on public.diary_messages
  for each row
  when (old.image_id is not null)
  execute function public.diary_messages_forget_image();

-- A message as p_reader reads it in a diary owned by p_owner, now with its
-- image (readings chosen 19).
create or replace function public.diary_message_json(
  p_message public.diary_messages,
  p_reader uuid,
  p_owner uuid,
  p_participate boolean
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
    'text', p_message.body,
    'image', public.diary_image_json(p_message.image_id),
    'createdAt', public.access_instant(p_message.created_at),
    'editedAt', case when p_message.edited_at is null then null else public.access_instant(p_message.edited_at) end,
    'canEdit', p_message.author_id = p_reader,
    'canDelete', p_message.author_id = p_reader or p_owner = p_reader,
    'canReport', p_message.author_id <> p_reader and p_participate
  );
$$;

-- POST /diaries/{id}/messages: { text } or { text, imageId }. p_image, when
-- not null, must be p_user's own pending message image before it expires;
-- any other id raises OGD02 (image-unusable), the same for each case, and
-- nothing is written. An empty text without an image raises OGD03
-- (invalid-input). The image is attached in this transaction.
create function public.diary_send_message(p_user uuid, p_diary uuid, p_text text, p_image uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_diary public.diaries;
  v_message public.diary_messages;
begin
  perform public.diary_require(p_user, 'view');
  perform public.diary_find(p_diary);
  perform public.diary_require(p_user, 'participate');
  perform public.diary_require_nickname(p_user);

  if p_text is null or (p_text = '' and p_image is null) then
    raise exception 'a message without an image needs a text'
      using errcode = 'OGD03';
  end if;

  select * into v_diary from public.diaries where id = p_diary for update;

  if p_image is not null then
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
  end if;

  insert into public.diary_messages (diary_id, author_id, body, image_id)
  values (p_diary, p_user, p_text, p_image)
  returning * into v_message;

  update public.diaries
  set last_activity_at = greatest(last_activity_at, v_message.created_at)
  where id = p_diary;

  return public.diary_message_json(v_message, p_user, v_diary.owner_id, true);
end;
$$;

-- PUT /diaries/{id}/messages/{messageId}: the author, holding participate.
-- An empty text is refused (OGD03, invalid-input) on a message with no image.
create or replace function public.diary_edit_message(p_user uuid, p_diary uuid, p_message uuid, p_text text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_diary public.diaries;
  v_message public.diary_messages;
begin
  perform public.diary_require(p_user, 'view');
  v_diary := public.diary_find(p_diary);
  perform public.diary_find_message(p_diary, p_message);

  select * into v_message from public.diary_messages where id = p_message for update;

  if v_message.author_id <> p_user then
    raise exception 'only the author edits a message'
      using errcode = 'OGA01';
  end if;

  perform public.diary_require(p_user, 'participate');

  if p_text = '' and v_message.image_id is null then
    raise exception 'a message without an image needs a text'
      using errcode = 'OGD03';
  end if;

  if v_message.body <> p_text then
    update public.diary_messages
    set body = p_text, edited_at = date_trunc('milliseconds', now())
    where id = p_message
    returning * into v_message;
  end if;

  return public.diary_message_json(v_message, p_user, v_diary.owner_id, true);
end;
$$;

-- GET /diaries/public/{id}/messages: the messages of listed authors that
-- have a text; an image-only message is left out (readings chosen 19).
create or replace function public.diary_public_messages(
  p_diary uuid,
  p_before_at timestamptz,
  p_before_id uuid,
  p_limit integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.diary_check_limit(p_limit);

  if (p_before_at is null) <> (p_before_id is null) then
    raise exception 'the cursor is invalid'
      using errcode = 'OGA06';
  end if;

  perform public.diary_public_find(p_diary);

  return jsonb_build_object(
    'messages',
    coalesce(
      (
        select jsonb_agg(public.diary_public_message_json(page) order by page.created_at desc, page.id desc)
        from public.diary_messages page
        where page.id in (
          select m.id
          from public.diary_messages m
          where m.diary_id = p_diary
            and m.body <> ''
            and public.diary_public_author(m.author_id)
            and (p_before_at is null or (m.created_at, m.id) < (p_before_at, p_before_id))
          order by m.created_at desc, m.id desc
          limit p_limit
        )
      ),
      '[]'::jsonb
    )
  );
end;
$$;

-- GET /diaries/public/{id}/changes: the new messages of listed authors that
-- have a text; a message whose text an edit emptied joins the deleted ids,
-- after the deletions, in the order they changed.
create or replace function public.diary_public_feed_changes(p_diary uuid, p_since bigint, p_limit integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_state record;
begin
  perform public.diary_check_limit(p_limit);

  if p_since < 0 then
    raise exception 'the feed version is invalid'
      using errcode = 'OGA06';
  end if;

  perform public.diary_public_find(p_diary);
  v_state := public.diary_feed_state(p_diary);

  if p_since is null then
    return public.diary_feed_body(v_state.version, false, null, null);
  end if;

  if p_since < v_state.floor or p_since > v_state.version or public.diary_feed_overflows(p_diary, p_since, p_limit) then
    return public.diary_feed_body(v_state.version, true, null, null);
  end if;

  return public.diary_feed_body(
    v_state.version,
    false,
    (
      select jsonb_agg(public.diary_public_message_json(m) order by m.created_at, m.id)
      from public.diary_messages m
      where m.diary_id = p_diary
        and m.feed_version > p_since
        and m.body <> ''
        and public.diary_public_author(m.author_id)
    ),
    public.diary_feed_deleted_ids(p_diary, p_since)
      || array(
        select m.id
        from public.diary_messages m
        where m.diary_id = p_diary
          and m.feed_version > p_since
          and m.body = ''
          and m.edited_at is not null
        order by m.feed_version
      )
  );
end;
$$;

-- GET /admin/reports: report_admin_entries' entries, each message entry with
-- the message's image (readings chosen 19): a diary message's, null for a
-- discussion's and a room's. The partner report entry is unchanged.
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
              when 'discussion' then e.body || jsonb_build_object('image', 'null'::jsonb)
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
-- readings chosen 1; diaries v1, readings chosen 19): a pending image by its
-- sender before it expires; an attached profile photo by any active member;
-- an attached message image by whoever may view the diaries, and by an admin
-- while its message has an open report.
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
begin
  perform public.media_require_member(p_user);

  select * into v_image from public.media_images where id = p_id;

  if not found or v_image.user_id is null then
    return null;
  end if;

  if v_image.state = 'pending' and v_image.user_id = p_user and v_image.expires_at > now() then
    return v_image.content_type;
  end if;

  if v_image.state = 'attached' and v_image.use = 'avatar' then
    return v_image.content_type;
  end if;

  if v_image.state = 'attached' and v_image.use = 'message' then
    select m.id into v_message from public.diary_messages m where m.image_id = p_id;

    if v_message is not null and (
      public.diary_allows(p_user, 'view')
      or (
        public.access_holds_admin(p_user)
        and exists (select 1 from public.diary_reports r where r.message_id = v_message and r.resolution_id is null)
      )
    ) then
      return v_image.content_type;
    end if;
  end if;

  return null;
end;
$$;

revoke all on function public.diary_image_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_messages_forget_image() from public, anon, authenticated, service_role;
revoke all on function public.diary_send_message(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.diary_send_message(uuid, uuid, text, uuid) to service_role;

notify pgrst, 'reload schema';
