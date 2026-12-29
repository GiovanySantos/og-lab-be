-- The Biblioteca's page blocks (2026-12-29, docs/decisions/2026-12-29-library-pages.md;
-- library v1, «Block»). A designed or scanned PDF enters as one image per page,
-- each with the text read from that page, which readers do not see and which
-- search, the reading time and the audio use. Additive, so the Worker before
-- this one keeps working against it:
--   - library_blocks takes the type 'page', which holds an image as an image
--     block does;
--   - library_save_chapter takes page blocks: their images follow the image
--     rules of 20261229090000 and count toward the 300 images of a text.

alter table public.library_blocks drop constraint library_blocks_type;
alter table public.library_blocks
  add constraint library_blocks_type check (type in ('heading', 'paragraph', 'quote', 'list', 'note', 'image', 'page'));

alter table public.library_blocks drop constraint library_blocks_image;
alter table public.library_blocks
  add constraint library_blocks_image check (type in ('image', 'page') or image_id is null);

-- The library_save_chapter of 20261229090000, with page blocks.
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

  -- An image or a page block names its image (imageId, a lower-case UUID),
  -- and only those do; each image at most once (readings chosen 7).
  if exists (
    select 1 from jsonb_array_elements(p_blocks) as b (value)
    where (b.value ->> 'type' in ('image', 'page')) <> (jsonb_typeof(b.value -> 'imageId') = 'string')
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
  where b.value ->> 'type' in ('image', 'page');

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

revoke all on function public.library_save_chapter(uuid, uuid, uuid, text, integer, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.library_save_chapter(uuid, uuid, uuid, text, integer, jsonb) to service_role;

notify pgrst, 'reload schema';
