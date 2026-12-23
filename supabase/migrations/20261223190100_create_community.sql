-- Comunidade v1 (og-lab-fe docs/specs/community.md, contracts/community/v1,
-- og-lab-fe ceb98ab): the fixed groups and tabs, each tab's continuous feed,
-- each member's reads, the tabs pinned on Início, the reports and the
-- moderation's removals. A tab is a Discord text channel: one feed with no
-- title per message, created by the team alone, never finished. The feed
-- works as the discussions' one does (20261214120100, 20261223150007),
-- images included.
--
-- The backend reads and writes these tables only through the SECURITY
-- DEFINER functions below, under the service role; nobody else reaches them.
-- Every member function decides the access again on each call, through
-- access_decide on the tab's page comunidade.<tab> (no cache), whose rule
-- falls back to the area comunidade. Errors use the codes the backend already
-- maps: OGA01 forbidden, OGA02 not-found, OGA06 invalid-input, OGD01
-- nickname-required, OGD02 image-unusable, OGD03 invalid-input (an empty
-- text without an image) and OGQ03 pins-full.
--
-- A removal by the moderation deletes nothing but the image: the message
-- keeps who removed it, when and why (contract, readings chosen 6). An
-- author's delete is final. Instants are kept to the millisecond, as the
-- contract writes them.
--
-- The admins' report queue (GET /admin/reports and its ignore,
-- delete-message and suspend) holds the reported community messages (diaries
-- v1, readings chosen 20), and media_image_readable decides who reads a
-- community message's image (readings chosen 8).
--
-- Additive (expand): new tables and functions; report_admin_entries,
-- report_admin_ignore, report_admin_delete_message, report_admin_suspend and
-- media_image_readable are replaced with their signatures, each gaining a
-- community branch the Worker before this one never meets, since no
-- community message exists until this one serves the routes, and
-- media_image_readable also keeping dev's rule that an account reads its own
-- attached images (20261223150600).

-- Groups and tabs: fixed, written only by migrations (reading 2). ----------

create table public.community_groups (
  id text primary key
    constraint community_groups_id_slug check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 40),
  name text not null
    constraint community_groups_name_length check (char_length(name) between 1 and 60),
  position smallint not null unique
);

comment on table public.community_groups is
  'The fixed groups of Comunidade''s tabs, in order. Written only by migrations.';

create table public.community_tabs (
  id text primary key
    constraint community_tabs_id_slug check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) <= 40),
  page_id text not null unique
    references public.access_pages (id),
  group_id text not null
    references public.community_groups (id),
  name text not null
    constraint community_tabs_name_length check (char_length(name) between 1 and 60),
  description text not null
    constraint community_tabs_description_length check (char_length(description) <= 300),
  position smallint not null unique,
  constraint community_tabs_page_named check (page_id = 'comunidade.' || id)
);

comment on table public.community_tabs is
  'The fixed tabs of Comunidade, each on its catalogue page comunidade.<id>. Written only by migrations.';

insert into public.community_groups (id, name, position) values
  ('comunidade-og', 'Comunidade OG', 1),
  ('boteco', 'Boteco do OG', 2),
  ('ti', 'Grupo da T.I.', 3);

insert into public.community_tabs (id, page_id, group_id, name, description, position) values
  ('apresente-se', 'comunidade.apresente-se', 'comunidade-og', 'Apresente-se', 'Chegou agora? Conte quem é, de onde fala e o que cultiva.', 1),
  ('mural', 'comunidade.mural', 'comunidade-og', 'Mural de recados', 'Recados rápidos entre membros.', 2),
  ('ideias', 'comunidade.ideias', 'comunidade-og', 'Ideias e sugestões', 'O que você mudaria no OG Lab.', 3),
  ('pra-live', 'comunidade.pra-live', 'comunidade-og', 'Pra live', 'Perguntas e temas para as próximas lives.', 4),
  ('encontros', 'comunidade.encontros', 'comunidade-og', 'Encontros e eventos', 'Encontros regionais, feiras e o que rolou neles.', 5),
  ('profissionais', 'comunidade.profissionais', 'comunidade-og', 'Profissionais do HC', 'Quem trabalha com cannabis: serviços e contatos.', 6),
  ('boteco', 'comunidade.boteco', 'boteco', 'Boteco', 'Papo do dia a dia, sem assunto fixo.', 7),
  ('memes', 'comunidade.memes', 'boteco', 'Memes', 'Só os bons.', 8),
  ('jukebox', 'comunidade.jukebox', 'boteco', 'Jukebox', 'O que está tocando aí.', 9),
  ('filmes-e-series', 'comunidade.filmes-e-series', 'boteco', 'Filmes e séries', 'Indicações e conversa sem spoiler.', 10),
  ('games', 'comunidade.games', 'boteco', 'Games', 'CS, Civilization, Old World e o que mais rolar.', 11),
  ('ti', 'comunidade.ti', 'ti', 'Grupo da T.I.', 'Papo de tecnologia, automação de cultivo e código.', 12);

alter table public.community_groups enable row level security;
alter table public.community_tabs enable row level security;
revoke all on table public.community_groups from public, anon, authenticated, service_role;
grant select on table public.community_groups to service_role;
revoke all on table public.community_tabs from public, anon, authenticated, service_role;
grant select on table public.community_tabs to service_role;

-- Messages -------------------------------------------------------------------

-- A tab's feed. The text is 0 to 4000 characters: the functions that write
-- it refuse an empty one without an image (OGD03); a message the moderation
-- removed keeps its text while its image is deleted, and the hourly
-- removal's delete of the image's row then sets image_id to null. removed_by
-- becomes null when the moderator's account is erased; the removal stays.
create table public.community_messages (
  id uuid primary key default gen_random_uuid(),
  tab_id text not null
    references public.community_tabs (id),
  author_id uuid not null
    references auth.users (id) on delete cascade,
  body text not null
    constraint community_messages_body_length check (char_length(body) <= 4000),
  image_id uuid
    references public.media_images (id) on delete set null,
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  edited_at timestamptz,
  removed_at timestamptz,
  removed_by uuid,
  removal_reason text
    constraint community_messages_removal_reason_length check (char_length(removal_reason) between 1 and 500),
  -- The feed version at which it was last posted, edited or removed.
  feed_version bigint not null default 0,
  constraint community_messages_removal_whole check (
    (removed_at is null) = (removal_reason is null) and (removed_by is null or removed_at is not null)
  )
);

comment on table public.community_messages is
  'The messages of each Comunidade tab''s feed. Read by the backend under the service role; written only by the community functions.';

create unique index community_messages_image_idx on public.community_messages (image_id) where image_id is not null;
create index community_messages_feed_idx on public.community_messages (tab_id, created_at desc, id desc);
create index community_messages_live_idx on public.community_messages (tab_id, created_at desc) where removed_at is null;
create index community_messages_feed_version_idx on public.community_messages (tab_id, feed_version);
create index community_messages_author_idx on public.community_messages (author_id);

alter table public.community_messages enable row level security;
revoke all on table public.community_messages from public, anon, authenticated, service_role;
grant select on table public.community_messages to service_role;

-- When each member last read each tab (POST .../read), for hasNew.
create table public.community_reads (
  user_id uuid not null
    references auth.users (id) on delete cascade,
  tab_id text not null
    references public.community_tabs (id),
  read_at timestamptz not null default now(),
  primary key (user_id, tab_id)
);

comment on table public.community_reads is
  'When each member last read each Comunidade tab. Read by the backend under the service role; written only by the community functions.';

alter table public.community_reads enable row level security;
revoke all on table public.community_reads from public, anon, authenticated, service_role;
grant select on table public.community_reads to service_role;

-- How a message's open reports were closed. No foreign keys, so the record
-- outlives the message and the accounts it names.
create table public.community_report_resolutions (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null,
  tab_id text not null,
  author_id uuid not null,
  actor_id uuid not null,
  action text not null
    constraint community_report_resolutions_action_known check (
      action in ('ignored', 'message-removed', 'author-suspended')
    ),
  reports integer not null
    constraint community_report_resolutions_reports_positive check (reports >= 1),
  resolved_at timestamptz not null default now()
);

comment on table public.community_report_resolutions is
  'Each closing of a community message''s open reports. Read by the backend under the service role; written only by the community functions.';

alter table public.community_report_resolutions enable row level security;
revoke all on table public.community_report_resolutions from public, anon, authenticated, service_role;
grant select on table public.community_report_resolutions to service_role;

-- A report has no reason; one per reporter and message (reading 7).
create table public.community_reports (
  message_id uuid not null
    references public.community_messages (id) on delete cascade,
  reporter_id uuid not null
    references auth.users (id) on delete cascade,
  reported_at timestamptz not null default date_trunc('milliseconds', now()),
  resolution_id uuid
    references public.community_report_resolutions (id),
  primary key (message_id, reporter_id)
);

comment on table public.community_reports is
  'The members'' reports of community messages. Read by the backend under the service role; written only by the community functions.';

create index community_reports_open_idx on public.community_reports (message_id) where resolution_id is null;
create index community_reports_reporter_idx on public.community_reports (reporter_id);
create index community_reports_resolution_idx on public.community_reports (resolution_id);

alter table public.community_reports enable row level security;
revoke all on table public.community_reports from public, anon, authenticated, service_role;
grant select on table public.community_reports to service_role;

-- Feed versions, as the discussions': a version per tab that grows with
-- every message posted, edited, removed or deleted, kept by triggers; a
-- deletion leaves its id for 30 days.
create table public.community_feed_heads (
  tab_id text primary key
    references public.community_tabs (id),
  version bigint not null
    constraint community_feed_heads_version_positive check (version > 0),
  floor bigint not null default 0
    constraint community_feed_heads_floor_range check (floor between 0 and version)
);

comment on table public.community_feed_heads is
  'Each Comunidade tab''s feed version. Read by the backend under the service role; written only by the community_messages triggers.';

alter table public.community_feed_heads enable row level security;
revoke all on table public.community_feed_heads from public, anon, authenticated, service_role;
grant select on table public.community_feed_heads to service_role;

create table public.community_feed_deletions (
  tab_id text not null
    references public.community_tabs (id),
  version bigint not null,
  message_id uuid not null,
  deleted_at timestamptz not null default date_trunc('milliseconds', now()),
  primary key (tab_id, version)
);

comment on table public.community_feed_deletions is
  'The ids of deleted community messages, kept 30 days for the feed changes. Read by the backend under the service role; written only by the community_messages triggers.';

create index community_feed_deletions_age_idx on public.community_feed_deletions (tab_id, deleted_at);

alter table public.community_feed_deletions enable row level security;
revoke all on table public.community_feed_deletions from public, anon, authenticated, service_role;
grant select on table public.community_feed_deletions to service_role;

-- Triggers -------------------------------------------------------------------

create function public.community_feed_next(p_tab text)
returns bigint
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.community_feed_heads as h (tab_id, version)
  values (p_tab, 1)
  on conflict (tab_id) do update set version = h.version + 1
  returning h.version;
$$;

create function public.community_feed_stamp()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  new.feed_version := public.community_feed_next(new.tab_id);

  return new;
end;
$$;

create function public.community_feed_forget()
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
  v_version := public.community_feed_next(old.tab_id);

  insert into public.community_feed_deletions (tab_id, version, message_id)
  values (old.tab_id, v_version, old.id);

  with forgotten as (
    delete from public.community_feed_deletions
    where tab_id = old.tab_id and deleted_at < now() - interval '30 days'
    returning version
  )
  select max(version) into v_forgotten from forgotten;

  if v_forgotten is not null then
    update public.community_feed_heads
    set floor = greatest(floor, v_forgotten)
    where tab_id = old.tab_id;
  end if;

  return null;
end;
$$;

create trigger community_messages_feed_posted
  before insert on public.community_messages
  for each row execute function public.community_feed_stamp();

create trigger community_messages_feed_changed
  before update of body, edited_at, removed_at on public.community_messages
  for each row
  when (
    old.body is distinct from new.body
    or old.edited_at is distinct from new.edited_at
    or old.removed_at is distinct from new.removed_at
  )
  execute function public.community_feed_stamp();

create trigger community_messages_feed_deleted
  after delete on public.community_messages
  for each row execute function public.community_feed_forget();

-- After a message is deleted, however, or removed by the moderation: its
-- image is deleted at once, and the hourly removal deletes its file. Runs for
-- the cascade of an account's erasure too (readings chosen 8).
create function public.community_messages_forget_image()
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

create trigger community_messages_forget_image
  after delete on public.community_messages
  for each row
  when (old.image_id is not null)
  execute function public.community_messages_forget_image();

create trigger community_messages_removed_forget_image
  after update of removed_at on public.community_messages
  for each row
  when (old.removed_at is null and new.removed_at is not null and old.image_id is not null)
  execute function public.community_messages_forget_image();

-- Helpers --------------------------------------------------------------------

-- Whether the account may take this action on the tab's page now.
create function public.community_allows(p_user uuid, p_tab text, p_action text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select (public.access_decide(p_user, t.page_id, p_action) ->> 'allowed')::boolean
      from public.community_tabs t
      where t.id = p_tab
    ),
    false
  );
$$;

create function public.community_require(p_user uuid, p_tab text, p_action text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.community_allows(p_user, p_tab, p_action) then
    raise exception 'the account cannot take this action on this tab'
      using errcode = 'OGA01';
  end if;
end;
$$;

-- The tab, if the account may view it, or OGA02: a hidden tab reads as one
-- that does not exist.
create function public.community_find_tab(p_user uuid, p_tab text)
returns public.community_tabs
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tab public.community_tabs;
begin
  select * into v_tab from public.community_tabs where id = p_tab;

  if not found or not public.community_allows(p_user, p_tab, 'view') then
    raise exception 'no such tab'
      using errcode = 'OGA02';
  end if;

  return v_tab;
end;
$$;

-- A message of the tab, locked for an update, or OGA02.
create function public.community_find_message(p_tab text, p_message uuid)
returns public.community_messages
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.community_messages;
begin
  select * into v_message from public.community_messages where id = p_message and tab_id = p_tab for update;

  if not found then
    raise exception 'no such message'
      using errcode = 'OGA02';
  end if;

  return v_message;
end;
$$;

-- hasNew: a message by someone else, not removed, newer than the reader's
-- last read, or than 7 days ago if never read.
create function public.community_has_new(p_tab text, p_reader uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.community_messages m
    where m.tab_id = p_tab
      and m.removed_at is null
      and m.author_id <> p_reader
      and m.created_at > coalesce(
        (select r.read_at from public.community_reads r where r.user_id = p_reader and r.tab_id = p_tab),
        now() - interval '7 days'
      )
  );
$$;

-- A tab as p_reader reads it (the contract's tab): its newest message,
-- removed ones included, and the newest activity of the messages not
-- removed.
create function public.community_tab_json(p_tab public.community_tabs, p_reader uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_tab.id,
    'name', p_tab.name,
    'description', p_tab.description,
    'group', (select jsonb_build_object('id', g.id, 'name', g.name) from public.community_groups g where g.id = p_tab.group_id),
    'lastMessage', (
      select jsonb_build_object(
        'author', jsonb_build_object('nickname', public.discussion_nickname(m.author_id)),
        'text', case when m.removed_at is null then m.body end,
        'hasImage', m.removed_at is null and m.image_id is not null,
        'removed', m.removed_at is not null,
        'createdAt', public.access_instant(m.created_at)
      )
      from public.community_messages m
      where m.tab_id = p_tab.id
      order by m.created_at desc, m.id desc
      limit 1
    ),
    'lastActivityAt', (
      select public.access_instant(max(m.created_at))
      from public.community_messages m
      where m.tab_id = p_tab.id and m.removed_at is null
    ),
    'hasNew', public.community_has_new(p_tab.id, p_reader),
    'pinned', exists (
      select 1 from public.feed_pins x
      where x.user_id = p_reader and x.kind = 'community_tab' and x.target_id = p_tab.id
    ),
    'canPost', public.community_allows(p_reader, p_tab.id, 'participate')
  );
$$;

-- A message as p_reader reads it; p_participate and p_moderate are the
-- reader's actions on the tab's page now. A removed message has no text, no
-- image and no flag.
create function public.community_message_json(
  p_message public.community_messages,
  p_reader uuid,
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
    'removed', p_message.removed_at is not null,
    'canEdit', p_message.removed_at is null and p_message.author_id = p_reader and (p_participate or p_moderate),
    'canDelete', p_message.removed_at is null and p_message.author_id = p_reader,
    'canReport', p_message.removed_at is null and p_message.author_id <> p_reader and p_participate,
    'canRemove', p_message.removed_at is null and p_moderate
  );
$$;

-- Closes a message's open reports with a resolution by p_actor; nothing
-- when it has none.
create function public.community_close_reports(p_actor uuid, p_message uuid, p_action text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.community_messages;
  v_count integer;
  v_resolution uuid;
begin
  select count(*)::integer into v_count
  from (
    select 1 from public.community_reports
    where message_id = p_message and resolution_id is null
    for update
  ) open_reports;

  if v_count = 0 then
    return;
  end if;

  select * into v_message from public.community_messages where id = p_message;

  insert into public.community_report_resolutions (message_id, tab_id, author_id, actor_id, action, reports)
  values (v_message.id, v_message.tab_id, v_message.author_id, p_actor, p_action, v_count)
  returning id into v_resolution;

  update public.community_reports
  set resolution_id = v_resolution
  where message_id = p_message and resolution_id is null;
end;
$$;

-- Members --------------------------------------------------------------------

-- GET /community/tabs: the tabs p_user may view, in order (reading 2).
create function public.community_list_tabs(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'tabs',
    coalesce(
      (
        select jsonb_agg(public.community_tab_json(t, p_user) order by t.position)
        from public.community_tabs t
        where public.community_allows(p_user, t.id, 'view')
      ),
      '[]'::jsonb
    )
  );
$$;

-- GET /community/pinned: the reader's pinned tabs it may still view, the
-- most recently pinned first (reading 5).
create function public.community_get_pinned(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'tabs',
    coalesce(
      (
        select jsonb_agg(public.community_tab_json(t, p_user) order by x.pinned_at desc, t.position)
        from public.feed_pins x
        join public.community_tabs t on t.id = x.target_id
        where x.user_id = p_user
          and x.kind = 'community_tab'
          and public.community_allows(p_user, t.id, 'view')
      ),
      '[]'::jsonb
    )
  );
$$;

-- GET /community/tabs/{tabId}.
create function public.community_get_tab(p_user uuid, p_tab text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return public.community_tab_json(public.community_find_tab(p_user, p_tab), p_user);
end;
$$;

-- PUT /community/tabs/{tabId}/pin: at most 10 pinned feeds of every kind,
-- the discussions' included (OGQ03); unpinning a tab not pinned changes
-- nothing.
create function public.community_set_pin(p_user uuid, p_tab text, p_pinned boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_tab public.community_tabs;
begin
  v_tab := public.community_find_tab(p_user, p_tab);

  if p_pinned is null then
    raise exception 'the pin is invalid'
      using errcode = 'OGA06';
  end if;

  -- One member's pins are counted and written one request at a time, under
  -- the lock discussion_set_pin takes too.
  perform pg_advisory_xact_lock(hashtextextended('feed_pins:' || p_user::text, 0));

  if not p_pinned then
    delete from public.feed_pins where user_id = p_user and kind = 'community_tab' and target_id = p_tab;
  elsif not exists (
    select 1 from public.feed_pins where user_id = p_user and kind = 'community_tab' and target_id = p_tab
  ) then
    if (select count(*) from public.feed_pins where user_id = p_user) >= 10 then
      raise exception 'too many pinned feeds'
        using errcode = 'OGQ03';
    end if;

    insert into public.feed_pins (user_id, kind, target_id) values (p_user, 'community_tab', p_tab);
  end if;

  return public.community_tab_json(v_tab, p_user);
end;
$$;

-- POST /community/tabs/{tabId}/read.
create function public.community_mark_read(p_user uuid, p_tab text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.community_find_tab(p_user, p_tab);

  insert into public.community_reads (user_id, tab_id, read_at) values (p_user, p_tab, now())
  on conflict (user_id, tab_id) do update set read_at = excluded.read_at;

  return 1;
end;
$$;

-- GET /community/tabs/{tabId}/messages: newest first, before the cursor;
-- the backend turns the page oldest first (reading 4).
create function public.community_list_messages(
  p_user uuid,
  p_tab text,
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
  v_participate boolean;
  v_moderate boolean;
begin
  perform public.discussion_check_limit(p_limit);

  if (p_before_at is null) <> (p_before_id is null) then
    raise exception 'the cursor is invalid'
      using errcode = 'OGA06';
  end if;

  perform public.community_find_tab(p_user, p_tab);
  v_participate := public.community_allows(p_user, p_tab, 'participate');
  v_moderate := public.community_allows(p_user, p_tab, 'moderate');

  return jsonb_build_object(
    'messages',
    coalesce(
      (
        select jsonb_agg(
          public.community_message_json(page, p_user, v_participate, v_moderate)
          order by page.created_at desc, page.id desc
        )
        from public.community_messages page
        where page.id in (
          select m.id
          from public.community_messages m
          where m.tab_id = p_tab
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

-- GET /community/tabs/{tabId}/changes, as the discussions' (reading 4).
create function public.community_feed_changes(p_user uuid, p_tab text, p_since bigint, p_limit integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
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

  perform public.community_find_tab(p_user, p_tab);
  v_participate := public.community_allows(p_user, p_tab, 'participate');
  v_moderate := public.community_allows(p_user, p_tab, 'moderate');

  select coalesce(max(h.version), 0), coalesce(max(h.floor), 0) into v_version, v_floor
  from public.community_feed_heads h where h.tab_id = p_tab;

  if p_since is null then
    return public.diary_feed_body(v_version, false, null, null);
  end if;

  if p_since < v_floor
    or p_since > v_version
    or (
      (select count(*) from (
        select 1 from public.community_messages m
        where m.tab_id = p_tab and m.feed_version > p_since
        limit p_limit + 1
      ) changed)
      + (select count(*) from (
        select 1 from public.community_feed_deletions x
        where x.tab_id = p_tab and x.version > p_since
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
        public.community_message_json(m, p_user, v_participate, v_moderate)
        order by m.created_at, m.id
      )
      from public.community_messages m
      where m.tab_id = p_tab and m.feed_version > p_since
    ),
    (
      select coalesce(array_agg(x.message_id order by x.version), array[]::uuid[])
      from public.community_feed_deletions x
      where x.tab_id = p_tab and x.version > p_since
    )
  );
end;
$$;

-- POST /community/tabs/{tabId}/messages: { text } or { text, imageId }.
-- participate on the tab and a nickname (reading 1). An empty text without
-- an image raises OGD03; the image, the sender's own pending message image
-- before it expires, is attached in this transaction, or OGD02 (reading 8).
create function public.community_send_message(p_user uuid, p_tab text, p_text text, p_image uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.community_messages;
begin
  perform public.community_find_tab(p_user, p_tab);
  perform public.community_require(p_user, p_tab, 'participate');
  perform public.discussion_require_nickname(p_user);

  if p_text is null or (p_text = '' and p_image is null) then
    raise exception 'a message without an image needs a text'
      using errcode = 'OGD03';
  end if;

  if p_image is not null then
    perform public.discussion_attach_image(p_user, p_image);
  end if;

  insert into public.community_messages (tab_id, author_id, body, image_id)
  values (p_tab, p_user, p_text, p_image)
  returning * into v_message;

  return public.community_message_json(
    v_message,
    p_user,
    true,
    public.community_allows(p_user, p_tab, 'moderate')
  );
end;
$$;

-- PUT /community/tabs/{tabId}/messages/{messageId}: the author, holding
-- participate or moderate on the tab (as the discussions' edits, security
-- audit B2), not removed. The image stays; an empty text is refused (OGD03)
-- on a message with no image.
create function public.community_edit_message(p_user uuid, p_tab text, p_message uuid, p_text text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.community_messages;
  v_participate boolean;
  v_moderate boolean;
begin
  perform public.community_find_tab(p_user, p_tab);
  v_message := public.community_find_message(p_tab, p_message);

  if v_message.author_id <> p_user or v_message.removed_at is not null then
    raise exception 'only the author edits a message'
      using errcode = 'OGA01';
  end if;

  v_participate := public.community_allows(p_user, p_tab, 'participate');
  v_moderate := public.community_allows(p_user, p_tab, 'moderate');

  if not v_participate and not v_moderate then
    raise exception 'the account cannot write in this tab'
      using errcode = 'OGA01';
  end if;

  if p_text is null or (p_text = '' and v_message.image_id is null) then
    raise exception 'a message without an image needs a text'
      using errcode = 'OGD03';
  end if;

  if v_message.body <> p_text then
    update public.community_messages
    set body = p_text,
      edited_at = date_trunc('milliseconds', now())
    where id = p_message
    returning * into v_message;
  end if;

  return public.community_message_json(v_message, p_user, v_participate, v_moderate);
end;
$$;

-- DELETE /community/tabs/{tabId}/messages/{messageId}: the author, not
-- removed; final, and its reports and its image go with it (reading 6).
create function public.community_delete_message(p_user uuid, p_tab text, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.community_messages;
begin
  perform public.community_find_tab(p_user, p_tab);
  v_message := public.community_find_message(p_tab, p_message);

  if v_message.author_id <> p_user or v_message.removed_at is not null then
    raise exception 'only the author deletes a message'
      using errcode = 'OGA01';
  end if;

  delete from public.community_messages where id = p_message;

  return 1;
end;
$$;

-- POST .../removal: moderate on the tab, not removed yet; the message stays,
-- removed, its image is deleted, its open reports close and an audit row
-- names who removed it and why (reading 6).
create function public.community_remove_message(p_user uuid, p_tab text, p_message uuid, p_reason text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.community_messages;
begin
  perform public.community_find_tab(p_user, p_tab);
  v_message := public.community_find_message(p_tab, p_message);
  perform public.discussion_check_reason(p_reason);
  perform public.community_require(p_user, p_tab, 'moderate');

  if v_message.removed_at is not null then
    raise exception 'this message cannot be removed'
      using errcode = 'OGA01';
  end if;

  update public.community_messages
  set removed_at = date_trunc('milliseconds', now()),
    removed_by = p_user,
    removal_reason = p_reason
  where id = p_message;

  perform public.community_close_reports(p_user, p_message, 'message-removed');

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_user,
    'community_message_removed',
    v_message.author_id,
    jsonb_build_object('tabId', p_tab, 'messageId', p_message, 'reason', p_reason)
  );

  return 1;
end;
$$;

-- POST .../reports: participate, not the author, not removed; a repeat
-- changes nothing (reading 7).
create function public.community_report_message(p_user uuid, p_tab text, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.community_messages;
begin
  perform public.community_find_tab(p_user, p_tab);
  v_message := public.community_find_message(p_tab, p_message);
  perform public.community_require(p_user, p_tab, 'participate');

  if v_message.author_id = p_user or v_message.removed_at is not null then
    raise exception 'this message cannot be reported'
      using errcode = 'OGA01';
  end if;

  insert into public.community_reports (message_id, reporter_id) values (p_message, p_user)
  on conflict (message_id, reporter_id) do nothing;

  return 1;
end;
$$;

-- Admins ---------------------------------------------------------------------

-- Locks a community message and its open reports and counts them; OGA02
-- when it has none (another admin resolved them, or it was removed or
-- deleted), as discussion_lock_open_reports does.
create function public.community_lock_open_reports(p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform 1 from public.community_messages where id = p_message for update;

  select count(*)::integer into v_count
  from (
    select 1 from public.community_reports
    where message_id = p_message and resolution_id is null
    for update
  ) open_reports;

  if v_count = 0 then
    raise exception 'no open reports for this message'
      using errcode = 'OGA02';
  end if;

  return v_count;
end;
$$;

-- The community branch of the queue's three actions (diaries v1, readings
-- chosen 20). delete-message, and suspend with deleteMessage, do what the
-- moderation's removal does, through community_remove_message, with its
-- audit row: the message stays, removed, and its image is deleted.
create function public.community_admin_ignore(p_actor uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.community_messages;
  v_count integer;
begin
  perform public.access_require_admin(p_actor);

  v_count := public.community_lock_open_reports(p_message);
  select * into v_message from public.community_messages where id = p_message;
  perform public.community_close_reports(p_actor, p_message, 'ignored');

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_actor,
    'community_report_ignored',
    v_message.author_id,
    jsonb_build_object('messageId', p_message, 'tabId', v_message.tab_id, 'reports', v_count)
  );

  return 1;
end;
$$;

create function public.community_admin_delete_message(p_actor uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.community_messages;
begin
  perform public.access_require_admin(p_actor);

  perform public.community_lock_open_reports(p_message);
  select * into v_message from public.community_messages where id = p_message;
  perform public.community_remove_message(p_actor, v_message.tab_id, p_message, 'Removida em «Denúncias».');

  return 1;
end;
$$;

create function public.community_admin_suspend(
  p_actor uuid,
  p_message uuid,
  p_duration text,
  p_reason text,
  p_delete_message boolean
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.community_messages;
  v_count integer;
  v_state text;
  v_until timestamptz;
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);

  if p_duration = '7d' then
    v_state := 'suspended';
    v_until := now() + interval '7 days';
  elsif p_duration = '30d' then
    v_state := 'suspended';
    v_until := now() + interval '30 days';
  elsif p_duration = 'none' then
    v_state := 'banned';
    v_until := null;
  else
    raise exception 'the duration is invalid'
      using errcode = 'OGA06';
  end if;

  if p_delete_message is null then
    raise exception 'the request is invalid'
      using errcode = 'OGA06';
  end if;

  v_count := public.community_lock_open_reports(p_message);
  select * into v_message from public.community_messages where id = p_message;
  perform public.access_require_other_member(p_actor, v_message.author_id);
  perform public.admin_set_account_standing(
    p_actor,
    v_message.author_id,
    v_state,
    v_until,
    p_reason,
    (public.access_account_row(v_message.author_id)).standing
  );
  perform public.community_close_reports(p_actor, p_message, 'author-suspended');

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_actor,
    'community_report_author_suspended',
    v_message.author_id,
    jsonb_build_object(
      'messageId', p_message,
      'tabId', v_message.tab_id,
      'reports', v_count,
      'duration', p_duration,
      'messageRemoved', p_delete_message
    )
  );

  if p_delete_message then
    perform public.community_remove_message(p_actor, v_message.tab_id, p_message, p_reason);
  end if;

  return 1;
end;
$$;

-- GET /admin/reports: as 20261223150007 wrote it, with one community message
-- entry per community message with an open report (diaries v1, readings
-- chosen 20), its tab and its image.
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

-- POST /admin/reports/{messageId}/ignore, delete-message and suspend: as
-- 20261220120000 wrote them, with the community branch first (diaries v1,
-- readings chosen 20). pause stays as it is: a community message is not a
-- partner space, so it answers OGA02 there.

create or replace function public.report_admin_ignore(p_actor uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.discussion_messages;
  v_space public.partner_spaces;
  v_count integer;
begin
  perform public.access_require_admin(p_actor);

  if exists (select 1 from public.community_messages where id = p_message) then
    return public.community_admin_ignore(p_actor, p_message);
  end if;

  if exists (select 1 from public.partner_room_messages where id = p_message) then
    return public.partner_room_admin_ignore(p_actor, p_message);
  end if;

  if exists (select 1 from public.partner_spaces where id = p_message) then
    v_count := public.partner_lock_open_reports(p_message);
    select * into v_space from public.partner_spaces where id = p_message;
    perform public.partner_close_reports(p_actor, v_space, v_count, 'ignored', '{}'::jsonb);

    return 1;
  end if;

  if not exists (select 1 from public.discussion_messages where id = p_message) then
    return public.diary_admin_ignore(p_actor, p_message);
  end if;

  v_count := public.discussion_lock_open_reports(p_message);
  select * into v_message from public.discussion_messages where id = p_message;
  perform public.discussion_close_reports(p_actor, p_message, 'ignored');

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_actor,
    'discussion_report_ignored',
    v_message.author_id,
    jsonb_build_object('messageId', p_message, 'discussionId', v_message.discussion_id, 'reports', v_count)
  );

  return 1;
end;
$$;

create or replace function public.report_admin_delete_message(p_actor uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  if exists (select 1 from public.community_messages where id = p_message) then
    return public.community_admin_delete_message(p_actor, p_message);
  end if;

  if exists (select 1 from public.partner_room_messages where id = p_message) then
    return public.partner_room_admin_delete_message(p_actor, p_message);
  end if;

  if not exists (select 1 from public.discussion_messages where id = p_message) then
    return public.diary_admin_delete_message(p_actor, p_message);
  end if;

  perform public.discussion_lock_open_reports(p_message);
  perform public.discussion_admin_remove(p_actor, p_message, 'Removida em «Denúncias».');

  return 1;
end;
$$;

create or replace function public.report_admin_suspend(
  p_actor uuid,
  p_message uuid,
  p_duration text,
  p_reason text,
  p_delete_message boolean
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.discussion_messages;
  v_count integer;
  v_state text;
  v_until timestamptz;
begin
  if exists (select 1 from public.community_messages where id = p_message) then
    return public.community_admin_suspend(p_actor, p_message, p_duration, p_reason, p_delete_message);
  end if;

  if exists (select 1 from public.partner_room_messages where id = p_message) then
    return public.partner_room_admin_suspend(p_actor, p_message, p_duration, p_reason, p_delete_message);
  end if;

  if not exists (select 1 from public.discussion_messages where id = p_message) then
    return public.diary_admin_suspend(p_actor, p_message, p_duration, p_reason, p_delete_message);
  end if;

  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);

  if p_duration = '7d' then
    v_state := 'suspended';
    v_until := now() + interval '7 days';
  elsif p_duration = '30d' then
    v_state := 'suspended';
    v_until := now() + interval '30 days';
  elsif p_duration = 'none' then
    v_state := 'banned';
    v_until := null;
  else
    raise exception 'the duration is invalid'
      using errcode = 'OGA06';
  end if;

  if p_delete_message is null then
    raise exception 'the request is invalid'
      using errcode = 'OGA06';
  end if;

  v_count := public.discussion_lock_open_reports(p_message);
  select * into v_message from public.discussion_messages where id = p_message;
  perform public.access_require_other_member(p_actor, v_message.author_id);
  perform public.admin_set_account_standing(
    p_actor,
    v_message.author_id,
    v_state,
    v_until,
    p_reason,
    (public.access_account_row(v_message.author_id)).standing
  );
  perform public.discussion_close_reports(p_actor, p_message, 'author-suspended');

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_actor,
    'discussion_report_author_suspended',
    v_message.author_id,
    jsonb_build_object(
      'messageId', p_message,
      'discussionId', v_message.discussion_id,
      'reports', v_count,
      'duration', p_duration,
      'messageRemoved', p_delete_message
    )
  );

  if p_delete_message then
    perform public.discussion_admin_remove(p_actor, p_message, p_reason);
  end if;

  return 1;
end;
$$;

-- The image's type when p_user may read it now, else null (media v1,
-- readings chosen 1): as 20261223150007 wrote it, and an attached community
-- message image by whoever may view the tab while the message is not
-- removed, and by an admin while the message has an open report (community
-- v1, readings chosen 8). An account also reads its own attached images,
-- whatever area attached them, its community message images included, as
-- dev's 20261223150600 (media v1, reading 9, «Baixar meus dados») has it:
-- this replacement comes after that one, so it keeps that rule.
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

  return null;
end;
$$;

revoke all on function public.community_feed_next(text) from public, anon, authenticated, service_role;
revoke all on function public.community_feed_stamp() from public, anon, authenticated, service_role;
revoke all on function public.community_feed_forget() from public, anon, authenticated, service_role;
revoke all on function public.community_messages_forget_image() from public, anon, authenticated, service_role;
revoke all on function public.community_allows(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.community_require(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.community_find_tab(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.community_find_message(text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_has_new(text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_tab_json(public.community_tabs, uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_message_json(public.community_messages, uuid, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function public.community_close_reports(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.community_list_tabs(uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_get_pinned(uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_get_tab(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.community_set_pin(uuid, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.community_mark_read(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.community_list_messages(uuid, text, timestamptz, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.community_feed_changes(uuid, text, bigint, integer) from public, anon, authenticated, service_role;
revoke all on function public.community_send_message(uuid, text, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_edit_message(uuid, text, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.community_delete_message(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_remove_message(uuid, text, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.community_report_message(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_lock_open_reports(uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_admin_ignore(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_admin_delete_message(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_admin_suspend(uuid, uuid, text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_entries(uuid) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_ignore(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_delete_message(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_suspend(uuid, uuid, text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.media_image_readable(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.community_list_tabs(uuid) to service_role;
grant execute on function public.community_get_pinned(uuid) to service_role;
grant execute on function public.community_get_tab(uuid, text) to service_role;
grant execute on function public.community_set_pin(uuid, text, boolean) to service_role;
grant execute on function public.community_mark_read(uuid, text) to service_role;
grant execute on function public.community_list_messages(uuid, text, timestamptz, uuid, integer) to service_role;
grant execute on function public.community_feed_changes(uuid, text, bigint, integer) to service_role;
grant execute on function public.community_send_message(uuid, text, text, uuid) to service_role;
grant execute on function public.community_edit_message(uuid, text, uuid, text) to service_role;
grant execute on function public.community_delete_message(uuid, text, uuid) to service_role;
grant execute on function public.community_remove_message(uuid, text, uuid, text) to service_role;
grant execute on function public.community_report_message(uuid, text, uuid) to service_role;
grant execute on function public.report_admin_entries(uuid) to service_role;
grant execute on function public.report_admin_ignore(uuid, uuid) to service_role;
grant execute on function public.report_admin_delete_message(uuid, uuid) to service_role;
grant execute on function public.report_admin_suspend(uuid, uuid, text, text, boolean) to service_role;
grant execute on function public.media_image_readable(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
