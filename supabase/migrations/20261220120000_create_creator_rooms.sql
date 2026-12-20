-- Parceiros, round 5: the creators' rooms (og-lab-fe contracts/creator-rooms/v1;
-- contracts/partners/v1, readings chosen 12; contracts/diaries/v1, readings
-- chosen 18). A space of «Criadores de conteúdo» is a chat room, not a
-- showcase: the creator and every member who views the section write in the
-- room of a published, unpaused space; the author edits and deletes their
-- message, the space's owner deletes any message of their room, and a
-- reported message reaches the admins' queue.
--
-- The room's feed copies the diaries' (20261211120100 and 20261212120000):
-- partner_room_messages with a feed version kept by triggers, the deleted ids
-- kept 30 days, and reports closed by an admin's resolution. Every function
-- decides view on parceiros.criadores again through partner_find_listed, so
-- a paused, unpublished or hidden space reads as no room (OGA02).
--
-- A creator's content has no coupons and no products any more: the rows of
-- both versions are deleted here, and a trigger refuses new ones (OGA06,
-- invalid-input; the backend refuses them first). A summary gains
-- lastMessage, the newest message of the room, null outside criadores.
--
-- Additive (expand/contract): report_admin_list stays as it is, because the
-- Worker version before this one reads it and refuses an entry of an unknown
-- source; the new queue is report_admin_entries. report_admin_ignore,
-- report_admin_delete_message and report_admin_suspend keep their signatures
-- and only gain the room branch, which the Worker before this one never
-- reaches, since it never lists a room message. partner_summary_json only
-- gains a key, which that Worker does not read.

alter table public.access_audit_log
  drop constraint access_audit_log_action_known;

alter table public.access_audit_log
  add constraint access_audit_log_action_known check (
    action in (
      'account_created',
      'account_renamed',
      'account_deactivated',
      'account_reactivated',
      'password_reset',
      'account_roles_changed',
      'role_created',
      'role_renamed',
      'role_deleted',
      'live_class_roles_changed',
      'operator_grant_admin',
      'access_rule_changed',
      'level_thresholds_changed',
      'account_level_changed',
      'account_plan_changed',
      'account_standing_changed',
      'account_progression_changed',
      'account_xp_adjusted',
      'account_override_added',
      'account_override_removed',
      'profile_nickname_changed',
      'profile_renamed',
      'profile_pronoun_changed',
      'profile_password_changed',
      'home_notice_created',
      'home_notice_edited',
      'home_notice_deleted',
      'home_rules_published',
      'diary_settings_changed',
      'diary_deleted',
      'diary_report_ignored',
      'diary_report_message_deleted',
      'diary_report_author_suspended',
      'discussion_locked',
      'discussion_unlocked',
      'discussion_featured',
      'discussion_unfeatured',
      'discussion_moved',
      'discussion_removed',
      'discussion_message_removed',
      'discussion_report_ignored',
      'discussion_report_author_suspended',
      'partner_approved',
      'partner_refused',
      'partner_paused',
      'partner_unpaused',
      'partner_report_ignored',
      'partner_report_paused',
      'room_report_ignored',
      'room_report_message_deleted',
      'room_report_author_suspended'
    )
  );

-- No coupons and no products in a creator's content (readings chosen 12). ----

delete from public.partner_coupons
where space_id in (select id from public.partner_spaces where section_id = 'criadores');

delete from public.partner_products
where space_id in (select id from public.partner_spaces where section_id = 'criadores');

create function public.partner_refuse_creator_items()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.partner_spaces where id = new.space_id and section_id = 'criadores') then
    raise exception 'a creator''s space has no coupons and no products'
      using errcode = 'OGA06';
  end if;

  return new;
end;
$$;

create trigger partner_coupons_not_for_creators
  before insert on public.partner_coupons
  for each row execute function public.partner_refuse_creator_items();

create trigger partner_products_not_for_creators
  before insert on public.partner_products
  for each row execute function public.partner_refuse_creator_items();

-- The rooms' messages -----------------------------------------------------------

-- A room's feed: text only, 1 to 4000 characters. A deleted message is gone.
-- feed_version is the version at which it was last posted or edited.
create table public.partner_room_messages (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null
    references public.partner_spaces (id) on delete cascade,
  author_id uuid not null
    references auth.users (id) on delete cascade,
  body text not null
    constraint partner_room_messages_body_length check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  edited_at timestamptz,
  feed_version bigint not null default 0
);

comment on table public.partner_room_messages is
  'The messages of each creator''s room. Read by the backend under the service role; written only by the room functions.';

create index partner_room_messages_feed_idx on public.partner_room_messages (space_id, created_at desc, id desc);
create index partner_room_messages_author_idx on public.partner_room_messages (author_id);
create index partner_room_messages_feed_version_idx on public.partner_room_messages (space_id, feed_version);

alter table public.partner_room_messages enable row level security;
revoke all on table public.partner_room_messages from public, anon, authenticated, service_role;
grant select on table public.partner_room_messages to service_role;

-- A room's feed version and floor; a room with no row is at version 0.
create table public.partner_room_feed_heads (
  space_id uuid primary key
    references public.partner_spaces (id) on delete cascade,
  version bigint not null
    constraint partner_room_feed_heads_version_positive check (version > 0),
  floor bigint not null default 0
    constraint partner_room_feed_heads_floor_range check (floor between 0 and version)
);

comment on table public.partner_room_feed_heads is
  'Each room''s feed version (creator rooms v1, reading 3). Read by the backend under the service role; written only by the partner_room_messages triggers.';

alter table public.partner_room_feed_heads enable row level security;
revoke all on table public.partner_room_feed_heads from public, anon, authenticated, service_role;
grant select on table public.partner_room_feed_heads to service_role;

-- Each deleted message's id, with the version its deletion made, kept 30 days.
create table public.partner_room_feed_deletions (
  space_id uuid not null
    references public.partner_spaces (id) on delete cascade,
  version bigint not null,
  message_id uuid not null,
  deleted_at timestamptz not null default date_trunc('milliseconds', now()),
  primary key (space_id, version)
);

comment on table public.partner_room_feed_deletions is
  'The ids of deleted room messages, kept 30 days for the feed changes. Read by the backend under the service role; written only by the partner_room_messages triggers.';

create index partner_room_feed_deletions_age_idx on public.partner_room_feed_deletions (space_id, deleted_at);

alter table public.partner_room_feed_deletions enable row level security;
revoke all on table public.partner_room_feed_deletions from public, anon, authenticated, service_role;
grant select on table public.partner_room_feed_deletions to service_role;

-- How an admin closed a room message's open reports. No foreign keys, so the
-- record outlives the message, the space and the accounts it names.
create table public.partner_room_report_resolutions (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null,
  space_id uuid not null,
  author_id uuid not null,
  admin_id uuid not null,
  action text not null
    constraint partner_room_report_resolutions_action_known check (
      action in ('ignored', 'message-deleted', 'author-suspended')
    ),
  reports integer not null
    constraint partner_room_report_resolutions_reports_positive check (reports >= 1),
  resolved_at timestamptz not null default now()
);

comment on table public.partner_room_report_resolutions is
  'Each admin resolution of a reported room message. Read by the backend under the service role; written only by the room functions.';

alter table public.partner_room_report_resolutions enable row level security;
revoke all on table public.partner_room_report_resolutions from public, anon, authenticated, service_role;
grant select on table public.partner_room_report_resolutions to service_role;

-- A report has no reason; one per reporter and message, open until a
-- resolution closes it; deleting the message deletes its reports.
create table public.partner_room_reports (
  message_id uuid not null
    references public.partner_room_messages (id) on delete cascade,
  reporter_id uuid not null
    references auth.users (id) on delete cascade,
  reported_at timestamptz not null default date_trunc('milliseconds', now()),
  resolution_id uuid
    references public.partner_room_report_resolutions (id),
  primary key (message_id, reporter_id)
);

comment on table public.partner_room_reports is
  'The members'' reports of room messages. Read by the backend under the service role; written only by the room functions.';

create index partner_room_reports_open_idx on public.partner_room_reports (message_id) where resolution_id is null;
create index partner_room_reports_reporter_idx on public.partner_room_reports (reporter_id);
create index partner_room_reports_resolution_idx on public.partner_room_reports (resolution_id);

alter table public.partner_room_reports enable row level security;
revoke all on table public.partner_room_reports from public, anon, authenticated, service_role;
grant select on table public.partner_room_reports to service_role;

-- The feed version, as the diaries keep theirs --------------------------------

create function public.partner_room_feed_next(p_space uuid)
returns bigint
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.partner_room_feed_heads as h (space_id, version)
  values (p_space, 1)
  on conflict (space_id) do update set version = h.version + 1
  returning h.version;
$$;

create function public.partner_room_feed_stamp()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  new.feed_version := public.partner_room_feed_next(new.space_id);

  return new;
end;
$$;

-- After a message is deleted: its id joins the deletions with the next
-- version; deletions older than 30 days are forgotten, raising the floor.
-- When the whole space is being deleted (the cascade), nothing is kept.
create function public.partner_room_feed_forget()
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
  if not exists (select 1 from public.partner_spaces where id = old.space_id) then
    return null;
  end if;

  v_version := public.partner_room_feed_next(old.space_id);

  insert into public.partner_room_feed_deletions (space_id, version, message_id)
  values (old.space_id, v_version, old.id);

  with forgotten as (
    delete from public.partner_room_feed_deletions
    where space_id = old.space_id and deleted_at < now() - interval '30 days'
    returning version
  )
  select max(version) into v_forgotten from forgotten;

  if v_forgotten is not null then
    update public.partner_room_feed_heads
    set floor = greatest(floor, v_forgotten)
    where space_id = old.space_id;
  end if;

  return null;
end;
$$;

create trigger partner_room_messages_feed_posted
  before insert on public.partner_room_messages
  for each row execute function public.partner_room_feed_stamp();

create trigger partner_room_messages_feed_edited
  before update of body, edited_at on public.partner_room_messages
  for each row
  when (old.body is distinct from new.body or old.edited_at is distinct from new.edited_at)
  execute function public.partner_room_feed_stamp();

create trigger partner_room_messages_feed_deleted
  after delete on public.partner_room_messages
  for each row execute function public.partner_room_feed_forget();

-- Helpers --------------------------------------------------------------------

-- An open room p_user may view: a published, unpaused space of criadores in
-- a section the account views, or OGA02.
create function public.partner_room_find(p_user uuid, p_space uuid)
returns public.partner_spaces
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces := public.partner_find_listed(p_user, p_space);
begin
  if v_space.section_id <> 'criadores' then
    raise exception 'no such room'
      using errcode = 'OGA02';
  end if;

  return v_space;
end;
$$;

-- The message of that room, or OGA02.
create function public.partner_room_find_message(p_space uuid, p_message uuid)
returns public.partner_room_messages
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_message public.partner_room_messages;
begin
  select * into v_message from public.partner_room_messages where id = p_message and space_id = p_space;

  if not found then
    raise exception 'no such message'
      using errcode = 'OGA02';
  end if;

  return v_message;
end;
$$;

-- A message as p_reader reads it in a room owned by p_owner.
create function public.partner_room_message_json(
  p_message public.partner_room_messages,
  p_reader uuid,
  p_owner uuid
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
    'isCreator', p_message.author_id = p_owner,
    'text', p_message.body,
    'createdAt', public.access_instant(p_message.created_at),
    'editedAt', case when p_message.edited_at is null then null else public.access_instant(p_message.edited_at) end,
    'canEdit', p_message.author_id = p_reader,
    'canDelete', p_message.author_id = p_reader or p_owner = p_reader,
    'canReport', p_message.author_id <> p_reader
  );
$$;

-- The room's version and floor, 0 and 0 for a feed never changed.
create function public.partner_room_feed_state(p_space uuid, out version bigint, out floor bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(max(h.version), 0), coalesce(max(h.floor), 0)
  from public.partner_room_feed_heads h
  where h.space_id = p_space;
$$;

-- Whether more than p_limit messages and deletions changed after p_since.
create function public.partner_room_feed_overflows(p_space uuid, p_since bigint, p_limit integer)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
    (select count(*) from (
      select 1 from public.partner_room_messages m
      where m.space_id = p_space and m.feed_version > p_since
      limit p_limit + 1
    ) changed)
    + (select count(*) from (
      select 1 from public.partner_room_feed_deletions d
      where d.space_id = p_space and d.version > p_since
      limit p_limit + 1
    ) deleted)
  ) > p_limit;
$$;

-- The open reports of a room message, locked, or OGA02 when it has none.
create function public.partner_room_lock_open_reports(p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform 1 from public.partner_room_messages where id = p_message for update;

  select count(*)::integer into v_count
  from (
    select 1 from public.partner_room_reports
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

-- Records a resolution of a room message's open reports, closes them, and
-- writes the audit row with the admin and the action.
create function public.partner_room_resolve_reports(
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
  v_message public.partner_room_messages;
  v_count integer;
  v_resolution uuid;
begin
  v_count := public.partner_room_lock_open_reports(p_message);
  select * into v_message from public.partner_room_messages where id = p_message;

  insert into public.partner_room_report_resolutions (message_id, space_id, author_id, admin_id, action, reports)
  values (v_message.id, v_message.space_id, v_message.author_id, p_actor, p_action, v_count)
  returning id into v_resolution;

  update public.partner_room_reports
  set resolution_id = v_resolution
  where message_id = p_message and resolution_id is null;

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_actor,
    case p_action
      when 'ignored' then 'room_report_ignored'
      when 'message-deleted' then 'room_report_message_deleted'
      else 'room_report_author_suspended'
    end,
    v_message.author_id,
    jsonb_build_object('messageId', v_message.id, 'spaceId', v_message.space_id, 'reports', v_count) || p_details
  );
end;
$$;

-- A summary gains lastMessage (partners v1, «The model»): the room's newest
-- message, null for a room with none and for every other section.
create or replace function public.partner_summary_json(p_space public.partner_spaces)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_space.id,
    'section', public.partner_section_json(p_space.section_id),
    'name', c.name,
    'headline', c.headline,
    'imageUrl', null,
    'bestCoupon', (
      select jsonb_build_object('percent', x.percent, 'code', x.code)
      from public.partner_coupons x
      where x.space_id = p_space.id
        and x.version = 'published'
        and (x.valid_until is null or x.valid_until >= public.partner_today())
      order by x.percent desc, x.position
      limit 1
    ),
    'lastMessage', (
      select jsonb_build_object('text', m.body, 'createdAt', public.access_instant(m.created_at))
      from public.partner_room_messages m
      where m.space_id = p_space.id
      order by m.created_at desc, m.id desc
      limit 1
    )
  )
  from public.partner_contents c
  where c.space_id = p_space.id and c.version = 'published';
$$;

-- Members ----------------------------------------------------------------------

-- GET /partners/{id}/messages: newest first, before the cursor; the backend
-- turns the page oldest first (reading 2).
create function public.partner_room_messages_page(
  p_user uuid,
  p_space uuid,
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
  v_space public.partner_spaces;
begin
  perform public.partner_check_limit(p_limit);

  if (p_before_at is null) <> (p_before_id is null) then
    raise exception 'the cursor is invalid'
      using errcode = 'OGA06';
  end if;

  v_space := public.partner_room_find(p_user, p_space);

  return jsonb_build_object(
    'messages',
    coalesce(
      (
        select jsonb_agg(
          public.partner_room_message_json(page, p_user, v_space.owner_id)
          order by page.created_at desc, page.id desc
        )
        from public.partner_room_messages page
        where page.id in (
          select m.id
          from public.partner_room_messages m
          where m.space_id = p_space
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

-- GET /partners/{id}/messages/changes (reading 3).
create function public.partner_room_changes(p_user uuid, p_space uuid, p_since bigint, p_limit integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
  v_state record;
begin
  perform public.partner_check_limit(p_limit);

  if p_since < 0 then
    raise exception 'the feed version is invalid'
      using errcode = 'OGA06';
  end if;

  v_space := public.partner_room_find(p_user, p_space);
  v_state := public.partner_room_feed_state(p_space);

  if p_since is null then
    return public.diary_feed_body(v_state.version, false, null, null);
  end if;

  if p_since < v_state.floor or p_since > v_state.version or public.partner_room_feed_overflows(p_space, p_since, p_limit) then
    return public.diary_feed_body(v_state.version, true, null, null);
  end if;

  return public.diary_feed_body(
    v_state.version,
    false,
    (
      select jsonb_agg(
        public.partner_room_message_json(m, p_user, v_space.owner_id)
        order by m.created_at, m.id
      )
      from public.partner_room_messages m
      where m.space_id = p_space and m.feed_version > p_since
    ),
    (
      select coalesce(array_agg(d.message_id order by d.version), array[]::uuid[])
      from public.partner_room_feed_deletions d
      where d.space_id = p_space and d.version > p_since
    )
  );
end;
$$;

-- POST /partners/{id}/messages: view, and a nickname (reading 1).
create function public.partner_room_post(p_user uuid, p_space uuid, p_text text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
  v_message public.partner_room_messages;
begin
  v_space := public.partner_room_find(p_user, p_space);
  perform public.diary_require_nickname(p_user);

  insert into public.partner_room_messages (space_id, author_id, body)
  values (p_space, p_user, p_text)
  returning * into v_message;

  return public.partner_room_message_json(v_message, p_user, v_space.owner_id);
end;
$$;

-- PUT /partners/{id}/messages/{messageId}: the author alone. The same text
-- changes nothing; an edit keeps the message's reports.
create function public.partner_room_edit(p_user uuid, p_space uuid, p_message uuid, p_text text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
  v_message public.partner_room_messages;
begin
  v_space := public.partner_room_find(p_user, p_space);
  perform public.partner_room_find_message(p_space, p_message);

  select * into v_message from public.partner_room_messages where id = p_message for update;

  if v_message.author_id <> p_user then
    raise exception 'only the author edits a message'
      using errcode = 'OGA01';
  end if;

  if v_message.body <> p_text then
    update public.partner_room_messages
    set body = p_text, edited_at = date_trunc('milliseconds', now())
    where id = p_message
    returning * into v_message;
  end if;

  return public.partner_room_message_json(v_message, p_user, v_space.owner_id);
end;
$$;

-- DELETE /partners/{id}/messages/{messageId}: the author or the space's
-- owner; the message's open reports close with it (reading 4).
create function public.partner_room_delete(p_user uuid, p_space uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
  v_message public.partner_room_messages;
begin
  v_space := public.partner_room_find(p_user, p_space);
  v_message := public.partner_room_find_message(p_space, p_message);

  if v_message.author_id <> p_user and v_space.owner_id <> p_user then
    raise exception 'only the author or the room''s owner deletes a message'
      using errcode = 'OGA01';
  end if;

  delete from public.partner_room_messages where id = p_message;

  return 1;
end;
$$;

-- POST .../reports: view, not the author; a repeat changes nothing
-- (reading 5), a closed report included.
create function public.partner_room_report(p_user uuid, p_space uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.partner_room_messages;
begin
  perform public.partner_room_find(p_user, p_space);
  v_message := public.partner_room_find_message(p_space, p_message);

  if v_message.author_id = p_user then
    raise exception 'an author cannot report their own message'
      using errcode = 'OGA01';
  end if;

  insert into public.partner_room_reports (message_id, reporter_id) values (p_message, p_user)
  on conflict (message_id, reporter_id) do nothing;

  return 1;
end;
$$;

-- Admins ---------------------------------------------------------------------

-- GET /admin/reports since readings chosen 18: report_admin_list's entries
-- and one room message entry per room message with an open report, the most
-- recently reported first (ties by the entry's id). The room is named by its
-- space's published name, paused or not.
create function public.report_admin_entries(p_actor uuid)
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
            e.body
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

-- The room branch of the queue's three actions, as the diaries' are.
create function public.partner_room_admin_ignore(p_actor uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);
  perform public.partner_room_resolve_reports(p_actor, p_message, 'ignored', '{}'::jsonb);

  return 1;
end;
$$;

create function public.partner_room_admin_delete_message(p_actor uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);
  perform public.partner_room_resolve_reports(p_actor, p_message, 'message-deleted', '{}'::jsonb);

  delete from public.partner_room_messages where id = p_message;

  return 1;
end;
$$;

create function public.partner_room_admin_suspend(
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
  v_message public.partner_room_messages;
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

  perform public.partner_room_lock_open_reports(p_message);
  select * into v_message from public.partner_room_messages where id = p_message;
  perform public.access_require_other_member(p_actor, v_message.author_id);
  perform public.admin_set_account_standing(
    p_actor,
    v_message.author_id,
    v_state,
    v_until,
    p_reason,
    (public.access_account_row(v_message.author_id)).standing
  );
  perform public.partner_room_resolve_reports(
    p_actor,
    p_message,
    'author-suspended',
    jsonb_build_object('duration', p_duration, 'messageDeleted', p_delete_message)
  );

  if p_delete_message then
    delete from public.partner_room_messages where id = p_message;
  end if;

  return 1;
end;
$$;

-- POST /admin/reports/{messageId}/ignore, delete-message and suspend: as
-- before, with the room branch first (readings chosen 18).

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

revoke all on function public.partner_refuse_creator_items() from public, anon, authenticated, service_role;
revoke all on function public.partner_room_feed_next(uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_feed_stamp() from public, anon, authenticated, service_role;
revoke all on function public.partner_room_feed_forget() from public, anon, authenticated, service_role;
revoke all on function public.partner_room_find(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_find_message(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_message_json(public.partner_room_messages, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_feed_state(uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_feed_overflows(uuid, bigint, integer) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_lock_open_reports(uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_resolve_reports(uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_messages_page(uuid, uuid, timestamptz, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_changes(uuid, uuid, bigint, integer) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_post(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_edit(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_delete(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_report(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_entries(uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_admin_ignore(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_admin_delete_message(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_room_admin_suspend(uuid, uuid, text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.partner_summary_json(public.partner_spaces) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_ignore(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_delete_message(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_suspend(uuid, uuid, text, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.partner_room_messages_page(uuid, uuid, timestamptz, uuid, integer) to service_role;
grant execute on function public.partner_room_changes(uuid, uuid, bigint, integer) to service_role;
grant execute on function public.partner_room_post(uuid, uuid, text) to service_role;
grant execute on function public.partner_room_edit(uuid, uuid, uuid, text) to service_role;
grant execute on function public.partner_room_delete(uuid, uuid, uuid) to service_role;
grant execute on function public.partner_room_report(uuid, uuid, uuid) to service_role;
grant execute on function public.report_admin_entries(uuid) to service_role;
grant execute on function public.report_admin_ignore(uuid, uuid) to service_role;
grant execute on function public.report_admin_delete_message(uuid, uuid) to service_role;
grant execute on function public.report_admin_suspend(uuid, uuid, text, text, boolean) to service_role;

notify pgrst, 'reload schema';
