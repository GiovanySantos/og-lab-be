-- The covers of the recorded courses (build spec, section 1: «reuse the R2
-- image pipeline the Biblioteca uses», media use academy-cover;
-- 20270101150600): the cover is an image of media v1, stripped of its
-- metadata by the Worker like every photo, never bytes in the database.
--   - media_images takes the use 'academy-cover' (the check widened to the
--     union of what it allows and this use), which media_image_create, as
--     20261229090000 wrote it, refuses (OGA01) to an account that is not an
--     admin;
--   - media_academy_cover_allowed answers whether the account may send one,
--     so the Worker refuses before reading the body;
--   - academy_admin_set_course_cover attaches it (20270101150600), and
--     media_image_readable, as 20261229090000 wrote it, lets the admins and
--     whoever sees the course read it.
-- A cover goes, like every image, when it is replaced, when its course is
-- deleted, or when the admin who sent it is erased.
--
-- Additive: a widened check, one new function and two replaced with their
-- signatures.

do $$
declare
  v_values text[];
begin
  select array_agg(distinct s.value order by s.value) into v_values
  from (
    select (regexp_matches(pg_get_constraintdef(c.oid), '''([^'']*)''', 'g'))[1] as value
    from pg_constraint c
    where c.conrelid = 'public.media_images'::regclass and c.conname = 'media_images_use_known'
    union
    select 'academy-cover'
  ) s;

  alter table public.media_images drop constraint media_images_use_known;
  execute format(
    'alter table public.media_images add constraint media_images_use_known check (use = any (%L::text[]))',
    v_values
  );
end;
$$;

-- Whether the account may send a course cover now: an admin.
create function public.media_academy_cover_allowed(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.access_holds_admin(p_user);
$$;

-- The media_image_create of 20261229090000, refusing a course cover to an
-- account that is not an admin (OGA01).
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

  if p_use = 'academy-cover' and not public.access_holds_admin(p_user) then
    raise exception 'the account cannot send course covers'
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


-- The media_image_readable of 20261229090000, with the course covers.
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

  -- A course cover (20270101150800): the admins, and whoever sees its course.
  if v_image.state = 'attached' and v_image.use = 'academy-cover' then
    if public.access_holds_admin(p_user)
      or exists (
        select 1 from public.academy_courses c
        where c.cover_image_id = p_id and public.academy_course_visible(p_user, c)
      ) then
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


revoke all on function public.media_academy_cover_allowed(uuid) from public, anon, authenticated, service_role;
revoke all on function public.media_image_create(uuid, uuid, text, text, integer, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.media_image_readable(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.media_academy_cover_allowed(uuid) to service_role;
grant execute on function public.media_image_create(uuid, uuid, text, text, integer, integer, integer) to service_role;
grant execute on function public.media_image_readable(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
