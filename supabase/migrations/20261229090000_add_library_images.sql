-- The Biblioteca's images (the plan's phase 4, 2026-12-29; media v1, reading
-- 10; library v1, readings chosen 7). Additive, so the Worker before this
-- one keeps working against it:
--   - media_images takes the use 'library', which media_image_create refuses
--     (OGA01, forbidden) to an account without biblioteca create-content;
--   - media_library_allowed answers whether the account may send one, so the
--     Worker refuses before reading the body;
--   - library_save_chapter takes image blocks: a kept block keeps its image,
--     a new image is the sender's own pending library image before it
--     expires (OGD02), attached in the same transaction, at most 300 per
--     text (OGL01);
--   - an image that leaves its block, or whose block is deleted (a chapter's
--     or a text's deletion too), is deleted at once, and the hourly removal
--     deletes its file;
--   - media_image_readable lets whoever reads the chapter read its images.

alter table public.media_images drop constraint media_images_use_known;
alter table public.media_images
  add constraint media_images_use_known check (use in ('avatar', 'message', 'library'));

-- Whether the account may send a library image now: biblioteca
-- create-content (media v1, reading 10).
create function public.media_library_allowed(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.library_allows(p_user, 'create-content');
$$;

-- The media_image_create of 20261221130000, refusing a library image to an
-- account without create-content (OGA01).
create or replace function public.media_image_create(
  p_user uuid,
  p_id uuid,
  p_use text,
  p_content_type text,
  p_bytes integer,
  p_width integer,
  p_height integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_image public.media_images;
begin
  perform public.media_require_member(p_user);

  if p_use = 'library' and not public.library_allows(p_user, 'create-content') then
    raise exception 'the account cannot send library images'
      using errcode = 'OGA01';
  end if;

  insert into public.media_images (id, user_id, use, content_type, bytes, width, height, expires_at)
  values (p_id, p_user, p_use, p_content_type, p_bytes, p_width, p_height, now() + interval '24 hours')
  returning * into v_image;

  return jsonb_build_object(
    'id', v_image.id,
    'use', v_image.use,
    'contentType', v_image.content_type,
    'bytes', v_image.bytes,
    'width', v_image.width,
    'height', v_image.height,
    'expiresAt', to_char(v_image.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
end;
$$;

-- An image that leaves its block, or whose block is deleted, is deleted at
-- once; the hourly removal deletes its file.
create function public.library_blocks_forget_image()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or old.image_id is distinct from new.image_id then
    update public.media_images
    set state = 'deleted', deleted_at = now()
    where id = old.image_id and state <> 'deleted';
  end if;

  return null;
end;
$$;

create trigger library_blocks_forget_image_on_delete
  after delete on public.library_blocks
  for each row
  when (old.image_id is not null)
  execute function public.library_blocks_forget_image();

create trigger library_blocks_forget_image_on_update
  after update of image_id on public.library_blocks
  for each row
  when (old.image_id is not null and old.image_id is distinct from new.image_id)
  execute function public.library_blocks_forget_image();

create or replace function public.library_save_chapter(
  p_user uuid,
  p_text uuid,
  p_chapter uuid,
  p_title text,
  p_expected integer,
  p_blocks jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_own_text(p_user, p_text);
  v_chapter public.library_chapters := public.library_find_chapter(p_user, v_text, p_chapter, true);
  v_chars integer;
  v_words integer;
  v_images integer;
  v_new uuid[];
begin
  if v_chapter.version is distinct from p_expected then
    raise exception 'the chapter changed since it was read'
      using errcode = 'OGA05';
  end if;

  if p_blocks is null or jsonb_typeof(p_blocks) <> 'array' or jsonb_array_length(p_blocks) > 2000 then
    raise exception 'the blocks are invalid'
      using errcode = 'OGA06';
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_blocks) as b (value)
    where jsonb_typeof(b.value) <> 'object'
       or jsonb_typeof(b.value -> 'text') is distinct from 'string'
       or jsonb_typeof(b.value -> 'emphasis') is distinct from 'array'
       or coalesce(jsonb_typeof(b.value -> 'id'), 'missing') not in ('null', 'string')
  ) then
    raise exception 'the blocks are invalid'
      using errcode = 'OGA06';
  end if;

  -- A kept block names a block of this chapter, each at most once.
  if exists (
    select 1
    from jsonb_array_elements(p_blocks) as b (value)
    where b.value ->> 'id' is not null
      and not exists (
        select 1 from public.library_blocks x
        where x.id::text = b.value ->> 'id' and x.chapter_id = p_chapter
      )
  ) or (
    select count(*) <> count(distinct b.value ->> 'id')
    from jsonb_array_elements(p_blocks) as b (value)
    where b.value ->> 'id' is not null
  ) then
    raise exception 'a block names no block of this chapter'
      using errcode = 'OGA06';
  end if;

  -- An image block names its image (imageId, a lower-case UUID), and only an
  -- image block does; each image at most once (readings chosen 7).
  if exists (
    select 1 from jsonb_array_elements(p_blocks) as b (value)
    where (b.value ->> 'type' = 'image') <> (jsonb_typeof(b.value -> 'imageId') = 'string')
       or coalesce(jsonb_typeof(b.value -> 'imageId'), 'missing') not in ('null', 'string')
       or (jsonb_typeof(b.value -> 'imageId') = 'string'
           and b.value ->> 'imageId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  ) then
    raise exception 'the blocks are invalid'
      using errcode = 'OGA06';
  end if;

  select count(*)::integer,
         coalesce(array_agg((b.value ->> 'imageId')::uuid) filter (
           where not exists (
             select 1 from public.library_blocks x
             where x.chapter_id = p_chapter
               and x.id::text = b.value ->> 'id'
               and x.image_id::text = b.value ->> 'imageId'
           )
         ), '{}')
  into v_images, v_new
  from jsonb_array_elements(p_blocks) as b (value)
  where b.value ->> 'type' = 'image';

  -- A kept image stays on its own block; a new one is p_user's own pending
  -- library image before it expires, used once.
  if cardinality(v_new) <> (select count(distinct x) from unnest(v_new) as x)
    or exists (
      select 1 from unnest(v_new) as n (id)
      where not exists (
        select 1 from public.media_images i
        where i.id = n.id and i.user_id = p_user and i.use = 'library'
          and i.state = 'pending' and i.expires_at > now()
      )
    ) then
    raise exception 'an image cannot be used'
      using errcode = 'OGD02';
  end if;

  if v_images + (select coalesce(sum(image_count), 0) from public.library_chapters where text_id = p_text and id <> p_chapter) > 300 then
    raise exception 'the text would pass 300 images'
      using errcode = 'OGL01';
  end if;

  select coalesce(sum(char_length(b.value ->> 'text')), 0)::integer,
         coalesce(sum(cardinality(regexp_split_to_array(btrim(b.value ->> 'text'), '\s+'))) filter (where btrim(b.value ->> 'text') <> ''), 0)::integer
  into v_chars, v_words
  from jsonb_array_elements(p_blocks) as b (value);

  if v_chars > 200000 then
    raise exception 'the chapter is too long'
      using errcode = 'OGA06';
  end if;

  if v_chars + (select coalesce(sum(char_count), 0) from public.library_chapters where text_id = p_text and id <> p_chapter) > 2000000 then
    raise exception 'the text would pass 2,000,000 characters'
      using errcode = 'OGL01';
  end if;

  begin
    delete from public.library_blocks x
    where x.chapter_id = p_chapter
      and not exists (
        select 1 from jsonb_array_elements(p_blocks) as b (value)
        where b.value ->> 'id' = x.id::text
      );

    update public.library_blocks x
    set position = b.ordinality,
        type = b.value ->> 'type',
        level = (b.value ->> 'level')::smallint,
        ordered = (b.value ->> 'ordered')::boolean,
        body = b.value ->> 'text',
        emphasis = b.value -> 'emphasis',
        image_id = (b.value ->> 'imageId')::uuid
    from jsonb_array_elements(p_blocks) with ordinality as b (value, ordinality)
    where x.chapter_id = p_chapter and x.id::text = b.value ->> 'id';

    update public.media_images
    set state = 'attached'
    where id = any (v_new);

    insert into public.library_blocks (chapter_id, position, type, level, ordered, body, emphasis, image_id)
    select p_chapter, b.ordinality, b.value ->> 'type', (b.value ->> 'level')::smallint,
           (b.value ->> 'ordered')::boolean, b.value ->> 'text', b.value -> 'emphasis', (b.value ->> 'imageId')::uuid
    from jsonb_array_elements(p_blocks) with ordinality as b (value, ordinality)
    where b.value ->> 'id' is null;

    update public.library_chapters
    set title = p_title,
        version = version + 1,
        char_count = v_chars,
        word_count = v_words,
        image_count = v_images,
        updated_at = date_trunc('milliseconds', now())
    where id = p_chapter
    returning * into v_chapter;

    set constraints public.library_blocks_position_unique immediate;
  exception
    when check_violation or not_null_violation or invalid_text_representation then
      raise exception 'the chapter is invalid'
        using errcode = 'OGA06';
  end;

  perform public.library_touch(p_text);

  return public.library_chapter_json(v_chapter, true);
end;
$$;

-- The media_image_readable of 20261228213000, with the library's images.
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
  v_text public.library_texts;
  v_status text;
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

  -- A library image (20261229090000): whoever reads its chapter now.
  if v_image.state = 'attached' and v_image.use = 'library' then
    select c.status into v_status
    from public.library_blocks b
    join public.library_chapters c on c.id = b.chapter_id
    where b.image_id = p_id;

    select t.* into v_text
    from public.library_blocks b
    join public.library_chapters c on c.id = b.chapter_id
    join public.library_texts t on t.id = c.text_id
    where b.image_id = p_id;

    if v_status is not null
      and public.library_readable(p_user, v_text)
      and (v_status = 'published' or public.library_sees_all(p_user, v_text)) then
      return v_image.content_type;
    end if;

    return null;
  end if;

  if v_image.state <> 'attached' or v_image.use <> 'message' then
    return null;
  end if;

  -- A bug report's image: the admins, who triage the reports (20261228213000).
  if exists (select 1 from public.beta_reports r where r.image_id = p_id) then
    if public.access_holds_admin(p_user) then
      return v_image.content_type;
    end if;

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

revoke all on function public.media_library_allowed(uuid) from public, anon, authenticated, service_role;
revoke all on function public.media_image_create(uuid, uuid, text, text, integer, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.library_blocks_forget_image() from public, anon, authenticated, service_role;
revoke all on function public.library_save_chapter(uuid, uuid, uuid, text, integer, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.media_image_readable(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.media_library_allowed(uuid) to service_role;
grant execute on function public.media_image_create(uuid, uuid, text, text, integer, integer, integer) to service_role;
grant execute on function public.library_save_chapter(uuid, uuid, uuid, text, integer, jsonb) to service_role;
grant execute on function public.media_image_readable(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
