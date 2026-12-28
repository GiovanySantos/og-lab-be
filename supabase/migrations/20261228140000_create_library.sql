-- Biblioteca v1, phase 2 of the plan (og-lab-fe contracts/library/v1,
-- docs/decisions/2026-12-28-library-access.md): the texts, their chapters
-- and blocks, who reads each text, and each reader's place in it. A
-- Professor's file is read on their own device; only its chapters and
-- blocks arrive here, through the same functions as a text written in the
-- app, so no file is ever stored.
--
-- The backend reads and writes these tables only through the SECURITY
-- DEFINER functions below, under the service role; nobody else reaches them.
-- Every function decides the access again on each call, through
-- access_decide on the area biblioteca (no cache). Errors use the codes the
-- backend already maps: OGA01 forbidden, OGA02 not-found, OGA05 stale, OGA06
-- invalid-input, OGD01 nickname-required and OGD02 image-unusable, and one
-- new code, OGL01 limit-reached (readings chosen 6). No route calls these
-- functions yet: the routes come with the plan's phase 3, and the image
-- blocks with its phase 4, so every image block is refused (OGD02) until
-- media v1 gains the library's use.
--
-- Additive (expand): new tables and functions only.

-- Texts ------------------------------------------------------------------------

-- A text. audience_limited false is the contract's audience null (every
-- member who may view the Biblioteca); true is a rule of access v1's shape,
-- its levelAndPlan in audience_min_level_id and audience_min_plan_id and its
-- roleIds in library_text_audience_roles. A text goes with its creator's
-- account.
create table public.library_texts (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null
    references auth.users (id) on delete cascade,
  title text not null
    constraint library_texts_title_length check (char_length(title) between 1 and 120),
  author text not null default ''
    constraint library_texts_author_length check (char_length(author) <= 120),
  topic text not null default ''
    constraint library_texts_topic_length check (char_length(topic) <= 40),
  description text not null default ''
    constraint library_texts_description_length check (char_length(description) <= 600),
  cover_color text not null
    constraint library_texts_cover_color check (cover_color in ('verde', 'terra', 'ambar', 'azul', 'vinho', 'grafite')),
  source text not null
    constraint library_texts_source check (source in ('pdf', 'epub', 'docx', 'txt', 'md', 'app')),
  status text not null default 'draft'
    constraint library_texts_status check (status in ('draft', 'published', 'archived')),
  audience_limited boolean not null default false,
  audience_min_level_id text
    references public.access_levels (id),
  audience_min_plan_id text
    references public.access_plans (id),
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  updated_at timestamptz not null default date_trunc('milliseconds', now()),
  published_at timestamptz,
  constraint library_texts_level_and_plan check ((audience_min_level_id is null) = (audience_min_plan_id is null)),
  constraint library_texts_open_audience check (audience_limited or audience_min_level_id is null)
);

comment on table public.library_texts is
  'The Biblioteca''s texts. Read by the backend under the service role; written only by the library functions.';

create index library_texts_shelf_idx on public.library_texts (published_at desc, id) where status = 'published';
create index library_texts_creator_idx on public.library_texts (created_by, updated_at desc);

alter table public.library_texts enable row level security;
revoke all on table public.library_texts from public, anon, authenticated, service_role;
grant select on table public.library_texts to service_role;

-- The functions of a limited audience (its roleIds).
create table public.library_text_audience_roles (
  text_id uuid not null
    references public.library_texts (id) on delete cascade,
  role_id uuid not null
    references public.roles (id) on delete cascade,
  primary key (text_id, role_id)
);

comment on table public.library_text_audience_roles is
  'The functions that may read each text with a limited audience. Written only by the library functions.';

create index library_text_audience_roles_role_idx on public.library_text_audience_roles (role_id);

alter table public.library_text_audience_roles enable row level security;
revoke all on table public.library_text_audience_roles from public, anon, authenticated, service_role;
grant select on table public.library_text_audience_roles to service_role;

-- Chapters and blocks ----------------------------------------------------------

-- A chapter, published apart from its text (readings chosen 5). char_count
-- and word_count are its blocks' text, kept with each save for the text's
-- limits and the reading time.
create table public.library_chapters (
  id uuid primary key default gen_random_uuid(),
  text_id uuid not null
    references public.library_texts (id) on delete cascade,
  position integer not null
    constraint library_chapters_position_positive check (position >= 1),
  title text not null
    constraint library_chapters_title_length check (char_length(title) between 1 and 200),
  status text not null default 'draft'
    constraint library_chapters_status check (status in ('draft', 'published')),
  version integer not null default 1
    constraint library_chapters_version_positive check (version >= 1),
  char_count integer not null default 0
    constraint library_chapters_char_count check (char_count between 0 and 200000),
  word_count integer not null default 0
    constraint library_chapters_word_count check (word_count >= 0),
  image_count integer not null default 0
    constraint library_chapters_image_count check (image_count between 0 and 300),
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  updated_at timestamptz not null default date_trunc('milliseconds', now()),
  constraint library_chapters_position_unique unique (text_id, position) deferrable initially deferred
);

comment on table public.library_chapters is
  'The chapters of each Biblioteca text, in order. Written only by the library functions.';

alter table public.library_chapters enable row level security;
revoke all on table public.library_chapters from public, anon, authenticated, service_role;
grant select on table public.library_chapters to service_role;

-- A block of a chapter, in reading order. body is the contract's text: the
-- heading, the paragraph, the quote, the note, a list's items one per line,
-- or an image's caption. search is for the search of a later phase.
create table public.library_blocks (
  id uuid primary key default gen_random_uuid(),
  chapter_id uuid not null
    references public.library_chapters (id) on delete cascade,
  position integer not null
    constraint library_blocks_position_positive check (position >= 1),
  type text not null
    constraint library_blocks_type check (type in ('heading', 'paragraph', 'quote', 'list', 'note', 'image')),
  level smallint,
  ordered boolean,
  body text not null
    constraint library_blocks_body_length check (char_length(body) <= 20000),
  image_id uuid
    references public.media_images (id) on delete set null,
  emphasis jsonb not null default '[]'::jsonb
    constraint library_blocks_emphasis_array check (jsonb_typeof(emphasis) = 'array'),
  search tsvector generated always as (to_tsvector('portuguese'::regconfig, body)) stored,
  constraint library_blocks_position_unique unique (chapter_id, position) deferrable initially deferred,
  constraint library_blocks_level check ((type = 'heading') = (level is not null) and (level is null or level in (2, 3))),
  constraint library_blocks_ordered check ((type = 'list') = (ordered is not null)),
  constraint library_blocks_image check (type = 'image' or image_id is null)
);

comment on table public.library_blocks is
  'The blocks of each Biblioteca chapter, in order. Written only by the library functions.';

create unique index library_blocks_image_idx on public.library_blocks (image_id) where image_id is not null;
create index library_blocks_search_idx on public.library_blocks using gin (search);

alter table public.library_blocks enable row level security;
revoke all on table public.library_blocks from public, anon, authenticated, service_role;
grant select on table public.library_blocks to service_role;

-- Each reader's place in each text (readings chosen 9). chapter_id and
-- block_id are kept even after their chapter or block is gone.
create table public.library_progress (
  user_id uuid not null
    references auth.users (id) on delete cascade,
  text_id uuid not null
    references public.library_texts (id) on delete cascade,
  chapter_id uuid not null,
  block_id uuid not null,
  percent smallint not null
    constraint library_progress_percent check (percent between 0 and 100),
  updated_at timestamptz not null default date_trunc('milliseconds', now()),
  primary key (user_id, text_id)
);

comment on table public.library_progress is
  'Where each reader stopped in each Biblioteca text. Written only by the library functions.';

create index library_progress_text_idx on public.library_progress (text_id);

alter table public.library_progress enable row level security;
revoke all on table public.library_progress from public, anon, authenticated, service_role;
grant select on table public.library_progress to service_role;

-- Helpers ----------------------------------------------------------------------

-- Whether the account may take this action on the area biblioteca now.
create function public.library_allows(p_user uuid, p_action text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((public.access_decide(p_user, 'biblioteca', p_action) ->> 'allowed')::boolean, false);
$$;

-- Whether the account edits the text: its creator holding create-content,
-- or an admin.
create function public.library_can_edit(p_user uuid, p_text public.library_texts)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.access_holds_admin(p_user)
    or (p_text.created_by = p_user and public.library_allows(p_user, 'create-content'));
$$;

-- Whether the account reads the text whatever its status, every chapter
-- included: whoever edits it, and a holder of moderate (readings chosen 3).
create function public.library_sees_all(p_user uuid, p_text public.library_texts)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.library_can_edit(p_user, p_text) or public.library_allows(p_user, 'moderate');
$$;

-- Whether the text's audience allows the account (readings chosen 3).
create function public.library_audience_allows(p_user uuid, p_text public.library_texts)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row public.account_access;
begin
  if not p_text.audience_limited then
    return true;
  end if;

  if exists (
    select 1
    from public.library_text_audience_roles x
    join public.user_roles u on u.role_id = x.role_id and u.user_id = p_user
    where x.text_id = p_text.id
  ) then
    return true;
  end if;

  if p_text.audience_min_level_id is null then
    return false;
  end if;

  v_row := public.access_account_row(p_user);

  return (select rank from public.access_levels where id = v_row.level_id)
      >= (select rank from public.access_levels where id = p_text.audience_min_level_id)
    and (select rank from public.access_plans where id = v_row.plan_id)
      >= (select rank from public.access_plans where id = p_text.audience_min_plan_id);
end;
$$;

-- Whether the account reads the text now (readings chosen 3).
create function public.library_readable(p_user uuid, p_text public.library_texts)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.library_sees_all(p_user, p_text)
    or (
      p_text.status = 'published'
      and exists (select 1 from public.library_chapters c where c.text_id = p_text.id and c.status = 'published')
      and public.library_allows(p_user, 'view')
      and public.library_audience_allows(p_user, p_text)
    );
$$;

-- The text, if the account reads it, or OGA02: a hidden text reads as one
-- that does not exist. p_lock locks it for a write.
create function public.library_find_text(p_user uuid, p_text uuid, p_lock boolean)
returns public.library_texts
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts;
begin
  if p_lock then
    select * into v_text from public.library_texts where id = p_text for update;
  else
    select * into v_text from public.library_texts where id = p_text;
  end if;

  if not found or not public.library_readable(p_user, v_text) then
    raise exception 'no such text'
      using errcode = 'OGA02';
  end if;

  return v_text;
end;
$$;

-- The text, locked, if the account reads and edits it: OGA02 when it does
-- not read it, OGA01 when it reads it without editing it.
create function public.library_find_own_text(p_user uuid, p_text uuid)
returns public.library_texts
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_text(p_user, p_text, true);
begin
  if not public.library_can_edit(p_user, v_text) then
    raise exception 'the account does not edit this text'
      using errcode = 'OGA01';
  end if;

  return v_text;
end;
$$;

-- A chapter of the text the account opens, or OGA02.
create function public.library_find_chapter(p_user uuid, p_text public.library_texts, p_chapter uuid, p_lock boolean)
returns public.library_chapters
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_chapter public.library_chapters;
begin
  if p_lock then
    select * into v_chapter from public.library_chapters where id = p_chapter and text_id = p_text.id for update;
  else
    select * into v_chapter from public.library_chapters where id = p_chapter and text_id = p_text.id;
  end if;

  if not found or (v_chapter.status <> 'published' and not public.library_sees_all(p_user, p_text)) then
    raise exception 'no such chapter'
      using errcode = 'OGA02';
  end if;

  return v_chapter;
end;
$$;

-- The audience as the contract writes it, or null when it is open.
create function public.library_audience_json(p_text public.library_texts)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_text.audience_limited then
    jsonb_build_object(
      'levelAndPlan',
      case when p_text.audience_min_level_id is null then null else
        jsonb_build_object('minLevelId', p_text.audience_min_level_id, 'minPlanId', p_text.audience_min_plan_id)
      end,
      'roleIds',
      coalesce(
        (select jsonb_agg(x.role_id order by x.role_id::text)
         from public.library_text_audience_roles x
         where x.text_id = p_text.id),
        '[]'::jsonb
      )
    )
  end;
$$;

-- A text summary (contract: Text summary). p_all counts every chapter,
-- otherwise the published ones; p_progress adds the reader's place.
create function public.library_summary_json(p_text public.library_texts, p_user uuid, p_all boolean, p_progress boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with counted as (
    select count(*)::integer as chapters, coalesce(sum(c.word_count), 0)::integer as words
    from public.library_chapters c
    where c.text_id = p_text.id and (p_all or c.status = 'published')
  )
  select jsonb_build_object(
    'id', p_text.id,
    'title', p_text.title,
    'author', p_text.author,
    'topic', p_text.topic,
    'description', p_text.description,
    'cover', jsonb_build_object('color', p_text.cover_color),
    'source', p_text.source,
    'createdBy', jsonb_build_object('nickname', public.discussion_nickname(p_text.created_by)),
    'chapterCount', counted.chapters,
    'readingMinutes', (counted.words + 199) / 200,
    'publishedAt', case when p_text.published_at is null then null else public.access_instant(p_text.published_at) end,
    'updatedAt', public.access_instant(p_text.updated_at)
  )
  || case when p_progress then
    jsonb_build_object(
      'progress',
      (select jsonb_build_object('chapterId', g.chapter_id, 'blockId', g.block_id, 'percent', g.percent)
       from public.library_progress g
       where g.user_id = p_user and g.text_id = p_text.id)
    )
  else '{}'::jsonb end
  from counted;
$$;

-- A text (contract: Text).
create function public.library_text_json(p_text public.library_texts, p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_all boolean := public.library_sees_all(p_user, p_text);
  v_edit boolean := public.library_can_edit(p_user, p_text);
begin
  return public.library_summary_json(p_text, p_user, v_all, true)
    || jsonb_build_object(
      'status', p_text.status,
      'audience', case when v_edit then public.library_audience_json(p_text) end,
      'canEdit', v_edit,
      'canArchive', v_edit or public.library_allows(p_user, 'moderate'),
      'chapters',
      coalesce(
        (select jsonb_agg(
            jsonb_build_object('id', c.id, 'title', c.title, 'status', c.status, 'wordCount', c.word_count)
            order by c.position
          )
         from public.library_chapters c
         where c.text_id = p_text.id and (v_all or c.status = 'published')),
        '[]'::jsonb
      )
    );
end;
$$;

-- A chapter with its blocks (contract: Chapter, Block).
create function public.library_chapter_json(p_chapter public.library_chapters, p_all boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_chapter.id,
    'textId', p_chapter.text_id,
    'title', p_chapter.title,
    'status', p_chapter.status,
    'version', p_chapter.version,
    'blocks',
    coalesce(
      (select jsonb_agg(
          jsonb_build_object(
            'id', b.id,
            'type', b.type,
            'level', b.level,
            'ordered', b.ordered,
            'text', b.body,
            'image', case when b.image_id is null then null else public.diary_image_json(b.image_id) end,
            'emphasis', b.emphasis
          )
          order by b.position
        )
       from public.library_blocks b
       where b.chapter_id = p_chapter.id),
      '[]'::jsonb
    ),
    'previousId',
    (select c.id from public.library_chapters c
     where c.text_id = p_chapter.text_id and c.position < p_chapter.position and (p_all or c.status = 'published')
     order by c.position desc limit 1),
    'nextId',
    (select c.id from public.library_chapters c
     where c.text_id = p_chapter.text_id and c.position > p_chapter.position and (p_all or c.status = 'published')
     order by c.position limit 1),
    'updatedAt', public.access_instant(p_chapter.updated_at)
  );
$$;

-- Writes a text's audience: null opens it; a rule must name a level and a
-- plan that exist, or at least one function, and never the admin role
-- (OGA06).
create function public.library_write_audience(p_text uuid, p_audience jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_level text;
  v_plan text;
  v_roles uuid[];
begin
  delete from public.library_text_audience_roles where text_id = p_text;

  if p_audience is null or jsonb_typeof(p_audience) = 'null' then
    update public.library_texts
    set audience_limited = false, audience_min_level_id = null, audience_min_plan_id = null
    where id = p_text;
    return;
  end if;

  if jsonb_typeof(p_audience) <> 'object'
    or jsonb_typeof(p_audience -> 'roleIds') is distinct from 'array'
    or coalesce(jsonb_typeof(p_audience -> 'levelAndPlan'), 'missing') not in ('null', 'object') then
    raise exception 'the audience is invalid'
      using errcode = 'OGA06';
  end if;

  if jsonb_typeof(p_audience -> 'levelAndPlan') = 'object' then
    v_level := p_audience -> 'levelAndPlan' ->> 'minLevelId';
    v_plan := p_audience -> 'levelAndPlan' ->> 'minPlanId';

    if not exists (select 1 from public.access_levels where id = v_level)
      or not exists (select 1 from public.access_plans where id = v_plan) then
      raise exception 'the audience names no such level or plan'
        using errcode = 'OGA06';
    end if;
  end if;

  select coalesce(array_agg(distinct value::uuid), '{}') into v_roles
  from jsonb_array_elements_text(p_audience -> 'roleIds');

  if cardinality(v_roles) > 50
    or cardinality(v_roles) <> jsonb_array_length(p_audience -> 'roleIds')
    or (v_level is null and cardinality(v_roles) = 0)
    or '00000000-0000-4000-8000-000000000001'::uuid = any (v_roles)
    or (select count(*) from public.roles where id = any (v_roles)) <> cardinality(v_roles) then
    raise exception 'the audience is invalid'
      using errcode = 'OGA06';
  end if;

  update public.library_texts
  set audience_limited = true, audience_min_level_id = v_level, audience_min_plan_id = v_plan
  where id = p_text;

  insert into public.library_text_audience_roles (text_id, role_id)
  select p_text, r from unnest(v_roles) as r;
end;
$$;

-- Marks the text changed now.
create function public.library_touch(p_text uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.library_texts set updated_at = date_trunc('milliseconds', now()) where id = p_text;
$$;

-- Reads

-- GET /library/texts: the published texts the account reads, newest
-- publishedAt first, at most 500 (readings chosen 4).
create function public.library_list_texts(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'texts',
    coalesce(
      (select jsonb_agg(
          public.library_summary_json(t, p_user, public.library_sees_all(p_user, t), true)
          order by t.published_at desc, t.id
        )
       from public.library_texts t
       where t.id in (
         select x.id
         from public.library_texts x
         where x.status = 'published' and public.library_readable(p_user, x)
         order by x.published_at desc, x.id
         limit 500
       )),
      '[]'::jsonb
    )
  );
$$;

-- GET /library/mine: every text the account created, newest updatedAt first;
-- create-content (OGA01).
create function public.library_list_mine(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.library_allows(p_user, 'create-content') then
    raise exception 'the account does not create texts'
      using errcode = 'OGA01';
  end if;

  return jsonb_build_object(
    'texts',
    coalesce(
      (select jsonb_agg(
          public.library_summary_json(t, p_user, true, false) || jsonb_build_object('status', t.status)
          order by t.updated_at desc, t.id
        )
       from public.library_texts t
       where t.created_by = p_user),
      '[]'::jsonb
    )
  );
end;
$$;

-- GET /library/texts/{textId}.
create function public.library_get_text(p_user uuid, p_text uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  return public.library_text_json(public.library_find_text(p_user, p_text, false), p_user);
end;
$$;

-- GET /library/texts/{textId}/chapters/{chapterId}.
create function public.library_get_chapter(p_user uuid, p_text uuid, p_chapter uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_text(p_user, p_text, false);
begin
  return public.library_chapter_json(
    public.library_find_chapter(p_user, v_text, p_chapter, false),
    public.library_sees_all(p_user, v_text)
  );
end;
$$;

-- PUT /library/texts/{textId}/progress: the last place sent, of a chapter
-- the account opens and a block of it (readings chosen 9).
create function public.library_save_progress(p_user uuid, p_text uuid, p_chapter uuid, p_block uuid, p_percent integer)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_text(p_user, p_text, false);
begin
  perform public.library_find_chapter(p_user, v_text, p_chapter, false);

  if not exists (select 1 from public.library_blocks where id = p_block and chapter_id = p_chapter) then
    raise exception 'no such block'
      using errcode = 'OGA02';
  end if;

  if p_percent is null or p_percent not between 0 and 100 then
    raise exception 'the percent is invalid'
      using errcode = 'OGA06';
  end if;

  insert into public.library_progress (user_id, text_id, chapter_id, block_id, percent)
  values (p_user, p_text, p_chapter, p_block, p_percent)
  on conflict (user_id, text_id) do update
  set chapter_id = excluded.chapter_id,
      block_id = excluded.block_id,
      percent = excluded.percent,
      updated_at = excluded.updated_at;

  return 1;
end;
$$;

-- Texts

-- POST /library/texts: a draft with no chapter (readings chosen 5).
create function public.library_create_text(
  p_user uuid,
  p_title text,
  p_author text,
  p_topic text,
  p_description text,
  p_cover text,
  p_source text,
  p_audience jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts;
begin
  if not public.library_allows(p_user, 'create-content') then
    raise exception 'the account does not create texts'
      using errcode = 'OGA01';
  end if;

  perform public.discussion_require_nickname(p_user);

  begin
    insert into public.library_texts (created_by, title, author, topic, description, cover_color, source)
    values (p_user, p_title, p_author, p_topic, p_description, p_cover, p_source)
    returning id into v_text.id;
  exception
    when check_violation or not_null_violation then
      raise exception 'the text is invalid'
        using errcode = 'OGA06';
  end;

  perform public.library_write_audience(v_text.id, p_audience);

  select * into v_text from public.library_texts where id = v_text.id;

  return public.library_text_json(v_text, p_user);
end;
$$;

-- PUT /library/texts/{textId}: its details and audience; the source never
-- changes.
create function public.library_update_text(
  p_user uuid,
  p_text uuid,
  p_title text,
  p_author text,
  p_topic text,
  p_description text,
  p_cover text,
  p_audience jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_own_text(p_user, p_text);
begin
  begin
    update public.library_texts
    set title = p_title,
        author = p_author,
        topic = p_topic,
        description = p_description,
        cover_color = p_cover,
        updated_at = date_trunc('milliseconds', now())
    where id = p_text;
  exception
    when check_violation or not_null_violation then
      raise exception 'the text is invalid'
        using errcode = 'OGA06';
  end;

  perform public.library_write_audience(p_text, p_audience);

  select * into v_text from public.library_texts where id = p_text;

  return public.library_text_json(v_text, p_user);
end;
$$;

-- PUT /library/texts/{textId}/status: its editor sets any status; a holder
-- of moderate who does not edit it only archived (readings chosen 5). The
-- same status changes nothing.
create function public.library_set_text_status(p_user uuid, p_text uuid, p_status text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_text(p_user, p_text, true);
begin
  if p_status is null or p_status not in ('draft', 'published', 'archived') then
    raise exception 'the status is invalid'
      using errcode = 'OGA06';
  end if;

  if not public.library_can_edit(p_user, v_text)
    and not (p_status = 'archived' and public.library_allows(p_user, 'moderate')) then
    raise exception 'the account cannot set this status'
      using errcode = 'OGA01';
  end if;

  if v_text.status <> p_status then
    update public.library_texts
    set status = p_status,
        published_at = case when p_status = 'published' then coalesce(published_at, date_trunc('milliseconds', now())) else published_at end,
        updated_at = date_trunc('milliseconds', now())
    where id = p_text
    returning * into v_text;
  end if;

  return public.library_text_json(v_text, p_user);
end;
$$;

-- PUT /library/texts/{textId}/chapters: every chapter of the text, each
-- once, in the new order (OGA06 otherwise).
create function public.library_order_chapters(p_user uuid, p_text uuid, p_chapters uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_own_text(p_user, p_text);
begin
  if p_chapters is null
    or cardinality(p_chapters) <> (select count(*) from public.library_chapters where text_id = p_text)
    or cardinality(p_chapters) <> (select count(distinct c) from unnest(p_chapters) as c)
    or exists (
      select 1 from unnest(p_chapters) as c
      where not exists (select 1 from public.library_chapters x where x.id = c and x.text_id = p_text)
    ) then
    raise exception 'the order must name every chapter of the text once'
      using errcode = 'OGA06';
  end if;

  update public.library_chapters c
  set position = o.ordinality
  from unnest(p_chapters) with ordinality as o (id, ordinality)
  where c.id = o.id and c.position <> o.ordinality;

  perform public.library_touch(p_text);

  select * into v_text from public.library_texts where id = p_text;

  return public.library_text_json(v_text, p_user);
end;
$$;

-- DELETE /library/texts/{textId}: for good, with its chapters, blocks and
-- every reader's place (readings chosen 8).
create function public.library_delete_text(p_user uuid, p_text uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.library_find_own_text(p_user, p_text);

  delete from public.library_texts where id = p_text;

  return 1;
end;
$$;

-- Chapters

-- POST /library/texts/{textId}/chapters: a draft with no block, last; at
-- most 300 chapters (OGL01).
create function public.library_create_chapter(p_user uuid, p_text uuid, p_title text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_own_text(p_user, p_text);
  v_count integer;
  v_chapter public.library_chapters;
begin
  select count(*) into v_count from public.library_chapters where text_id = p_text;

  if v_count >= 300 then
    raise exception 'the text has 300 chapters'
      using errcode = 'OGL01';
  end if;

  begin
    insert into public.library_chapters (text_id, position, title)
    values (p_text, v_count + 1, p_title)
    returning * into v_chapter;
  exception
    when check_violation or not_null_violation then
      raise exception 'the chapter is invalid'
        using errcode = 'OGA06';
  end;

  perform public.library_touch(p_text);

  return public.library_chapter_json(v_chapter, true);
end;
$$;

-- PUT /library/texts/{textId}/chapters/{chapterId}: the title and every
-- block at once, if p_expected is the chapter's version (OGA05); a block
-- sent with its id keeps it, one with a null id is new, one not sent is
-- deleted (readings chosen 6). The text's limits: 2,000,000 characters and
-- 300 image blocks over all its chapters (OGL01). Every image block is
-- refused (OGD02) until media v1 has the library's use (readings chosen 7).
create function public.library_save_chapter(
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

  if exists (select 1 from jsonb_array_elements(p_blocks) as b (value) where b.value ->> 'type' = 'image') then
    raise exception 'image blocks are not accepted yet'
      using errcode = 'OGD02';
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
        emphasis = b.value -> 'emphasis'
    from jsonb_array_elements(p_blocks) with ordinality as b (value, ordinality)
    where x.chapter_id = p_chapter and x.id::text = b.value ->> 'id';

    insert into public.library_blocks (chapter_id, position, type, level, ordered, body, emphasis)
    select p_chapter, b.ordinality, b.value ->> 'type', (b.value ->> 'level')::smallint,
           (b.value ->> 'ordered')::boolean, b.value ->> 'text', b.value -> 'emphasis'
    from jsonb_array_elements(p_blocks) with ordinality as b (value, ordinality)
    where b.value ->> 'id' is null;

    update public.library_chapters
    set title = p_title,
        version = version + 1,
        char_count = v_chars,
        word_count = v_words,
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

-- PUT /library/texts/{textId}/chapters/{chapterId}/status. The same status
-- changes nothing.
create function public.library_set_chapter_status(p_user uuid, p_text uuid, p_chapter uuid, p_status text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_own_text(p_user, p_text);
  v_chapter public.library_chapters := public.library_find_chapter(p_user, v_text, p_chapter, true);
begin
  if p_status is null or p_status not in ('draft', 'published') then
    raise exception 'the status is invalid'
      using errcode = 'OGA06';
  end if;

  if v_chapter.status <> p_status then
    update public.library_chapters
    set status = p_status, updated_at = date_trunc('milliseconds', now())
    where id = p_chapter
    returning * into v_chapter;

    perform public.library_touch(p_text);
  end if;

  return public.library_chapter_json(v_chapter, true);
end;
$$;

-- DELETE /library/texts/{textId}/chapters/{chapterId}: for good; the order
-- closes the gap (readings chosen 8).
create function public.library_delete_chapter(p_user uuid, p_text uuid, p_chapter uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_own_text(p_user, p_text);
  v_chapter public.library_chapters := public.library_find_chapter(p_user, v_text, p_chapter, true);
begin
  delete from public.library_chapters where id = p_chapter;

  update public.library_chapters
  set position = position - 1
  where text_id = p_text and position > v_chapter.position;

  perform public.library_touch(p_text);

  return 1;
end;
$$;

-- Privileges -------------------------------------------------------------------

revoke all on function public.library_allows(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.library_can_edit(uuid, public.library_texts) from public, anon, authenticated, service_role;
revoke all on function public.library_sees_all(uuid, public.library_texts) from public, anon, authenticated, service_role;
revoke all on function public.library_audience_allows(uuid, public.library_texts) from public, anon, authenticated, service_role;
revoke all on function public.library_readable(uuid, public.library_texts) from public, anon, authenticated, service_role;
revoke all on function public.library_find_text(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.library_find_own_text(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_find_chapter(uuid, public.library_texts, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.library_audience_json(public.library_texts) from public, anon, authenticated, service_role;
revoke all on function public.library_summary_json(public.library_texts, uuid, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function public.library_text_json(public.library_texts, uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_chapter_json(public.library_chapters, boolean) from public, anon, authenticated, service_role;
revoke all on function public.library_write_audience(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.library_touch(uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_list_texts(uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_list_mine(uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_get_text(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_get_chapter(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_save_progress(uuid, uuid, uuid, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.library_create_text(uuid, text, text, text, text, text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.library_update_text(uuid, uuid, text, text, text, text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.library_set_text_status(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.library_order_chapters(uuid, uuid, uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.library_delete_text(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_create_chapter(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.library_save_chapter(uuid, uuid, uuid, text, integer, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.library_set_chapter_status(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.library_delete_chapter(uuid, uuid, uuid) from public, anon, authenticated, service_role;

grant execute on function public.library_list_texts(uuid) to service_role;
grant execute on function public.library_list_mine(uuid) to service_role;
grant execute on function public.library_get_text(uuid, uuid) to service_role;
grant execute on function public.library_get_chapter(uuid, uuid, uuid) to service_role;
grant execute on function public.library_save_progress(uuid, uuid, uuid, uuid, integer) to service_role;
grant execute on function public.library_create_text(uuid, text, text, text, text, text, text, jsonb) to service_role;
grant execute on function public.library_update_text(uuid, uuid, text, text, text, text, text, jsonb) to service_role;
grant execute on function public.library_set_text_status(uuid, uuid, text) to service_role;
grant execute on function public.library_order_chapters(uuid, uuid, uuid[]) to service_role;
grant execute on function public.library_delete_text(uuid, uuid) to service_role;
grant execute on function public.library_create_chapter(uuid, uuid, text) to service_role;
grant execute on function public.library_save_chapter(uuid, uuid, uuid, text, integer, jsonb) to service_role;
grant execute on function public.library_set_chapter_status(uuid, uuid, uuid, text) to service_role;
grant execute on function public.library_delete_chapter(uuid, uuid, uuid) to service_role;

notify pgrst, 'reload schema';
