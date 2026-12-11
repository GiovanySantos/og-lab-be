-- Grow diaries v1 (og-lab-fe docs/specs/diaries.md, contracts/diaries/v1,
-- og-lab-fe fa3765d): the diaries, their strains, the messages of each
-- diary's feed, each member's one pin and last read, the reports and their
-- resolutions.
--
-- The backend reads and writes these tables only through the SECURITY
-- DEFINER functions below, under the service role; nobody else reaches them.
-- Every member function decides the access again on each call, through
-- access_decide on the area diarios (no cache), and every admin function
-- re-checks that its actor is an active admin (access_require_admin). Errors
-- use the codes the backend already maps: OGA01 forbidden, OGA02 not-found,
-- OGA03 self, OGA05 stale, OGA06 invalid-input, OGA10 target-is-admin; and
-- OGD01 for an account that has no nickname yet (nickname-required).
--
-- Instants are kept to the millisecond, as the contract writes them
-- (toISOString), so a cursor or an expectedUpdatedAt names one exactly.

create table public.diaries (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null
    references auth.users (id) on delete cascade,
  title text not null
    constraint diaries_title_length check (char_length(title) between 1 and 80),
  visibility text not null
    constraint diaries_visibility_known check (visibility in ('members', 'public')),
  -- The title and the strains, lower-cased and without accents, one per line,
  -- written by the backend with the title and strains (the search folds the
  -- query the same way). Never in an answer.
  search_text text not null
    constraint diaries_search_text_length check (char_length(search_text) between 1 and 4000),
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  -- The last settings change.
  updated_at timestamptz not null default date_trunc('milliseconds', now()),
  -- The newest message's created_at, else created_at.
  last_activity_at timestamptz not null default date_trunc('milliseconds', now())
);

comment on table public.diaries is
  'The grow diaries. Read by the backend under the service role; written only by the diary functions.';

create index diaries_activity_idx on public.diaries (last_activity_at desc, id desc);
create index diaries_owner_idx on public.diaries (owner_id);

alter table public.diaries enable row level security;
revoke all on table public.diaries from public, anon, authenticated, service_role;
grant select on table public.diaries to service_role;

-- A diary's strains («variedades»), 1 to 10, in the owner's order, distinct
-- regardless of case.
create table public.diary_strains (
  diary_id uuid not null
    references public.diaries (id) on delete cascade,
  position smallint not null
    constraint diary_strains_position_range check (position between 1 and 10),
  name text not null
    constraint diary_strains_name_length check (char_length(name) between 1 and 60),
  primary key (diary_id, position)
);

comment on table public.diary_strains is
  'Each diary''s strains, in order. Read by the backend under the service role; written only by the diary functions.';

create unique index diary_strains_distinct_idx on public.diary_strains (diary_id, lower(name));

alter table public.diary_strains enable row level security;
revoke all on table public.diary_strains from public, anon, authenticated, service_role;
grant select on table public.diary_strains to service_role;

-- A diary's feed: text only, 1 to 4000 characters. A deleted message is gone.
create table public.diary_messages (
  id uuid primary key default gen_random_uuid(),
  diary_id uuid not null
    references public.diaries (id) on delete cascade,
  author_id uuid not null
    references auth.users (id) on delete cascade,
  body text not null
    constraint diary_messages_body_length check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  edited_at timestamptz
);

comment on table public.diary_messages is
  'The messages of each diary''s feed. Read by the backend under the service role; written only by the diary functions.';

create index diary_messages_feed_idx on public.diary_messages (diary_id, created_at desc, id desc);
create index diary_messages_author_idx on public.diary_messages (author_id);

alter table public.diary_messages enable row level security;
revoke all on table public.diary_messages from public, anon, authenticated, service_role;
grant select on table public.diary_messages to service_role;

-- Each member's one pinned diary, personal and private.
create table public.diary_pins (
  user_id uuid primary key
    references auth.users (id) on delete cascade,
  diary_id uuid not null
    references public.diaries (id) on delete cascade,
  pinned_at timestamptz not null default now()
);

comment on table public.diary_pins is
  'The one diary each member pinned. Read by the backend under the service role; written only by the diary functions.';

create index diary_pins_diary_idx on public.diary_pins (diary_id);

alter table public.diary_pins enable row level security;
revoke all on table public.diary_pins from public, anon, authenticated, service_role;
grant select on table public.diary_pins to service_role;

-- When each member last read each diary (POST /diaries/{id}/read), for hasNew.
create table public.diary_reads (
  user_id uuid not null
    references auth.users (id) on delete cascade,
  diary_id uuid not null
    references public.diaries (id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (user_id, diary_id)
);

comment on table public.diary_reads is
  'When each member last read each diary. Read by the backend under the service role; written only by the diary functions.';

create index diary_reads_diary_idx on public.diary_reads (diary_id);

alter table public.diary_reads enable row level security;
revoke all on table public.diary_reads from public, anon, authenticated, service_role;
grant select on table public.diary_reads to service_role;

-- How an admin closed a message's open reports. No foreign keys, so the
-- record outlives the message, the diary and the accounts it names.
create table public.diary_report_resolutions (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null,
  diary_id uuid not null,
  author_id uuid not null,
  admin_id uuid not null,
  action text not null
    constraint diary_report_resolutions_action_known check (
      action in ('ignored', 'message-deleted', 'author-suspended')
    ),
  reports integer not null
    constraint diary_report_resolutions_reports_positive check (reports >= 1),
  resolved_at timestamptz not null default now()
);

comment on table public.diary_report_resolutions is
  'Each admin resolution of a reported message. Read by the backend under the service role; written only by the diary functions.';

alter table public.diary_report_resolutions enable row level security;
revoke all on table public.diary_report_resolutions from public, anon, authenticated, service_role;
grant select on table public.diary_report_resolutions to service_role;

-- A report has no reason; one per reporter and message, so a repeat counts
-- once. It is open until a resolution closes it; deleting the message
-- deletes its reports.
create table public.diary_reports (
  message_id uuid not null
    references public.diary_messages (id) on delete cascade,
  reporter_id uuid not null
    references auth.users (id) on delete cascade,
  reported_at timestamptz not null default date_trunc('milliseconds', now()),
  resolution_id uuid
    references public.diary_report_resolutions (id),
  primary key (message_id, reporter_id)
);

comment on table public.diary_reports is
  'The members'' reports of diary messages. Read by the backend under the service role; written only by the diary functions.';

create index diary_reports_open_idx on public.diary_reports (message_id) where resolution_id is null;
create index diary_reports_reporter_idx on public.diary_reports (reporter_id);
create index diary_reports_resolution_idx on public.diary_reports (resolution_id);

alter table public.diary_reports enable row level security;
revoke all on table public.diary_reports from public, anon, authenticated, service_role;
grant select on table public.diary_reports to service_role;

-- Helpers --------------------------------------------------------------------

-- Whether the account may take this action on the area diarios now.
create function public.diary_allows(p_user uuid, p_action text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((public.access_decide(p_user, 'diarios', p_action) ->> 'allowed')::boolean, false);
$$;

create function public.diary_require(p_user uuid, p_action text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.diary_allows(p_user, p_action) then
    raise exception 'the account cannot take this action on diaries'
      using errcode = 'OGA01';
  end if;
end;
$$;

-- An account with no nickname cannot write a diary or a message (reading 1).
create function public.diary_require_nickname(p_user uuid)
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

-- A page size the backend asks for: one more than a page, at most 101.
create function public.diary_check_limit(p_limit integer)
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

-- The diary, or OGA02 (not-found).
create function public.diary_find(p_diary uuid)
returns public.diaries
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_diary public.diaries;
begin
  select * into v_diary from public.diaries where id = p_diary;

  if not found then
    raise exception 'no such diary'
      using errcode = 'OGA02';
  end if;

  return v_diary;
end;
$$;

-- The message of that diary, or OGA02 (not-found).
create function public.diary_find_message(p_diary uuid, p_message uuid)
returns public.diary_messages
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_message public.diary_messages;
begin
  select * into v_message from public.diary_messages where id = p_message and diary_id = p_diary;

  if not found then
    raise exception 'no such message'
      using errcode = 'OGA02';
  end if;

  return v_message;
end;
$$;

-- lastActivityAt follows the newest message, else the creation (reading 5's
-- deletes included).
create function public.diary_touch(p_diary uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.diaries d
  set last_activity_at = coalesce(
    (select max(m.created_at) from public.diary_messages m where m.diary_id = d.id),
    d.created_at
  )
  where d.id = p_diary;
$$;

-- Writes a diary's strains, in order, replacing any it had.
create function public.diary_write_strains(p_diary uuid, p_strains text[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_strains is null or cardinality(p_strains) not between 1 and 10 or array_position(p_strains, null) is not null then
    raise exception 'the strains are invalid'
      using errcode = 'OGA06';
  end if;

  delete from public.diary_strains where diary_id = p_diary;

  insert into public.diary_strains (diary_id, position, name)
  select p_diary, s.ordinality, s.name
  from unnest(p_strains) with ordinality as s(name, ordinality);
end;
$$;

create function public.diary_strains_json(p_diary uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(s.name order by s.position), '[]'::jsonb)
  from public.diary_strains s
  where s.diary_id = p_diary;
$$;

-- A diary as p_reader reads it (the contract's diary).
create function public.diary_json(p_diary public.diaries, p_reader uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_diary.id,
    'title', p_diary.title,
    'strains', public.diary_strains_json(p_diary.id),
    'visibility', p_diary.visibility,
    'owner', jsonb_build_object('nickname', (select p.nickname from public.profiles p where p.user_id = p_diary.owner_id)),
    'createdAt', public.access_instant(p_diary.created_at),
    'lastActivityAt', public.access_instant(p_diary.last_activity_at),
    'updatedAt', public.access_instant(p_diary.updated_at),
    'isOwner', p_diary.owner_id = p_reader,
    'canDelete', p_diary.owner_id = p_reader or public.access_holds_admin(p_reader),
    'pinned', exists (select 1 from public.diary_pins x where x.user_id = p_reader and x.diary_id = p_diary.id),
    'hasNew', exists (
      select 1
      from public.diary_messages m
      where m.diary_id = p_diary.id
        and m.author_id <> p_reader
        and m.created_at > coalesce(
          (select r.read_at from public.diary_reads r where r.user_id = p_reader and r.diary_id = p_diary.id),
          '-infinity'::timestamptz
        )
    )
  );
$$;

-- A public diary: nothing about an account but the owner's nickname.
create function public.diary_public_json(p_diary public.diaries)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_diary.id,
    'title', p_diary.title,
    'strains', public.diary_strains_json(p_diary.id),
    'owner', jsonb_build_object('nickname', (select p.nickname from public.profiles p where p.user_id = p_diary.owner_id)),
    'createdAt', public.access_instant(p_diary.created_at),
    'lastActivityAt', public.access_instant(p_diary.last_activity_at)
  );
$$;

-- A message as p_reader reads it in a diary owned by p_owner; p_participate
-- is whether p_reader holds participate now.
create function public.diary_message_json(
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
    'createdAt', public.access_instant(p_message.created_at),
    'editedAt', case when p_message.edited_at is null then null else public.access_instant(p_message.edited_at) end,
    'canEdit', p_message.author_id = p_reader,
    'canDelete', p_message.author_id = p_reader or p_owner = p_reader,
    'canReport', p_message.author_id <> p_reader and p_participate
  );
$$;

create function public.diary_public_message_json(p_message public.diary_messages)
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
    'createdAt', public.access_instant(p_message.created_at),
    'editedAt', case when p_message.edited_at is null then null else public.access_instant(p_message.edited_at) end
  );
$$;

-- The open reports of a message, locked, or OGA02 when it has none (under
-- /admin/reports, a message with no open report is not found).
create function public.diary_lock_open_reports(p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform 1 from public.diary_messages where id = p_message for update;

  select count(*)::integer into v_count
  from (
    select 1 from public.diary_reports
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

-- Records a resolution of a message's open reports, closes them, and writes
-- the audit row with the admin and the action. The message must exist.
create function public.diary_resolve_reports(
  p_actor uuid,
  p_message uuid,
  p_action text,
  p_details jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.diary_messages;
  v_count integer;
  v_resolution uuid;
begin
  v_count := public.diary_lock_open_reports(p_message);
  select * into v_message from public.diary_messages where id = p_message;

  insert into public.diary_report_resolutions (message_id, diary_id, author_id, admin_id, action, reports)
  values (v_message.id, v_message.diary_id, v_message.author_id, p_actor, p_action, v_count)
  returning id into v_resolution;

  update public.diary_reports
  set resolution_id = v_resolution
  where message_id = p_message and resolution_id is null;

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_actor,
    case p_action
      when 'ignored' then 'diary_report_ignored'
      when 'message-deleted' then 'diary_report_message_deleted'
      else 'diary_report_author_suspended'
    end,
    v_message.author_id,
    jsonb_build_object('messageId', v_message.id, 'diaryId', v_message.diary_id, 'reports', v_count) || p_details
  );
end;
$$;

-- Members ----------------------------------------------------------------------

-- GET /diaries: every diary (p_mine: the reader's own) whose owner's nickname,
-- title or a strain holds p_query, already folded by the backend; by last
-- activity, newest first, then id, after the cursor (p_after_at, p_after_id).
-- p_limit is a page plus one, so the backend knows whether more follow.
create function public.diary_list(
  p_user uuid,
  p_mine boolean,
  p_query text,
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
  perform public.diary_require(p_user, 'view');
  perform public.diary_check_limit(p_limit);

  if p_mine is null or p_query is null or (p_after_at is null) <> (p_after_id is null) then
    raise exception 'the list request is invalid'
      using errcode = 'OGA06';
  end if;

  return jsonb_build_object(
    'diaries',
    coalesce(
      (
        select jsonb_agg(public.diary_json(page, p_user) order by page.last_activity_at desc, page.id desc)
        from public.diaries page
        where page.id in (
          select d.id
          from public.diaries d
          left join public.profiles o on o.user_id = d.owner_id
          where (not p_mine or d.owner_id = p_user)
            and (strpos(d.search_text, p_query) > 0 or strpos(coalesce(o.nickname, ''), p_query) > 0)
            and (p_after_at is null or (d.last_activity_at, d.id) < (p_after_at, p_after_id))
          order by d.last_activity_at desc, d.id desc
          limit p_limit
        )
      ),
      '[]'::jsonb
    )
  );
end;
$$;

create function public.diary_get(p_user uuid, p_diary uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.diary_require(p_user, 'view');

  return public.diary_json(public.diary_find(p_diary), p_user);
end;
$$;

create function public.diary_create(
  p_user uuid,
  p_title text,
  p_strains text[],
  p_visibility text,
  p_search_text text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_diary public.diaries;
begin
  perform public.diary_require(p_user, 'create-space');
  perform public.diary_require_nickname(p_user);

  insert into public.diaries (owner_id, title, visibility, search_text)
  values (p_user, p_title, p_visibility, p_search_text)
  returning * into v_diary;

  perform public.diary_write_strains(v_diary.id, p_strains);

  return public.diary_json(v_diary, p_user);
end;
$$;

-- PUT /diaries/{id}: the owner's whole settings set. p_expected is the
-- updatedAt the owner read; another raises OGA05 (stale, reading 9). The
-- same settings change nothing and write no audit row.
create function public.diary_update(
  p_user uuid,
  p_diary uuid,
  p_title text,
  p_strains text[],
  p_visibility text,
  p_search_text text,
  p_expected timestamptz
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_diary public.diaries;
begin
  perform public.diary_require(p_user, 'view');
  perform public.diary_find(p_diary);

  select * into v_diary from public.diaries where id = p_diary for update;

  if v_diary.owner_id <> p_user then
    raise exception 'only the owner changes a diary''s settings'
      using errcode = 'OGA01';
  end if;

  if p_expected is distinct from v_diary.updated_at then
    raise exception 'the diary changed since it was read'
      using errcode = 'OGA05';
  end if;

  if v_diary.title = p_title
    and v_diary.visibility = p_visibility
    and public.diary_strains_json(p_diary) = to_jsonb(p_strains) then
    return public.diary_json(v_diary, p_user);
  end if;

  update public.diaries
  set title = p_title,
    visibility = p_visibility,
    search_text = p_search_text,
    updated_at = greatest(date_trunc('milliseconds', now()), updated_at + interval '1 millisecond')
  where id = p_diary
  returning * into v_diary;

  perform public.diary_write_strains(p_diary, p_strains);

  insert into public.access_audit_log (actor_id, action, details)
  values (p_user, 'diary_settings_changed', jsonb_build_object('diaryId', p_diary, 'visibility', p_visibility));

  return public.diary_json(v_diary, p_user);
end;
$$;

-- DELETE /diaries/{id}: the owner or an admin; its messages, strains, pins,
-- reads and reports go with it (reading 5). An admin deleting someone
-- else's diary writes an audit row.
create function public.diary_delete(p_user uuid, p_diary uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_diary public.diaries;
begin
  perform public.diary_require(p_user, 'view');
  perform public.diary_find(p_diary);

  select * into v_diary from public.diaries where id = p_diary for update;

  if v_diary.owner_id <> p_user and not public.access_holds_admin(p_user) then
    raise exception 'only the owner or an admin deletes a diary'
      using errcode = 'OGA01';
  end if;

  delete from public.diaries where id = p_diary;

  if v_diary.owner_id <> p_user then
    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (p_user, 'diary_deleted', v_diary.owner_id, jsonb_build_object('diaryId', v_diary.id, 'title', v_diary.title));
  end if;

  return 1;
end;
$$;

-- GET /diaries/pinned: the reader's pinned diary, or null (reading 8).
create function public.diary_get_pinned(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.diary_require(p_user, 'view');

  return jsonb_build_object(
    'diary',
    (
      select public.diary_json(d, p_user)
      from public.diary_pins x
      join public.diaries d on d.id = x.diary_id
      where x.user_id = p_user
    )
  );
end;
$$;

-- PUT /diaries/{id}/pin: true pins it and unpins the reader's previous one;
-- false on the pinned diary leaves none, on any other changes nothing.
create function public.diary_set_pin(p_user uuid, p_diary uuid, p_pinned boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_diary public.diaries;
begin
  perform public.diary_require(p_user, 'view');
  v_diary := public.diary_find(p_diary);

  if p_pinned is null then
    raise exception 'the pin is invalid'
      using errcode = 'OGA06';
  end if;

  if p_pinned then
    insert into public.diary_pins (user_id, diary_id) values (p_user, p_diary)
    on conflict (user_id) do update set diary_id = excluded.diary_id, pinned_at = now()
    where public.diary_pins.diary_id <> excluded.diary_id;
  else
    delete from public.diary_pins where user_id = p_user and diary_id = p_diary;
  end if;

  return public.diary_json(v_diary, p_user);
end;
$$;

-- POST /diaries/{id}/read: hasNew counts from now.
create function public.diary_mark_read(p_user uuid, p_diary uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.diary_require(p_user, 'view');
  perform public.diary_find(p_diary);

  insert into public.diary_reads (user_id, diary_id, read_at) values (p_user, p_diary, now())
  on conflict (user_id, diary_id) do update set read_at = excluded.read_at;

  return 1;
end;
$$;

-- GET /diaries/{id}/messages: newest first, before the cursor; the backend
-- turns the page oldest first (reading 2).
create function public.diary_list_messages(
  p_user uuid,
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
declare
  v_diary public.diaries;
  v_participate boolean;
begin
  perform public.diary_require(p_user, 'view');
  perform public.diary_check_limit(p_limit);

  if (p_before_at is null) <> (p_before_id is null) then
    raise exception 'the cursor is invalid'
      using errcode = 'OGA06';
  end if;

  v_diary := public.diary_find(p_diary);
  v_participate := public.diary_allows(p_user, 'participate');

  return jsonb_build_object(
    'messages',
    coalesce(
      (
        select jsonb_agg(
          public.diary_message_json(page, p_user, v_diary.owner_id, v_participate)
          order by page.created_at desc, page.id desc
        )
        from public.diary_messages page
        where page.id in (
          select m.id
          from public.diary_messages m
          where m.diary_id = p_diary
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

create function public.diary_post_message(p_user uuid, p_diary uuid, p_text text)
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

  select * into v_diary from public.diaries where id = p_diary for update;

  insert into public.diary_messages (diary_id, author_id, body)
  values (p_diary, p_user, p_text)
  returning * into v_message;

  update public.diaries
  set last_activity_at = greatest(last_activity_at, v_message.created_at)
  where id = p_diary;

  return public.diary_message_json(v_message, p_user, v_diary.owner_id, true);
end;
$$;

-- PUT /diaries/{id}/messages/{messageId}: the author alone. The same text
-- changes nothing; an edit keeps the message's reports.
create function public.diary_edit_message(p_user uuid, p_diary uuid, p_message uuid, p_text text)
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

  if v_message.body <> p_text then
    update public.diary_messages
    set body = p_text, edited_at = date_trunc('milliseconds', now())
    where id = p_message
    returning * into v_message;
  end if;

  return public.diary_message_json(v_message, p_user, v_diary.owner_id, public.diary_allows(p_user, 'participate'));
end;
$$;

-- DELETE /diaries/{id}/messages/{messageId}: the author or the diary's
-- owner; the message's open reports close with it (reading 5).
create function public.diary_delete_message(p_user uuid, p_diary uuid, p_message uuid)
returns integer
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
  v_message := public.diary_find_message(p_diary, p_message);

  if v_message.author_id <> p_user and v_diary.owner_id <> p_user then
    raise exception 'only the author or the diary''s owner deletes a message'
      using errcode = 'OGA01';
  end if;

  perform 1 from public.diaries where id = p_diary for update;
  delete from public.diary_messages where id = p_message;
  perform public.diary_touch(p_diary);

  return 1;
end;
$$;

-- POST .../reports: participate, not the author; a repeat changes nothing
-- (reading 6), a closed report included.
create function public.diary_report_message(p_user uuid, p_diary uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.diary_messages;
begin
  perform public.diary_require(p_user, 'view');
  perform public.diary_find(p_diary);
  v_message := public.diary_find_message(p_diary, p_message);
  perform public.diary_require(p_user, 'participate');

  if v_message.author_id = p_user then
    raise exception 'an author cannot report their own message'
      using errcode = 'OGA01';
  end if;

  insert into public.diary_reports (message_id, reporter_id) values (p_message, p_user)
  on conflict (message_id, reporter_id) do nothing;

  return 1;
end;
$$;

-- Admins ---------------------------------------------------------------------

-- GET /admin/reports: every message with an open report, the most recently
-- reported first (reading 6), with its author's account id and whether the
-- author holds admin now (reading 7).
create function public.diary_admin_reports(p_actor uuid)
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
        select jsonb_agg(entry.body order by entry.last_reported_at desc, entry.message_id)
        from (
          select
            m.id as message_id,
            max(r.reported_at) as last_reported_at,
            jsonb_build_object(
              'messageId', m.id,
              'diary', jsonb_build_object('id', d.id, 'title', d.title),
              'author', jsonb_build_object(
                'accountId', m.author_id,
                'nickname', (select p.nickname from public.profiles p where p.user_id = m.author_id),
                'isAdmin', public.access_holds_admin(m.author_id)
              ),
              'text', m.body,
              'sentAt', public.access_instant(m.created_at),
              'firstReportedAt', public.access_instant(min(r.reported_at)),
              'lastReportedAt', public.access_instant(max(r.reported_at)),
              'reporters', coalesce(
                jsonb_agg(rp.nickname order by r.reported_at, rp.nickname) filter (where rp.nickname is not null),
                '[]'::jsonb
              )
            ) as body
          from public.diary_reports r
          join public.diary_messages m on m.id = r.message_id
          join public.diaries d on d.id = m.diary_id
          left join public.profiles rp on rp.user_id = r.reporter_id
          where r.resolution_id is null
          group by m.id, d.id
        ) entry
      ),
      '[]'::jsonb
    )
  );
end;
$$;

-- POST /admin/reports/{messageId}/ignore: closes the reports; the message stays.
create function public.diary_admin_ignore(p_actor uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);
  perform public.diary_resolve_reports(p_actor, p_message, 'ignored', '{}'::jsonb);

  return 1;
end;
$$;

-- POST /admin/reports/{messageId}/delete-message: closes the reports and
-- deletes the message for good.
create function public.diary_admin_delete_message(p_actor uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_diary uuid;
begin
  perform public.access_require_admin(p_actor);
  perform public.diary_resolve_reports(p_actor, p_message, 'message-deleted', '{}'::jsonb);

  delete from public.diary_messages where id = p_message returning diary_id into v_diary;
  perform public.diary_touch(v_diary);

  return 1;
end;
$$;

-- POST /admin/reports/{messageId}/suspend: sets the author's standing through
-- admin_set_account_standing, the function of PUT /admin/access/accounts/{id}/
-- standing (7d and 30d: suspended until then; none: banned), which refuses
-- the actor (OGA03) and another admin (OGA10) and ends the author's sessions;
-- closes the reports; deletes the message too when p_delete_message (reading
-- 7). All in one transaction, under the staff functions' lock.
create function public.diary_admin_suspend(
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
  v_message public.diary_messages;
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

  perform public.diary_lock_open_reports(p_message);
  select * into v_message from public.diary_messages where id = p_message;
  perform public.access_require_other_member(p_actor, v_message.author_id);
  perform public.admin_set_account_standing(
    p_actor,
    v_message.author_id,
    v_state,
    v_until,
    p_reason,
    (public.access_account_row(v_message.author_id)).standing
  );
  perform public.diary_resolve_reports(
    p_actor,
    p_message,
    'author-suspended',
    jsonb_build_object('duration', p_duration, 'messageDeleted', p_delete_message)
  );

  if p_delete_message then
    delete from public.diary_messages where id = p_message;
    perform public.diary_touch(v_message.diary_id);
  end if;

  return 1;
end;
$$;

-- Public, read-only ---------------------------------------------------------

-- GET /diaries/public: the public diaries, as diary_list orders and searches them.
create function public.diary_public_list(
  p_query text,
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
  perform public.diary_check_limit(p_limit);

  if p_query is null or (p_after_at is null) <> (p_after_id is null) then
    raise exception 'the list request is invalid'
      using errcode = 'OGA06';
  end if;

  return jsonb_build_object(
    'diaries',
    coalesce(
      (
        select jsonb_agg(public.diary_public_json(page) order by page.last_activity_at desc, page.id desc)
        from public.diaries page
        where page.id in (
          select d.id
          from public.diaries d
          left join public.profiles o on o.user_id = d.owner_id
          where d.visibility = 'public'
            and (strpos(d.search_text, p_query) > 0 or strpos(coalesce(o.nickname, ''), p_query) > 0)
            and (p_after_at is null or (d.last_activity_at, d.id) < (p_after_at, p_after_id))
          order by d.last_activity_at desc, d.id desc
          limit p_limit
        )
      ),
      '[]'::jsonb
    )
  );
end;
$$;

-- A public diary, or OGA02: a members-only diary reads as one that never
-- existed (reading 4).
create function public.diary_public_find(p_diary uuid)
returns public.diaries
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_diary public.diaries;
begin
  select * into v_diary from public.diaries where id = p_diary and visibility = 'public';

  if not found then
    raise exception 'no such public diary'
      using errcode = 'OGA02';
  end if;

  return v_diary;
end;
$$;

create function public.diary_public_get(p_diary uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return public.diary_public_json(public.diary_public_find(p_diary));
end;
$$;

create function public.diary_public_messages(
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

revoke all on function public.diary_allows(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.diary_require(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.diary_require_nickname(uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_check_limit(integer) from public, anon, authenticated, service_role;
revoke all on function public.diary_find(uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_find_message(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_touch(uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_write_strains(uuid, text[]) from public, anon, authenticated, service_role;
revoke all on function public.diary_strains_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_json(public.diaries, uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_public_json(public.diaries) from public, anon, authenticated, service_role;
revoke all on function public.diary_message_json(public.diary_messages, uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.diary_public_message_json(public.diary_messages) from public, anon, authenticated, service_role;
revoke all on function public.diary_lock_open_reports(uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_resolve_reports(uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.diary_public_find(uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_list(uuid, boolean, text, timestamptz, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.diary_get(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_create(uuid, text, text[], text, text) from public, anon, authenticated, service_role;
revoke all on function public.diary_update(uuid, uuid, text, text[], text, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.diary_delete(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_get_pinned(uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_set_pin(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.diary_mark_read(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_list_messages(uuid, uuid, timestamptz, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.diary_post_message(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.diary_edit_message(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.diary_delete_message(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_report_message(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_admin_reports(uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_admin_ignore(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_admin_delete_message(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_admin_suspend(uuid, uuid, text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.diary_public_list(text, timestamptz, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.diary_public_get(uuid) from public, anon, authenticated, service_role;
revoke all on function public.diary_public_messages(uuid, timestamptz, uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.diary_list(uuid, boolean, text, timestamptz, uuid, integer) to service_role;
grant execute on function public.diary_get(uuid, uuid) to service_role;
grant execute on function public.diary_create(uuid, text, text[], text, text) to service_role;
grant execute on function public.diary_update(uuid, uuid, text, text[], text, text, timestamptz) to service_role;
grant execute on function public.diary_delete(uuid, uuid) to service_role;
grant execute on function public.diary_get_pinned(uuid) to service_role;
grant execute on function public.diary_set_pin(uuid, uuid, boolean) to service_role;
grant execute on function public.diary_mark_read(uuid, uuid) to service_role;
grant execute on function public.diary_list_messages(uuid, uuid, timestamptz, uuid, integer) to service_role;
grant execute on function public.diary_post_message(uuid, uuid, text) to service_role;
grant execute on function public.diary_edit_message(uuid, uuid, uuid, text) to service_role;
grant execute on function public.diary_delete_message(uuid, uuid, uuid) to service_role;
grant execute on function public.diary_report_message(uuid, uuid, uuid) to service_role;
grant execute on function public.diary_admin_reports(uuid) to service_role;
grant execute on function public.diary_admin_ignore(uuid, uuid) to service_role;
grant execute on function public.diary_admin_delete_message(uuid, uuid) to service_role;
grant execute on function public.diary_admin_suspend(uuid, uuid, text, text, boolean) to service_role;
grant execute on function public.diary_public_list(text, timestamptz, uuid, integer) to service_role;
grant execute on function public.diary_public_get(uuid) to service_role;
grant execute on function public.diary_public_messages(uuid, timestamptz, uuid, integer) to service_role;

notify pgrst, 'reload schema';
