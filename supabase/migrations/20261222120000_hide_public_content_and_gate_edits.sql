-- Security audit of 2026-12-11, findings M5 and B2.
--
-- M5: the public diary routes served the diaries and messages of accounts
-- that were deactivated, suspended or banned. A public reader now sees a
-- diary only while its owner is active and in standing ok, and a message
-- only while its author is; anything else reads as one that never existed
-- (the same OGA02 and the same 404). Members keep reading as before.
--
-- B2: an author kept editing their messages after losing participate. A
-- diary edit now needs participate on diarios, and a discussion edit
-- participate or moderate on the forum, the same as writing one.

-- Whether an account's content may be shown to the public now: an active
-- account in standing ok (an expired suspension counts as ok). An account
-- with no status row is not shown.
create function public.diary_public_author(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.account_status s where s.user_id = p_user and s.is_active)
    and (public.access_account_row(p_user)).standing = 'ok';
$$;

-- A public diary of a listed owner, or OGA02.
create or replace function public.diary_public_find(p_diary uuid)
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

  if not found or not public.diary_public_author(v_diary.owner_id) then
    raise exception 'no such public diary'
      using errcode = 'OGA02';
  end if;

  return v_diary;
end;
$$;

-- GET /diaries/public: the public diaries of listed owners.
create or replace function public.diary_public_list(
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
            and public.diary_public_author(d.owner_id)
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

-- GET /diaries/public/{id}/messages: the messages of listed authors.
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

-- GET /diaries/public/{id}/changes: the new messages of listed authors.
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
        and public.diary_public_author(m.author_id)
    ),
    public.diary_feed_deleted_ids(p_diary, p_since)
  );
end;
$$;

-- PUT /diaries/{id}/messages/{messageId}: the author, holding participate.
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

  if v_message.body <> p_text then
    update public.diary_messages
    set body = p_text, edited_at = date_trunc('milliseconds', now())
    where id = p_message
    returning * into v_message;
  end if;

  return public.diary_message_json(v_message, p_user, v_diary.owner_id, true);
end;
$$;

-- PUT /discussions/{id}/messages/{messageId}: the author, holding
-- participate or moderate on the forum, as for a reply.
create or replace function public.discussion_edit_message(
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
  v_participate boolean;
  v_moderate boolean;
begin
  v_discussion := public.discussion_find(p_user, p_discussion);
  perform public.discussion_find_message(p_discussion, p_message);

  select * into v_message from public.discussion_messages where id = p_message for update;

  if v_message.author_id <> p_user or v_message.removed_at is not null then
    raise exception 'only the author edits a message'
      using errcode = 'OGA01';
  end if;

  v_participate := public.discussion_allows(p_user, v_discussion.forum_id, 'participate');
  v_moderate := public.discussion_allows(p_user, v_discussion.forum_id, 'moderate');

  if not v_participate and not v_moderate then
    raise exception 'the account cannot write in this forum'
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

  return public.discussion_message_json(v_message, p_user, v_discussion.locked, v_participate, v_moderate);
end;
$$;

revoke all on function public.diary_public_author(uuid) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
