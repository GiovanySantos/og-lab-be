-- Diários' feed changes (og-lab-fe `contracts/diaries/v1/`, readings chosen
-- 15, 2026-12-12): an open feed asks what was posted, edited and deleted since
-- a `feedVersion`, so it stays current without reading its pages again.
--
-- Each diary's feed has a version that grows by one with every message
-- posted, edited or deleted. Triggers on diary_messages keep it, so every
-- writer (the member functions, the admins' resolutions, the suspension)
-- counts without being rewritten. The version lives in its own row
-- (diary_feed_heads), locked last by every writer after the message row, so
-- writers of one diary are ordered by it and a version is never seen before
-- the change it names commits. A deletion leaves the message's id and the
-- version it made for 30 days (diary_feed_deletions); past that, a version
-- older than the feed's floor answers a reset. Additive only: no function of
-- 20261211120100 is replaced.

-- A diary's feed version and floor; a diary with no row is at version 0.
create table public.diary_feed_heads (
  diary_id uuid primary key
    references public.diaries (id) on delete cascade,
  version bigint not null
    constraint diary_feed_heads_version_positive check (version > 0),
  -- The newest version whose deletion was forgotten: a `since` below it
  -- cannot be answered and reads as a reset.
  floor bigint not null default 0
    constraint diary_feed_heads_floor_range check (floor between 0 and version)
);

comment on table public.diary_feed_heads is
  'Each diary''s feed version (contracts/diaries/v1, reading 15). Read by the backend under the service role; written only by the diary_messages triggers.';

alter table public.diary_feed_heads enable row level security;
revoke all on table public.diary_feed_heads from public, anon, authenticated, service_role;
grant select on table public.diary_feed_heads to service_role;

-- The version at which a message was last posted or edited; 0 for one that
-- predates this migration, older than any `since` an app can hold.
alter table public.diary_messages
  add column feed_version bigint not null default 0;

create index diary_messages_feed_version_idx on public.diary_messages (diary_id, feed_version);

-- Each deleted message's id, with the version its deletion made. Nothing of
-- the message but its id.
create table public.diary_feed_deletions (
  diary_id uuid not null
    references public.diaries (id) on delete cascade,
  version bigint not null,
  message_id uuid not null,
  deleted_at timestamptz not null default date_trunc('milliseconds', now()),
  primary key (diary_id, version)
);

comment on table public.diary_feed_deletions is
  'The ids of deleted diary messages, kept 30 days for the feed changes. Read by the backend under the service role; written only by the diary_messages triggers.';

create index diary_feed_deletions_age_idx on public.diary_feed_deletions (diary_id, deleted_at);

alter table public.diary_feed_deletions enable row level security;
revoke all on table public.diary_feed_deletions from public, anon, authenticated, service_role;
grant select on table public.diary_feed_deletions to service_role;

-- Helpers --------------------------------------------------------------------

-- The diary's next feed version, now its current one; the head row stays
-- locked until the transaction ends.
create function public.diary_feed_next(p_diary uuid)
returns bigint
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.diary_feed_heads as h (diary_id, version)
  values (p_diary, 1)
  on conflict (diary_id) do update set version = h.version + 1
  returning h.version;
$$;

-- Before a message is posted, or its text edited: it takes the next version.
create function public.diary_feed_stamp()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  new.feed_version := public.diary_feed_next(new.diary_id);

  return new;
end;
$$;

-- After a message is deleted: its id joins the deletions with the next
-- version, and deletions older than 30 days are forgotten, raising the
-- floor. When the whole diary is being deleted (the cascade), the diary is
-- already gone and nothing is kept.
create function public.diary_feed_forget()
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
  if not exists (select 1 from public.diaries where id = old.diary_id) then
    return null;
  end if;

  v_version := public.diary_feed_next(old.diary_id);

  insert into public.diary_feed_deletions (diary_id, version, message_id)
  values (old.diary_id, v_version, old.id);

  with forgotten as (
    delete from public.diary_feed_deletions
    where diary_id = old.diary_id and deleted_at < now() - interval '30 days'
    returning version
  )
  select max(version) into v_forgotten from forgotten;

  if v_forgotten is not null then
    update public.diary_feed_heads
    set floor = greatest(floor, v_forgotten)
    where diary_id = old.diary_id;
  end if;

  return null;
end;
$$;

create trigger diary_messages_feed_posted
  before insert on public.diary_messages
  for each row execute function public.diary_feed_stamp();

create trigger diary_messages_feed_edited
  before update of body, edited_at on public.diary_messages
  for each row
  when (old.body is distinct from new.body or old.edited_at is distinct from new.edited_at)
  execute function public.diary_feed_stamp();

create trigger diary_messages_feed_deleted
  after delete on public.diary_messages
  for each row execute function public.diary_feed_forget();

-- A changes body (reading 15): the version, the reset flag, the messages
-- already written in the route's shape, and the deleted ids.
create function public.diary_feed_body(p_version bigint, p_reset boolean, p_messages jsonb, p_ids uuid[])
returns jsonb
language sql
immutable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'feedVersion', p_version::text,
    'reset', p_reset,
    'messages', coalesce(p_messages, '[]'::jsonb),
    'deletedIds', to_jsonb(coalesce(p_ids, array[]::uuid[]))
  );
$$;

-- The feed's version and floor, 0 and 0 for a feed never changed.
create function public.diary_feed_state(p_diary uuid, out version bigint, out floor bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(max(h.version), 0), coalesce(max(h.floor), 0)
  from public.diary_feed_heads h
  where h.diary_id = p_diary;
$$;

-- Whether more than p_limit messages and deletions changed after p_since.
create function public.diary_feed_overflows(p_diary uuid, p_since bigint, p_limit integer)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
    (select count(*) from (
      select 1 from public.diary_messages m
      where m.diary_id = p_diary and m.feed_version > p_since
      limit p_limit + 1
    ) changed)
    + (select count(*) from (
      select 1 from public.diary_feed_deletions d
      where d.diary_id = p_diary and d.version > p_since
      limit p_limit + 1
    ) deleted)
  ) > p_limit;
$$;

-- The ids deleted after p_since, in the order they were deleted.
create function public.diary_feed_deleted_ids(p_diary uuid, p_since bigint)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(d.message_id order by d.version), array[]::uuid[])
  from public.diary_feed_deletions d
  where d.diary_id = p_diary and d.version > p_since;
$$;

-- GET /diaries/{id}/changes: view, decided again; the messages as the reader
-- reads them in the feed.
create function public.diary_feed_changes(p_user uuid, p_diary uuid, p_since bigint, p_limit integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_diary public.diaries;
  v_participate boolean;
  v_state record;
begin
  perform public.diary_require(p_user, 'view');
  perform public.diary_check_limit(p_limit);

  if p_since < 0 then
    raise exception 'the feed version is invalid'
      using errcode = 'OGA06';
  end if;

  v_diary := public.diary_find(p_diary);
  v_participate := public.diary_allows(p_user, 'participate');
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
      select jsonb_agg(
        public.diary_message_json(m, p_user, v_diary.owner_id, v_participate)
        order by m.created_at, m.id
      )
      from public.diary_messages m
      where m.diary_id = p_diary and m.feed_version > p_since
    ),
    public.diary_feed_deleted_ids(p_diary, p_since)
  );
end;
$$;

-- GET /diaries/public/{id}/changes: a public diary alone, the public shape.
create function public.diary_public_feed_changes(p_diary uuid, p_since bigint, p_limit integer)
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
      where m.diary_id = p_diary and m.feed_version > p_since
    ),
    public.diary_feed_deleted_ids(p_diary, p_since)
  );
end;
$$;

revoke all on function public.diary_feed_next(uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_feed_stamp() from public, anon, authenticated, service_role;
revoke all on function public.diary_feed_forget() from public, anon, authenticated, service_role;
revoke all on function public.diary_feed_body(bigint, boolean, jsonb, uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.diary_feed_state(uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_feed_overflows(uuid, bigint, integer) from public, anon, authenticated, service_role;
revoke all on function public.diary_feed_deleted_ids(uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function public.diary_feed_changes(uuid, uuid, bigint, integer) from public, anon, authenticated, service_role;
revoke all on function public.diary_public_feed_changes(uuid, bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.diary_feed_changes(uuid, uuid, bigint, integer) to service_role;
grant execute on function public.diary_public_feed_changes(uuid, bigint, integer) to service_role;

notify pgrst, 'reload schema';
