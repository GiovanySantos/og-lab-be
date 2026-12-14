-- Discussões v1 (og-lab-fe docs/specs/discussions.md, contracts/discussions/v1,
-- og-lab-fe PR #51): the fixed forums and their topics, the discussions and
-- their feeds, each member's reads, the pinned feeds of Início, the reports
-- and the moderation's removals.
--
-- The backend reads and writes these tables only through the SECURITY
-- DEFINER functions below, under the service role; nobody else reaches them.
-- Every member function decides the access again on each call, through
-- access_decide on the forum's page discussoes.<forum> (no cache), whose rule
-- falls back to the area discussoes. Errors use the codes the backend already
-- maps: OGA01 forbidden, OGA02 not-found, OGA05 stale, OGA06 invalid-input,
-- OGD01 nickname-required; and OGQ01 locked, OGQ02 has-replies (the author
-- deletes a discussion others wrote in), OGQ03 pins-full.
--
-- A removal by the moderation deletes nothing: the discussion or message
-- keeps who removed it, when and why (contract, readings chosen 9). An
-- author's delete is final, as in Diários. Instants are kept to the
-- millisecond, as the contract writes them.

-- Forums and topics: fixed, written only by migrations (reading 2). ---------

create table public.discussion_forums (
  id text primary key
    constraint discussion_forums_id_slug check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 40),
  page_id text not null unique
    references public.access_pages (id),
  name text not null
    constraint discussion_forums_name_length check (char_length(name) between 1 and 60),
  description text not null
    constraint discussion_forums_description_length check (char_length(description) <= 300),
  position smallint not null unique
);

comment on table public.discussion_forums is
  'The fixed forums of Discussões, each on its catalogue page. Written only by migrations.';

create table public.discussion_topics (
  forum_id text not null
    references public.discussion_forums (id),
  id text not null
    constraint discussion_topics_id_slug check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 40),
  name text not null
    constraint discussion_topics_name_length check (char_length(name) between 1 and 60),
  position smallint not null,
  primary key (forum_id, id),
  unique (forum_id, position)
);

comment on table public.discussion_topics is
  'The fixed topics of each forum, in order. Written only by migrations.';

insert into public.discussion_forums (id, page_id, name, description, position) values
  ('duvidas', 'discussoes.duvidas', 'Dúvidas', 'Perguntas sobre cultivo, de orgânico a vaporizadores. Procure antes: alguém pode já ter perguntado.', 1),
  ('breeders', 'discussoes.breeders', 'Breeders, chunckers e crossers', 'Cruzamentos, seleção de fenótipos e pólen.', 2);

insert into public.discussion_topics (forum_id, id, name, position) values
  ('duvidas', 'organico', 'Orgânico', 1),
  ('duvidas', 'genetica', 'Genética', 2),
  ('duvidas', 'mineral', 'Mineral', 3),
  ('duvidas', 'espaco-de-cultivo', 'Espaço de cultivo', 4),
  ('duvidas', 'iluminacao', 'Iluminação', 5),
  ('duvidas', 'deficiencias', 'Deficiências', 6),
  ('duvidas', 'pragas', 'Pragas', 7),
  ('duvidas', 'duvidas-juridicas', 'Dúvidas jurídicas', 8),
  ('duvidas', 'diy', 'DIY ideias e projetos', 9),
  ('duvidas', 'extracao', 'Extração', 10),
  ('duvidas', 'secagem-e-cura', 'Secagem e cura', 11),
  ('duvidas', 'vaporizadores', 'Vaporizadores', 12);

alter table public.discussion_forums enable row level security;
alter table public.discussion_topics enable row level security;
revoke all on table public.discussion_forums from public, anon, authenticated, service_role;
grant select on table public.discussion_forums to service_role;
revoke all on table public.discussion_topics from public, anon, authenticated, service_role;
grant select on table public.discussion_topics to service_role;

-- Discussions ----------------------------------------------------------------

create table public.discussions (
  id uuid primary key default gen_random_uuid(),
  forum_id text not null
    references public.discussion_forums (id),
  author_id uuid not null
    references auth.users (id) on delete cascade,
  title text not null
    constraint discussions_title_length check (char_length(title) between 3 and 120),
  -- The title, lower-cased and without accents, written by the backend with
  -- the title (the search folds the query the same way). Never in an answer.
  title_search text not null
    constraint discussions_title_search_length check (char_length(title_search) between 1 and 480),
  status text not null default 'open'
    constraint discussions_status_known check (status in ('open', 'resolved')),
  answer_message_id uuid,
  locked boolean not null default false,
  featured boolean not null default false,
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  -- The last change of the title, topics, status or moderation flags.
  updated_at timestamptz not null default date_trunc('milliseconds', now()),
  -- The newest created_at of its messages that are not removed.
  last_activity_at timestamptz not null default date_trunc('milliseconds', now()),
  removed_at timestamptz,
  removed_by uuid,
  removal_reason text
    constraint discussions_removal_reason_length check (char_length(removal_reason) between 1 and 500),
  constraint discussions_answer_when_resolved check (answer_message_id is null or status = 'resolved'),
  constraint discussions_removal_whole check (
    (removed_at is null) = (removed_by is null) and (removed_at is null) = (removal_reason is null)
  )
);

comment on table public.discussions is
  'The discussions of every forum. Read by the backend under the service role; written only by the discussion functions.';

create index discussions_forum_activity_idx on public.discussions (forum_id, featured desc, last_activity_at desc, id desc)
  where removed_at is null;
create index discussions_activity_idx on public.discussions (last_activity_at desc, id desc) where removed_at is null;
create index discussions_author_idx on public.discussions (author_id);

alter table public.discussions enable row level security;
revoke all on table public.discussions from public, anon, authenticated, service_role;
grant select on table public.discussions to service_role;

-- A discussion's topics, 1 to 3 of its forum's, none after a move.
create table public.discussion_topic_links (
  discussion_id uuid not null
    references public.discussions (id) on delete cascade,
  forum_id text not null,
  topic_id text not null,
  primary key (discussion_id, topic_id),
  foreign key (forum_id, topic_id)
    references public.discussion_topics (forum_id, id)
);

comment on table public.discussion_topic_links is
  'The topics of each discussion. Read by the backend under the service role; written only by the discussion functions.';

create index discussion_topic_links_topic_idx on public.discussion_topic_links (forum_id, topic_id);

alter table public.discussion_topic_links enable row level security;
revoke all on table public.discussion_topic_links from public, anon, authenticated, service_role;
grant select on table public.discussion_topic_links to service_role;

-- A discussion's feed: the opening message first, then the replies. Text
-- only, 1 to 4000 characters.
create table public.discussion_messages (
  id uuid primary key default gen_random_uuid(),
  discussion_id uuid not null
    references public.discussions (id) on delete cascade,
  author_id uuid not null
    references auth.users (id) on delete cascade,
  body text not null
    constraint discussion_messages_body_length check (char_length(body) between 1 and 4000),
  -- The opening message's text folded for the search (reading 3); null on
  -- every reply. Never in an answer.
  body_search text
    constraint discussion_messages_body_search_length check (char_length(body_search) <= 16000),
  is_opening boolean not null default false,
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  edited_at timestamptz,
  removed_at timestamptz,
  removed_by uuid,
  removal_reason text
    constraint discussion_messages_removal_reason_length check (char_length(removal_reason) between 1 and 500),
  -- The feed version at which it was last posted, edited or removed.
  feed_version bigint not null default 0,
  constraint discussion_messages_search_on_opening check ((body_search is null) <> is_opening),
  constraint discussion_messages_removal_whole check (
    (removed_at is null) = (removed_by is null) and (removed_at is null) = (removal_reason is null)
  ),
  constraint discussion_messages_opening_kept check (not (is_opening and removed_at is not null))
);

comment on table public.discussion_messages is
  'The messages of each discussion''s feed. Read by the backend under the service role; written only by the discussion functions.';

create unique index discussion_messages_one_opening_idx on public.discussion_messages (discussion_id) where is_opening;
create index discussion_messages_feed_idx on public.discussion_messages (discussion_id, created_at desc, id desc);
create index discussion_messages_feed_version_idx on public.discussion_messages (discussion_id, feed_version);
create index discussion_messages_author_idx on public.discussion_messages (author_id);

alter table public.discussion_messages enable row level security;
revoke all on table public.discussion_messages from public, anon, authenticated, service_role;
grant select on table public.discussion_messages to service_role;

alter table public.discussions
  add constraint discussions_answer_fk foreign key (answer_message_id)
    references public.discussion_messages (id) on delete set null;

-- When each member last read each discussion (POST .../read), for hasNew.
create table public.discussion_reads (
  user_id uuid not null
    references auth.users (id) on delete cascade,
  discussion_id uuid not null
    references public.discussions (id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (user_id, discussion_id)
);

comment on table public.discussion_reads is
  'When each member last read each discussion. Read by the backend under the service role; written only by the discussion functions.';

create index discussion_reads_discussion_idx on public.discussion_reads (discussion_id);

alter table public.discussion_reads enable row level security;
revoke all on table public.discussion_reads from public, anon, authenticated, service_role;
grant select on table public.discussion_reads to service_role;

-- The pinned feeds of Início, of every kind (reading 8): discussions now,
-- the Comunidade tabs later. At most 10 per member, counted by the
-- functions that pin. No foreign key on the target, which names a row of a
-- table that depends on the kind; the functions that delete or remove a
-- target delete its pins.
create table public.feed_pins (
  user_id uuid not null
    references auth.users (id) on delete cascade,
  kind text not null
    constraint feed_pins_kind_known check (kind in ('discussion', 'community_tab')),
  target_id text not null
    constraint feed_pins_target_length check (char_length(target_id) between 1 and 80),
  pinned_at timestamptz not null default date_trunc('milliseconds', clock_timestamp()),
  primary key (user_id, kind, target_id)
);

comment on table public.feed_pins is
  'Each member''s pinned feeds on Início, at most 10. Read by the backend under the service role; written only by the pin functions.';

create index feed_pins_target_idx on public.feed_pins (kind, target_id);

alter table public.feed_pins enable row level security;
revoke all on table public.feed_pins from public, anon, authenticated, service_role;
grant select on table public.feed_pins to service_role;

-- How a message's open reports were closed. No foreign keys, so the record
-- outlives the message, the discussion and the accounts it names. Written
-- by a removal now, and by the admins' queue in a later phase (reading 12).
create table public.discussion_report_resolutions (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null,
  discussion_id uuid not null,
  author_id uuid not null,
  actor_id uuid not null,
  action text not null
    constraint discussion_report_resolutions_action_known check (
      action in ('ignored', 'message-removed', 'discussion-removed', 'message-deleted', 'author-suspended')
    ),
  reports integer not null
    constraint discussion_report_resolutions_reports_positive check (reports >= 1),
  resolved_at timestamptz not null default now()
);

comment on table public.discussion_report_resolutions is
  'Each closing of a discussion message''s open reports. Read by the backend under the service role; written only by the discussion functions.';

alter table public.discussion_report_resolutions enable row level security;
revoke all on table public.discussion_report_resolutions from public, anon, authenticated, service_role;
grant select on table public.discussion_report_resolutions to service_role;

-- A report has no reason; one per reporter and message (reading 11).
create table public.discussion_reports (
  message_id uuid not null
    references public.discussion_messages (id) on delete cascade,
  reporter_id uuid not null
    references auth.users (id) on delete cascade,
  reported_at timestamptz not null default date_trunc('milliseconds', now()),
  resolution_id uuid
    references public.discussion_report_resolutions (id),
  primary key (message_id, reporter_id)
);

comment on table public.discussion_reports is
  'The members'' reports of discussion messages. Read by the backend under the service role; written only by the discussion functions.';

create index discussion_reports_open_idx on public.discussion_reports (message_id) where resolution_id is null;
create index discussion_reports_reporter_idx on public.discussion_reports (reporter_id);
create index discussion_reports_resolution_idx on public.discussion_reports (resolution_id);

alter table public.discussion_reports enable row level security;
revoke all on table public.discussion_reports from public, anon, authenticated, service_role;
grant select on table public.discussion_reports to service_role;

-- Feed versions, as Diários' (20261212120000): a version per discussion that
-- grows with every message posted, edited, removed or deleted, kept by
-- triggers; a deletion leaves its id for 30 days.
create table public.discussion_feed_heads (
  discussion_id uuid primary key
    references public.discussions (id) on delete cascade,
  version bigint not null
    constraint discussion_feed_heads_version_positive check (version > 0),
  floor bigint not null default 0
    constraint discussion_feed_heads_floor_range check (floor between 0 and version)
);

comment on table public.discussion_feed_heads is
  'Each discussion''s feed version. Read by the backend under the service role; written only by the discussion_messages triggers.';

alter table public.discussion_feed_heads enable row level security;
revoke all on table public.discussion_feed_heads from public, anon, authenticated, service_role;
grant select on table public.discussion_feed_heads to service_role;

create table public.discussion_feed_deletions (
  discussion_id uuid not null
    references public.discussions (id) on delete cascade,
  version bigint not null,
  message_id uuid not null,
  deleted_at timestamptz not null default date_trunc('milliseconds', now()),
  primary key (discussion_id, version)
);

comment on table public.discussion_feed_deletions is
  'The ids of deleted discussion messages, kept 30 days for the feed changes. Read by the backend under the service role; written only by the discussion_messages triggers.';

create index discussion_feed_deletions_age_idx on public.discussion_feed_deletions (discussion_id, deleted_at);

alter table public.discussion_feed_deletions enable row level security;
revoke all on table public.discussion_feed_deletions from public, anon, authenticated, service_role;
grant select on table public.discussion_feed_deletions to service_role;

-- Feed triggers ----------------------------------------------------------------

create function public.discussion_feed_next(p_discussion uuid)
returns bigint
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.discussion_feed_heads as h (discussion_id, version)
  values (p_discussion, 1)
  on conflict (discussion_id) do update set version = h.version + 1
  returning h.version;
$$;

create function public.discussion_feed_stamp()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  new.feed_version := public.discussion_feed_next(new.discussion_id);

  return new;
end;
$$;

create function public.discussion_feed_forget()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_version bigint;
  v_forgotten bigint;
begin
  if not exists (select 1 from public.discussions where id = old.discussion_id) then
    return null;
  end if;

  v_version := public.discussion_feed_next(old.discussion_id);

  insert into public.discussion_feed_deletions (discussion_id, version, message_id)
  values (old.discussion_id, v_version, old.id);

  with forgotten as (
    delete from public.discussion_feed_deletions
    where discussion_id = old.discussion_id and deleted_at < now() - interval '30 days'
    returning version
  )
  select max(version) into v_forgotten from forgotten;

  if v_forgotten is not null then
    update public.discussion_feed_heads
    set floor = greatest(floor, v_forgotten)
    where discussion_id = old.discussion_id;
  end if;

  return null;
end;
$$;

create trigger discussion_messages_feed_posted
  before insert on public.discussion_messages
  for each row execute function public.discussion_feed_stamp();

create trigger discussion_messages_feed_changed
  before update of body, edited_at, removed_at on public.discussion_messages
  for each row
  when (
    old.body is distinct from new.body
    or old.edited_at is distinct from new.edited_at
    or old.removed_at is distinct from new.removed_at
  )
  execute function public.discussion_feed_stamp();

create trigger discussion_messages_feed_deleted
  after delete on public.discussion_messages
  for each row execute function public.discussion_feed_forget();

-- Helpers --------------------------------------------------------------------

-- Whether the account may take this action on the forum's page now.
create function public.discussion_allows(p_user uuid, p_forum text, p_action text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select (public.access_decide(p_user, f.page_id, p_action) ->> 'allowed')::boolean
      from public.discussion_forums f
      where f.id = p_forum
    ),
    false
  );
$$;

create function public.discussion_require(p_user uuid, p_forum text, p_action text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.discussion_allows(p_user, p_forum, p_action) then
    raise exception 'the account cannot take this action on this forum'
      using errcode = 'OGA01';
  end if;
end;
$$;

-- A forum the account may view, or OGA02: a hidden forum reads as one that
-- does not exist.
create function public.discussion_require_forum(p_user uuid, p_forum text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_forum is null or not public.discussion_allows(p_user, p_forum, 'view') then
    raise exception 'no such forum'
      using errcode = 'OGA02';
  end if;
end;
$$;

create function public.discussion_require_nickname(p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles where user_id = p_user and nickname is not null) then
    raise exception 'the account needs a nickname first'
      using errcode = 'OGD01';
  end if;
end;
$$;

create function public.discussion_check_limit(p_limit integer)
returns void
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit not between 1 and 101 then
    raise exception 'the page size is invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

-- The discussion, if not removed and the account may view its forum, or
-- OGA02 (not-found): removed, unknown and hidden read alike.
create function public.discussion_find(p_user uuid, p_discussion uuid)
returns public.discussions
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
begin
  select * into v_discussion from public.discussions where id = p_discussion and removed_at is null;

  if not found or not public.discussion_allows(p_user, v_discussion.forum_id, 'view') then
    raise exception 'no such discussion'
      using errcode = 'OGA02';
  end if;

  return v_discussion;
end;
$$;

-- The same, locked for an update.
create function public.discussion_find_for_update(p_user uuid, p_discussion uuid)
returns public.discussions
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
begin
  perform public.discussion_find(p_user, p_discussion);

  select * into v_discussion from public.discussions where id = p_discussion for update;

  return v_discussion;
end;
$$;

create function public.discussion_find_message(p_discussion uuid, p_message uuid)
returns public.discussion_messages
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_message public.discussion_messages;
begin
  select * into v_message from public.discussion_messages where id = p_message and discussion_id = p_discussion;

  if not found then
    raise exception 'no such message'
      using errcode = 'OGA02';
  end if;

  return v_message;
end;
$$;

-- 1 to 3 distinct topics of the forum, or none in a forum without topics;
-- else OGA06 (reading 5's move aside).
create function public.discussion_check_topics(p_forum text, p_topics text[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_available integer;
begin
  select count(*)::integer into v_available from public.discussion_topics where forum_id = p_forum;

  if p_topics is null
    or array_position(p_topics, null) is not null
    or cardinality(p_topics) <> (select count(distinct t) from unnest(p_topics) t)
    or (v_available = 0 and cardinality(p_topics) <> 0)
    or (v_available > 0 and cardinality(p_topics) not between 1 and 3)
    or exists (
      select 1 from unnest(p_topics) t
      where not exists (select 1 from public.discussion_topics x where x.forum_id = p_forum and x.id = t)
    ) then
    raise exception 'the topics are invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

create function public.discussion_write_topics(p_discussion uuid, p_forum text, p_topics text[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from public.discussion_topic_links where discussion_id = p_discussion;

  insert into public.discussion_topic_links (discussion_id, forum_id, topic_id)
  select p_discussion, p_forum, t from unnest(p_topics) t;
$$;

-- lastActivityAt follows the newest message not removed.
create function public.discussion_touch(p_discussion uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.discussions d
  set last_activity_at = coalesce(
    (select max(m.created_at) from public.discussion_messages m where m.discussion_id = d.id and m.removed_at is null),
    d.created_at
  )
  where d.id = p_discussion;
$$;

-- The next updatedAt: now, and always after the last one.
create function public.discussion_next_updated_at(p_previous timestamptz)
returns timestamptz
language sql
volatile
security definer
set search_path = ''
as $$
  select greatest(date_trunc('milliseconds', now()), p_previous + interval '1 millisecond');
$$;

-- hasNew: a message by someone else, not removed, newer than the reader's
-- last read, or than 7 days ago if never read.
create function public.discussion_has_new(p_discussion uuid, p_reader uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.discussion_messages m
    where m.discussion_id = p_discussion
      and m.removed_at is null
      and m.author_id <> p_reader
      and m.created_at > coalesce(
        (select r.read_at from public.discussion_reads r where r.user_id = p_reader and r.discussion_id = p_discussion),
        now() - interval '7 days'
      )
  );
$$;

create function public.discussion_nickname(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select p.nickname from public.profiles p where p.user_id = p_user;
$$;

-- A discussion as p_reader reads it (the contract's discussion).
create function public.discussion_json(p_discussion public.discussions, p_reader uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_moderate boolean := public.discussion_allows(p_reader, p_discussion.forum_id, 'moderate');
  v_participate boolean := public.discussion_allows(p_reader, p_discussion.forum_id, 'participate');
  v_mine boolean := p_discussion.author_id = p_reader;
begin
  return jsonb_build_object(
    'id', p_discussion.id,
    'forum', (select jsonb_build_object('id', f.id, 'name', f.name) from public.discussion_forums f where f.id = p_discussion.forum_id),
    'topics', coalesce(
      (
        select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) order by t.position)
        from public.discussion_topic_links l
        join public.discussion_topics t on t.forum_id = l.forum_id and t.id = l.topic_id
        where l.discussion_id = p_discussion.id
      ),
      '[]'::jsonb
    ),
    'title', p_discussion.title,
    'author', jsonb_build_object('nickname', public.discussion_nickname(p_discussion.author_id)),
    'status', p_discussion.status,
    'locked', p_discussion.locked,
    'featured', p_discussion.featured,
    'answerMessageId', p_discussion.answer_message_id,
    'replyCount', (
      select count(*)
      from public.discussion_messages m
      where m.discussion_id = p_discussion.id and not m.is_opening and m.removed_at is null
    ),
    'createdAt', public.access_instant(p_discussion.created_at),
    'lastActivityAt', public.access_instant(p_discussion.last_activity_at),
    'updatedAt', public.access_instant(p_discussion.updated_at),
    'pinned', exists (
      select 1 from public.feed_pins x
      where x.user_id = p_reader and x.kind = 'discussion' and x.target_id = p_discussion.id::text
    ),
    'hasNew', public.discussion_has_new(p_discussion.id, p_reader),
    'can', jsonb_build_object(
      'edit', v_mine or v_moderate,
      'delete', v_mine and not exists (
        select 1 from public.discussion_messages m
        where m.discussion_id = p_discussion.id and m.author_id <> p_discussion.author_id
      ),
      'resolve', v_mine or v_moderate,
      'reply', v_moderate or (v_participate and not p_discussion.locked),
      'moderate', v_moderate
    )
  );
end;
$$;

-- A message as p_reader reads it; p_participate and p_moderate are the
-- reader's actions on the discussion's forum now.
create function public.discussion_message_json(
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

-- Closes a message's open reports with a resolution by p_actor; nothing
-- when it has none.
-- A moderation reason: 1 to 500 characters, else OGA06 (the backend checks
-- the rest of its form).
create function public.discussion_check_reason(p_reason text)
returns void
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if p_reason is null or char_length(p_reason) not between 1 and 500 then
    raise exception 'the reason is invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

create function public.discussion_close_reports(p_actor uuid, p_message uuid, p_action text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.discussion_messages;
  v_count integer;
  v_resolution uuid;
begin
  select count(*)::integer into v_count
  from (
    select 1 from public.discussion_reports
    where message_id = p_message and resolution_id is null
    for update
  ) open_reports;

  if v_count = 0 then
    return;
  end if;

  select * into v_message from public.discussion_messages where id = p_message;

  insert into public.discussion_report_resolutions (message_id, discussion_id, author_id, actor_id, action, reports)
  values (v_message.id, v_message.discussion_id, v_message.author_id, p_actor, p_action, v_count)
  returning id into v_resolution;

  update public.discussion_reports
  set resolution_id = v_resolution
  where message_id = p_message and resolution_id is null;
end;
$$;

-- A forum as p_reader reads it: its topics, counts, latest activity and
-- news, over the discussions not removed.
create function public.discussion_forum_json(p_forum public.discussion_forums, p_reader uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with live as (
    select d.id, d.last_activity_at, public.discussion_has_new(d.id, p_reader) as has_new
    from public.discussions d
    where d.forum_id = p_forum.id and d.removed_at is null
  )
  select jsonb_build_object(
    'id', p_forum.id,
    'name', p_forum.name,
    'description', p_forum.description,
    'topics', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', t.id,
            'name', t.name,
            'discussionCount', (
              select count(*) from live join public.discussion_topic_links l on l.discussion_id = live.id
              where l.topic_id = t.id and l.forum_id = t.forum_id
            ),
            'hasNew', exists (
              select 1 from live join public.discussion_topic_links l on l.discussion_id = live.id
              where l.topic_id = t.id and l.forum_id = t.forum_id and live.has_new
            )
          )
          order by t.position
        )
        from public.discussion_topics t
        where t.forum_id = p_forum.id
      ),
      '[]'::jsonb
    ),
    'discussionCount', (select count(*) from live),
    'lastActivityAt', (select public.access_instant(max(live.last_activity_at)) from live),
    'hasNew', exists (select 1 from live where live.has_new),
    'canCreate', public.discussion_allows(p_reader, p_forum.id, 'create-space')
  );
$$;

-- Members --------------------------------------------------------------------

-- GET /discussions/forums: the forums p_user may view, in order (reading 2).
create function public.discussion_list_forums(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'forums',
    coalesce(
      (
        select jsonb_agg(public.discussion_forum_json(f, p_user) order by f.position)
        from public.discussion_forums f
        where public.discussion_allows(p_user, f.id, 'view')
      ),
      '[]'::jsonb
    )
  );
$$;

-- GET /discussions (reading 3): the discussions of p_forum, or of every forum
-- p_user may view; p_topic within p_forum; p_filter all, unanswered,
-- resolved or mine; p_query already folded by the backend. Ordered by rank
-- (1 for a featured discussion when a forum is named, else 0), then last
-- activity, newest first, then id, after the cursor (p_after_rank,
-- p_after_at, p_after_id). p_limit is a page plus one.
create function public.discussion_list(
  p_user uuid,
  p_forum text,
  p_topic text,
  p_filter text,
  p_query text,
  p_after_rank smallint,
  p_after_at timestamptz,
  p_after_id uuid,
  p_limit integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.discussion_check_limit(p_limit);

  if p_query is null
    or p_filter is null
    or p_filter not in ('all', 'unanswered', 'resolved', 'mine')
    or (p_topic is not null and p_forum is null)
    or (p_after_at is null) <> (p_after_id is null)
    or (p_after_at is null) <> (p_after_rank is null)
    or p_after_rank not in (0, 1) then
    raise exception 'the list request is invalid'
      using errcode = 'OGA06';
  end if;

  if p_forum is not null then
    perform public.discussion_require_forum(p_user, p_forum);

    if p_topic is not null and not exists (
      select 1 from public.discussion_topics where forum_id = p_forum and id = p_topic
    ) then
      raise exception 'no such topic'
        using errcode = 'OGA02';
    end if;
  end if;

  return jsonb_build_object(
    'discussions',
    coalesce(
      (
        select jsonb_agg(public.discussion_json(page.d, p_user) order by page.rank desc, (page.d).last_activity_at desc, (page.d).id desc)
        from (
          select d, case when p_forum is not null and d.featured then 1 else 0 end as rank
          from public.discussions d
          left join public.profiles a on a.user_id = d.author_id
          where d.removed_at is null
            and (p_forum is null or d.forum_id = p_forum)
            and (p_forum is not null or public.discussion_allows(p_user, d.forum_id, 'view'))
            and (p_topic is null or exists (
              select 1 from public.discussion_topic_links l where l.discussion_id = d.id and l.topic_id = p_topic
            ))
            and (
              p_filter = 'all'
              or (p_filter = 'unanswered' and not exists (
                select 1 from public.discussion_messages m
                where m.discussion_id = d.id and not m.is_opening and m.removed_at is null
              ))
              or (p_filter = 'resolved' and d.status = 'resolved')
              or (p_filter = 'mine' and d.author_id = p_user)
            )
            and (
              p_query = ''
              or strpos(d.title_search, p_query) > 0
              or strpos(coalesce(a.nickname, ''), p_query) > 0
              or exists (
                select 1 from public.discussion_messages o
                where o.discussion_id = d.id and o.is_opening and strpos(o.body_search, p_query) > 0
              )
            )
            and (
              p_after_at is null
              or (case when p_forum is not null and d.featured then 1 else 0 end, d.last_activity_at, d.id)
                < (p_after_rank, p_after_at, p_after_id)
            )
          order by rank desc, d.last_activity_at desc, d.id desc
          limit p_limit
        ) page
      ),
      '[]'::jsonb
    )
  );
end;
$$;

-- POST /discussions: create-space on the forum; the opening message with it.
create function public.discussion_create(
  p_user uuid,
  p_forum text,
  p_topics text[],
  p_title text,
  p_title_search text,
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
begin
  perform public.discussion_require_forum(p_user, p_forum);
  perform public.discussion_check_topics(p_forum, p_topics);
  perform public.discussion_require(p_user, p_forum, 'create-space');
  perform public.discussion_require_nickname(p_user);

  insert into public.discussions (forum_id, author_id, title, title_search)
  values (p_forum, p_user, p_title, p_title_search)
  returning * into v_discussion;

  perform public.discussion_write_topics(v_discussion.id, p_forum, p_topics);

  insert into public.discussion_messages (discussion_id, author_id, body, body_search, is_opening, created_at)
  values (v_discussion.id, p_user, p_text, p_text_search, true, v_discussion.created_at);

  insert into public.discussion_reads (user_id, discussion_id) values (p_user, v_discussion.id);

  return public.discussion_json(v_discussion, p_user);
end;
$$;

create function public.discussion_get(p_user uuid, p_discussion uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return public.discussion_json(public.discussion_find(p_user, p_discussion), p_user);
end;
$$;

-- PUT /discussions/{id}: the author or a holder of moderate; p_expected is
-- the updatedAt read (reading 5).
create function public.discussion_update(
  p_user uuid,
  p_discussion uuid,
  p_title text,
  p_title_search text,
  p_topics text[],
  p_expected timestamptz
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
  v_current text[];
begin
  v_discussion := public.discussion_find_for_update(p_user, p_discussion);
  perform public.discussion_check_topics(v_discussion.forum_id, p_topics);

  if v_discussion.author_id <> p_user and not public.discussion_allows(p_user, v_discussion.forum_id, 'moderate') then
    raise exception 'only the author or the moderation edits a discussion'
      using errcode = 'OGA01';
  end if;

  if p_expected is distinct from v_discussion.updated_at then
    raise exception 'the discussion changed since it was read'
      using errcode = 'OGA05';
  end if;

  select coalesce(array_agg(l.topic_id order by l.topic_id), array[]::text[]) into v_current
  from public.discussion_topic_links l where l.discussion_id = p_discussion;

  if v_discussion.title = p_title
    and v_current = (select coalesce(array_agg(t order by t), array[]::text[]) from unnest(p_topics) t) then
    return public.discussion_json(v_discussion, p_user);
  end if;

  update public.discussions
  set title = p_title,
    title_search = p_title_search,
    updated_at = public.discussion_next_updated_at(updated_at)
  where id = p_discussion
  returning * into v_discussion;

  perform public.discussion_write_topics(p_discussion, v_discussion.forum_id, p_topics);

  return public.discussion_json(v_discussion, p_user);
end;
$$;

-- DELETE /discussions/{id}: the author, while no one else wrote in it
-- (reading 9); everything goes with it.
create function public.discussion_delete(p_user uuid, p_discussion uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
begin
  v_discussion := public.discussion_find_for_update(p_user, p_discussion);

  if v_discussion.author_id <> p_user then
    raise exception 'only the author deletes a discussion'
      using errcode = 'OGA01';
  end if;

  if exists (
    select 1 from public.discussion_messages
    where discussion_id = p_discussion and author_id <> v_discussion.author_id
  ) then
    raise exception 'others wrote in this discussion'
      using errcode = 'OGQ02';
  end if;

  delete from public.feed_pins where kind = 'discussion' and target_id = p_discussion::text;
  delete from public.discussions where id = p_discussion;

  return 1;
end;
$$;

-- PUT /discussions/{id}/status (reading 7).
create function public.discussion_set_status(p_user uuid, p_discussion uuid, p_status text, p_answer uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
begin
  v_discussion := public.discussion_find_for_update(p_user, p_discussion);

  if p_status is null
    or p_status not in ('open', 'resolved')
    or (p_status = 'open' and p_answer is not null)
    or (p_answer is not null and not exists (
      select 1 from public.discussion_messages m
      where m.id = p_answer and m.discussion_id = p_discussion and not m.is_opening and m.removed_at is null
    )) then
    raise exception 'the status is invalid'
      using errcode = 'OGA06';
  end if;

  if v_discussion.author_id <> p_user and not public.discussion_allows(p_user, v_discussion.forum_id, 'moderate') then
    raise exception 'only the author or the moderation resolves a discussion'
      using errcode = 'OGA01';
  end if;

  if v_discussion.status = p_status and v_discussion.answer_message_id is not distinct from p_answer then
    return public.discussion_json(v_discussion, p_user);
  end if;

  update public.discussions
  set status = p_status,
    answer_message_id = p_answer,
    updated_at = public.discussion_next_updated_at(updated_at)
  where id = p_discussion
  returning * into v_discussion;

  return public.discussion_json(v_discussion, p_user);
end;
$$;

-- PUT /discussions/{id}/moderation (reading 10): moderate on the forum, and
-- on p_forum when it moves; each change writes an audit row.
create function public.discussion_moderate(
  p_user uuid,
  p_discussion uuid,
  p_locked boolean,
  p_featured boolean,
  p_forum text,
  p_expected timestamptz
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
  v_moved boolean;
begin
  v_discussion := public.discussion_find_for_update(p_user, p_discussion);

  if p_locked is null or p_featured is null then
    raise exception 'the moderation is invalid'
      using errcode = 'OGA06';
  end if;

  perform public.discussion_require_forum(p_user, p_forum);
  perform public.discussion_require(p_user, v_discussion.forum_id, 'moderate');
  perform public.discussion_require(p_user, p_forum, 'moderate');

  if p_expected is distinct from v_discussion.updated_at then
    raise exception 'the discussion changed since it was read'
      using errcode = 'OGA05';
  end if;

  v_moved := p_forum <> v_discussion.forum_id;

  if not v_moved and p_locked = v_discussion.locked and p_featured = v_discussion.featured then
    return public.discussion_json(v_discussion, p_user);
  end if;

  if p_locked <> v_discussion.locked then
    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (
      p_user,
      case when p_locked then 'discussion_locked' else 'discussion_unlocked' end,
      v_discussion.author_id,
      jsonb_build_object('discussionId', p_discussion)
    );
  end if;

  if p_featured <> v_discussion.featured then
    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (
      p_user,
      case when p_featured then 'discussion_featured' else 'discussion_unfeatured' end,
      v_discussion.author_id,
      jsonb_build_object('discussionId', p_discussion)
    );
  end if;

  if v_moved then
    delete from public.discussion_topic_links where discussion_id = p_discussion;

    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (
      p_user,
      'discussion_moved',
      v_discussion.author_id,
      jsonb_build_object('discussionId', p_discussion, 'from', v_discussion.forum_id, 'to', p_forum)
    );
  end if;

  update public.discussions
  set locked = p_locked,
    featured = p_featured,
    forum_id = p_forum,
    updated_at = public.discussion_next_updated_at(updated_at)
  where id = p_discussion
  returning * into v_discussion;

  return public.discussion_json(v_discussion, p_user);
end;
$$;

-- POST /discussions/{id}/removal (reading 9): moderate; nothing is deleted.
create function public.discussion_remove(p_user uuid, p_discussion uuid, p_reason text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
  v_message uuid;
begin
  v_discussion := public.discussion_find_for_update(p_user, p_discussion);
  perform public.discussion_check_reason(p_reason);
  perform public.discussion_require(p_user, v_discussion.forum_id, 'moderate');

  update public.discussions
  set removed_at = date_trunc('milliseconds', now()),
    removed_by = p_user,
    removal_reason = p_reason
  where id = p_discussion;

  for v_message in select id from public.discussion_messages where discussion_id = p_discussion loop
    perform public.discussion_close_reports(p_user, v_message, 'discussion-removed');
  end loop;

  delete from public.feed_pins where kind = 'discussion' and target_id = p_discussion::text;

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_user,
    'discussion_removed',
    v_discussion.author_id,
    jsonb_build_object('discussionId', p_discussion, 'title', v_discussion.title, 'reason', p_reason)
  );

  return 1;
end;
$$;

-- GET /discussions/pinned: the reader's pinned discussions it may still
-- view, the most recently pinned first (reading 8).
create function public.discussion_get_pinned(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'discussions',
    coalesce(
      (
        select jsonb_agg(public.discussion_json(d, p_user) order by x.pinned_at desc, d.id)
        from public.feed_pins x
        join public.discussions d on d.id::text = x.target_id
        where x.user_id = p_user
          and x.kind = 'discussion'
          and d.removed_at is null
          and public.discussion_allows(p_user, d.forum_id, 'view')
      ),
      '[]'::jsonb
    )
  );
$$;

-- PUT /discussions/{id}/pin: at most 10 pinned feeds of every kind (OGQ03).
create function public.discussion_set_pin(p_user uuid, p_discussion uuid, p_pinned boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
begin
  v_discussion := public.discussion_find(p_user, p_discussion);

  if p_pinned is null then
    raise exception 'the pin is invalid'
      using errcode = 'OGA06';
  end if;

  -- One member's pins are counted and written one request at a time.
  perform pg_advisory_xact_lock(hashtextextended('feed_pins:' || p_user::text, 0));

  if not p_pinned then
    delete from public.feed_pins where user_id = p_user and kind = 'discussion' and target_id = p_discussion::text;
  elsif not exists (
    select 1 from public.feed_pins where user_id = p_user and kind = 'discussion' and target_id = p_discussion::text
  ) then
    if (select count(*) from public.feed_pins where user_id = p_user) >= 10 then
      raise exception 'too many pinned feeds'
        using errcode = 'OGQ03';
    end if;

    insert into public.feed_pins (user_id, kind, target_id) values (p_user, 'discussion', p_discussion::text);
  end if;

  return public.discussion_json(v_discussion, p_user);
end;
$$;

create function public.discussion_mark_read(p_user uuid, p_discussion uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.discussion_find(p_user, p_discussion);

  insert into public.discussion_reads (user_id, discussion_id, read_at) values (p_user, p_discussion, now())
  on conflict (user_id, discussion_id) do update set read_at = excluded.read_at;

  return 1;
end;
$$;

-- GET /discussions/{id}/messages: newest first, before the cursor; the
-- backend turns the page oldest first (reading 4).
create function public.discussion_list_messages(
  p_user uuid,
  p_discussion uuid,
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
declare
  v_discussion public.discussions;
  v_participate boolean;
  v_moderate boolean;
begin
  perform public.discussion_check_limit(p_limit);

  if (p_before_at is null) <> (p_before_id is null) then
    raise exception 'the cursor is invalid'
      using errcode = 'OGA06';
  end if;

  v_discussion := public.discussion_find(p_user, p_discussion);
  v_participate := public.discussion_allows(p_user, v_discussion.forum_id, 'participate');
  v_moderate := public.discussion_allows(p_user, v_discussion.forum_id, 'moderate');

  return jsonb_build_object(
    'messages',
    coalesce(
      (
        select jsonb_agg(
          public.discussion_message_json(page, p_user, v_discussion.locked, v_participate, v_moderate)
          order by page.created_at desc, page.id desc
        )
        from public.discussion_messages page
        where page.id in (
          select m.id
          from public.discussion_messages m
          where m.discussion_id = p_discussion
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

-- GET /discussions/{id}/changes, as Diários' (reading 4).
create function public.discussion_feed_changes(p_user uuid, p_discussion uuid, p_since bigint, p_limit integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
  v_participate boolean;
  v_moderate boolean;
  v_version bigint;
  v_floor bigint;
begin
  perform public.discussion_check_limit(p_limit);

  if p_since < 0 then
    raise exception 'the feed version is invalid'
      using errcode = 'OGA06';
  end if;

  v_discussion := public.discussion_find(p_user, p_discussion);
  v_participate := public.discussion_allows(p_user, v_discussion.forum_id, 'participate');
  v_moderate := public.discussion_allows(p_user, v_discussion.forum_id, 'moderate');

  select coalesce(max(h.version), 0), coalesce(max(h.floor), 0) into v_version, v_floor
  from public.discussion_feed_heads h where h.discussion_id = p_discussion;

  if p_since is null then
    return public.diary_feed_body(v_version, false, null, null);
  end if;

  if p_since < v_floor
    or p_since > v_version
    or (
      (select count(*) from (
        select 1 from public.discussion_messages m
        where m.discussion_id = p_discussion and m.feed_version > p_since
        limit p_limit + 1
      ) changed)
      + (select count(*) from (
        select 1 from public.discussion_feed_deletions x
        where x.discussion_id = p_discussion and x.version > p_since
        limit p_limit + 1
      ) deleted)
    ) > p_limit then
    return public.diary_feed_body(v_version, true, null, null);
  end if;

  return public.diary_feed_body(
    v_version,
    false,
    (
      select jsonb_agg(
        public.discussion_message_json(m, p_user, v_discussion.locked, v_participate, v_moderate)
        order by m.created_at, m.id
      )
      from public.discussion_messages m
      where m.discussion_id = p_discussion and m.feed_version > p_since
    ),
    (
      select coalesce(array_agg(x.message_id order by x.version), array[]::uuid[])
      from public.discussion_feed_deletions x
      where x.discussion_id = p_discussion and x.version > p_since
    )
  );
end;
$$;

-- POST /discussions/{id}/messages: participate, not locked; moderate passes
-- a lock (reading 6).
create function public.discussion_post_message(p_user uuid, p_discussion uuid, p_text text)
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

  insert into public.discussion_messages (discussion_id, author_id, body)
  values (p_discussion, p_user, p_text)
  returning * into v_message;

  update public.discussions
  set last_activity_at = greatest(last_activity_at, v_message.created_at)
  where id = p_discussion;

  return public.discussion_message_json(v_message, p_user, v_discussion.locked, v_participate, v_moderate);
end;
$$;

-- PUT /discussions/{id}/messages/{messageId}: the author, not locked, not
-- removed. p_text_search is the text folded, kept for an opening message.
create function public.discussion_edit_message(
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
begin
  v_discussion := public.discussion_find(p_user, p_discussion);
  perform public.discussion_find_message(p_discussion, p_message);

  select * into v_message from public.discussion_messages where id = p_message for update;

  if v_message.author_id <> p_user or v_message.removed_at is not null then
    raise exception 'only the author edits a message'
      using errcode = 'OGA01';
  end if;

  if v_discussion.locked then
    raise exception 'the discussion is locked'
      using errcode = 'OGQ01';
  end if;

  if v_message.body <> p_text then
    update public.discussion_messages
    set body = p_text,
      body_search = case when is_opening then p_text_search end,
      edited_at = date_trunc('milliseconds', now())
    where id = p_message
    returning * into v_message;
  end if;

  return public.discussion_message_json(
    v_message,
    p_user,
    v_discussion.locked,
    public.discussion_allows(p_user, v_discussion.forum_id, 'participate'),
    public.discussion_allows(p_user, v_discussion.forum_id, 'moderate')
  );
end;
$$;

-- DELETE /discussions/{id}/messages/{messageId}: the author, never the
-- opening message; final, and its open reports go with it.
create function public.discussion_delete_message(p_user uuid, p_discussion uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.discussion_messages;
begin
  perform public.discussion_find_for_update(p_user, p_discussion);
  v_message := public.discussion_find_message(p_discussion, p_message);

  if v_message.author_id <> p_user or v_message.is_opening or v_message.removed_at is not null then
    raise exception 'only the author deletes a reply'
      using errcode = 'OGA01';
  end if;

  delete from public.discussion_messages where id = p_message;
  perform public.discussion_touch(p_discussion);

  return 1;
end;
$$;

-- POST /discussions/{id}/messages/{messageId}/removal: moderate, never the
-- opening message; the message stays, removed, its reports close and an
-- answer it was is cleared.
create function public.discussion_remove_message(p_user uuid, p_discussion uuid, p_message uuid, p_reason text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
  v_message public.discussion_messages;
begin
  v_discussion := public.discussion_find_for_update(p_user, p_discussion);
  v_message := public.discussion_find_message(p_discussion, p_message);
  perform public.discussion_check_reason(p_reason);
  perform public.discussion_require(p_user, v_discussion.forum_id, 'moderate');

  if v_message.is_opening or v_message.removed_at is not null then
    raise exception 'this message cannot be removed'
      using errcode = 'OGA01';
  end if;

  update public.discussion_messages
  set removed_at = date_trunc('milliseconds', now()),
    removed_by = p_user,
    removal_reason = p_reason
  where id = p_message;

  perform public.discussion_close_reports(p_user, p_message, 'message-removed');

  update public.discussions set answer_message_id = null where id = p_discussion and answer_message_id = p_message;
  perform public.discussion_touch(p_discussion);

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_user,
    'discussion_message_removed',
    v_message.author_id,
    jsonb_build_object('discussionId', p_discussion, 'messageId', p_message, 'reason', p_reason)
  );

  return 1;
end;
$$;

-- POST .../reports: participate, not the author, not removed; a repeat
-- changes nothing (reading 11).
create function public.discussion_report_message(p_user uuid, p_discussion uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_discussion public.discussions;
  v_message public.discussion_messages;
begin
  v_discussion := public.discussion_find(p_user, p_discussion);
  v_message := public.discussion_find_message(p_discussion, p_message);
  perform public.discussion_require(p_user, v_discussion.forum_id, 'participate');

  if v_message.author_id = p_user or v_message.removed_at is not null then
    raise exception 'this message cannot be reported'
      using errcode = 'OGA01';
  end if;

  insert into public.discussion_reports (message_id, reporter_id) values (p_message, p_user)
  on conflict (message_id, reporter_id) do nothing;

  return 1;
end;
$$;

revoke all on function public.discussion_feed_next(uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_feed_stamp() from public, anon, authenticated, service_role;
revoke all on function public.discussion_feed_forget() from public, anon, authenticated, service_role;
revoke all on function public.discussion_allows(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.discussion_require(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.discussion_require_forum(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.discussion_require_nickname(uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_check_limit(integer) from public, anon, authenticated, service_role;
revoke all on function public.discussion_find(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_find_for_update(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_find_message(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_check_topics(text, text[]) from public, anon, authenticated, service_role;
revoke all on function public.discussion_write_topics(uuid, text, text[]) from public, anon, authenticated, service_role;
revoke all on function public.discussion_touch(uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_next_updated_at(timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.discussion_has_new(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_nickname(uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_json(public.discussions, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_message_json(public.discussion_messages, uuid, boolean, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function public.discussion_check_reason(text) from public, anon, authenticated, service_role;
revoke all on function public.discussion_close_reports(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.discussion_forum_json(public.discussion_forums, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_list_forums(uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_list(uuid, text, text, text, text, smallint, timestamptz, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.discussion_create(uuid, text, text[], text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.discussion_get(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_update(uuid, uuid, text, text, text[], timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.discussion_delete(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_set_status(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_moderate(uuid, uuid, boolean, boolean, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.discussion_remove(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.discussion_get_pinned(uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_set_pin(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.discussion_mark_read(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_list_messages(uuid, uuid, timestamptz, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.discussion_feed_changes(uuid, uuid, bigint, integer) from public, anon, authenticated, service_role;
revoke all on function public.discussion_post_message(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.discussion_edit_message(uuid, uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.discussion_delete_message(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_remove_message(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.discussion_report_message(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.discussion_list_forums(uuid) to service_role;
grant execute on function public.discussion_list(uuid, text, text, text, text, smallint, timestamptz, uuid, integer) to service_role;
grant execute on function public.discussion_create(uuid, text, text[], text, text, text, text) to service_role;
grant execute on function public.discussion_get(uuid, uuid) to service_role;
grant execute on function public.discussion_update(uuid, uuid, text, text, text[], timestamptz) to service_role;
grant execute on function public.discussion_delete(uuid, uuid) to service_role;
grant execute on function public.discussion_set_status(uuid, uuid, text, uuid) to service_role;
grant execute on function public.discussion_moderate(uuid, uuid, boolean, boolean, text, timestamptz) to service_role;
grant execute on function public.discussion_remove(uuid, uuid, text) to service_role;
grant execute on function public.discussion_get_pinned(uuid) to service_role;
grant execute on function public.discussion_set_pin(uuid, uuid, boolean) to service_role;
grant execute on function public.discussion_mark_read(uuid, uuid) to service_role;
grant execute on function public.discussion_list_messages(uuid, uuid, timestamptz, uuid, integer) to service_role;
grant execute on function public.discussion_feed_changes(uuid, uuid, bigint, integer) to service_role;
grant execute on function public.discussion_post_message(uuid, uuid, text) to service_role;
grant execute on function public.discussion_edit_message(uuid, uuid, uuid, text, text) to service_role;
grant execute on function public.discussion_delete_message(uuid, uuid, uuid) to service_role;
grant execute on function public.discussion_remove_message(uuid, uuid, uuid, text) to service_role;
grant execute on function public.discussion_report_message(uuid, uuid, uuid) to service_role;

notify pgrst, 'reload schema';
