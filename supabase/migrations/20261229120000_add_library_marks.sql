-- The Biblioteca's marks, notes, pinned topics and search (the plan's phase
-- 5, 2026-12-29; og-lab-fe contracts/library/v1, readings chosen 14 to 16):
--   - library_marks keeps each reader's marks: one passage of one block, its
--     words (quote), a colour, a note and, for a pinned topic, its name. The
--     account's erasure, a chapter's or a text's deletion delete them by
--     cascade; a block's deletion leaves them, with no block;
--   - the library_*_mark functions and library_notebook answer the reader's
--     own marks only, never anyone else's, admins included; they need
--     biblioteca participate (OGA01), and a text the reader reads (OGA02);
--   - library_search finds the blocks of a text whose Portuguese words match
--     a query, through the search vector and its GIN index of 20261228150000;
--   - account_export, as 20261228203117 wrote it, gains libraryMarks before
--     betaReports.
--
-- Additive: a new table and functions, and one function replaced with its
-- signature; the Worker before this one calls none of the new ones.

create table public.library_marks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null
    references auth.users (id) on delete cascade,
  text_id uuid not null
    references public.library_texts (id) on delete cascade,
  chapter_id uuid not null
    references public.library_chapters (id) on delete cascade,
  block_id uuid
    references public.library_blocks (id) on delete set null,
  start_offset integer not null
    constraint library_marks_start check (start_offset >= 0),
  end_offset integer not null,
  quote text not null
    constraint library_marks_quote check (char_length(quote) between 1 and 2000),
  color text not null
    constraint library_marks_color check (color in ('importante', 'definicao', 'duvida', 'revisar')),
  note text not null default ''
    constraint library_marks_note check (char_length(note) <= 2000),
  topic text
    constraint library_marks_topic check (topic is null or char_length(topic) between 1 and 80),
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  updated_at timestamptz not null default date_trunc('milliseconds', now()),
  constraint library_marks_end check (end_offset > start_offset and end_offset <= 40000)
);

comment on table public.library_marks is
  'A reader''s own marks in the Biblioteca (library v1, readings chosen 14): only its reader ever reads them.';

create index library_marks_user_idx on public.library_marks (user_id, text_id);
create index library_marks_chapter_idx on public.library_marks (chapter_id);
create index library_marks_block_idx on public.library_marks (block_id) where block_id is not null;

alter table public.library_marks enable row level security;
revoke all on table public.library_marks from public, anon, authenticated, service_role;
grant select on table public.library_marks to service_role;

-- OGA01 unless the account may mark, note and pin (biblioteca participate).
create function public.library_require_participate(p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.library_allows(p_user, 'participate') then
    raise exception 'the account cannot mark'
      using errcode = 'OGA01';
  end if;
end;
$$;

-- A mark as the contract writes it: changed when its block is gone or no
-- longer holds its words.
create function public.library_mark_json(p_mark public.library_marks)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_mark.id,
    'textId', p_mark.text_id,
    'chapterId', p_mark.chapter_id,
    'blockId', p_mark.block_id,
    'start', p_mark.start_offset,
    'end', p_mark.end_offset,
    'quote', p_mark.quote,
    'color', p_mark.color,
    'note', p_mark.note,
    'topic', p_mark.topic,
    'changed', not exists (
      select 1 from public.library_blocks b
      where b.id = p_mark.block_id and strpos(b.body, p_mark.quote) > 0
    ),
    'createdAt', public.access_instant(p_mark.created_at),
    'updatedAt', public.access_instant(p_mark.updated_at)
  );
$$;

-- GET /library/texts/{textId}/marks: the reader's marks in the chapters of
-- the text they can open, in reading order, a mark whose block is gone last
-- in its chapter (readings chosen 15).
create function public.library_list_marks(p_user uuid, p_text uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_text(p_user, p_text, false);
  v_all boolean;
begin
  perform public.library_require_participate(p_user);
  v_all := public.library_sees_all(p_user, v_text);

  return jsonb_build_object('marks', coalesce((
    select jsonb_agg(public.library_mark_json(m) order by c.position, b.position nulls last, m.start_offset, m.created_at, m.id)
    from public.library_marks m
    join public.library_chapters c on c.id = m.chapter_id
    left join public.library_blocks b on b.id = m.block_id
    where m.user_id = p_user and m.text_id = p_text and (v_all or c.status = 'published')
  ), '[]'::jsonb));
end;
$$;

-- GET /library/marks: every mark of the reader in a text and chapter they
-- can open now, by text (the text's newest updatedAt first), then in
-- reading order.
create function public.library_notebook(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.library_require_participate(p_user);

  return jsonb_build_object('marks', coalesce((
    select jsonb_agg(
      public.library_mark_json(x.m) || jsonb_build_object('textTitle', x.text_title, 'chapterTitle', x.chapter_title)
      order by x.text_updated desc, x.text_id, x.chapter_position, x.block_position nulls last, (x.m).start_offset, (x.m).created_at, (x.m).id
    )
    from (
      select m, t.id as text_id, t.title as text_title, c.title as chapter_title, c.position as chapter_position,
             b.position as block_position, t.updated_at as text_updated
      from public.library_marks m
      join public.library_texts t on t.id = m.text_id
      join public.library_chapters c on c.id = m.chapter_id
      left join public.library_blocks b on b.id = m.block_id
      where m.user_id = p_user
        and public.library_readable(p_user, t)
        and (c.status = 'published' or public.library_sees_all(p_user, t))
    ) as x
  ), '[]'::jsonb));
end;
$$;

-- POST /library/texts/{textId}/marks: a passage of a block of a chapter the
-- reader can open, that the block holds (OGA06 otherwise), at most 5,000
-- marks per reader (OGL01).
create function public.library_create_mark(
  p_user uuid,
  p_text uuid,
  p_chapter uuid,
  p_block uuid,
  p_start integer,
  p_end integer,
  p_quote text,
  p_color text,
  p_note text,
  p_topic text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_text(p_user, p_text, false);
  v_mark public.library_marks;
begin
  perform public.library_require_participate(p_user);
  perform public.library_find_chapter(p_user, v_text, p_chapter, false);

  if not exists (
    select 1 from public.library_blocks b
    where b.id = p_block and b.chapter_id = p_chapter and b.type <> 'image'
      and p_quote is not null and p_quote <> '' and strpos(b.body, p_quote) > 0
  ) then
    raise exception 'the block does not hold the passage'
      using errcode = 'OGA06';
  end if;

  -- One reader's marks are counted one save at a time.
  perform pg_advisory_xact_lock(hashtextextended('library_marks:' || p_user::text, 0));

  if (select count(*) from public.library_marks where user_id = p_user) >= 5000 then
    raise exception 'the reader has 5,000 marks'
      using errcode = 'OGL01';
  end if;

  begin
    insert into public.library_marks (user_id, text_id, chapter_id, block_id, start_offset, end_offset, quote, color, note, topic)
    values (p_user, p_text, p_chapter, p_block, p_start, p_end, p_quote, p_color, coalesce(p_note, ''), p_topic)
    returning * into v_mark;
  exception
    when check_violation or not_null_violation then
      raise exception 'the mark is invalid'
        using errcode = 'OGA06';
  end;

  return public.library_mark_json(v_mark);
end;
$$;

-- PUT /library/marks/{markId}: the colour, the note and the topic of the
-- reader's own mark (OGA02 for any other).
create function public.library_change_mark(p_user uuid, p_mark uuid, p_color text, p_note text, p_topic text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_mark public.library_marks;
begin
  perform public.library_require_participate(p_user);

  begin
    update public.library_marks
    set color = p_color, note = coalesce(p_note, ''), topic = p_topic, updated_at = date_trunc('milliseconds', now())
    where id = p_mark and user_id = p_user
    returning * into v_mark;
  exception
    when check_violation or not_null_violation then
      raise exception 'the mark is invalid'
        using errcode = 'OGA06';
  end;

  if v_mark.id is null then
    raise exception 'no such mark'
      using errcode = 'OGA02';
  end if;

  return public.library_mark_json(v_mark);
end;
$$;

-- DELETE /library/marks/{markId}: the reader's own mark (OGA02 for any other).
create function public.library_delete_mark(p_user uuid, p_mark uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.library_require_participate(p_user);

  delete from public.library_marks where id = p_mark and user_id = p_user;

  if not found then
    raise exception 'no such mark'
      using errcode = 'OGA02';
  end if;

  return 1;
end;
$$;

-- GET /library/texts/{textId}/search?q=: at most 50 blocks of the chapters
-- the reader can open whose Portuguese words match the query, in reading
-- order, each with up to 300 characters around the first match (readings
-- chosen 16).
create function public.library_search(p_user uuid, p_text uuid, p_query text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_text public.library_texts := public.library_find_text(p_user, p_text, false);
  v_all boolean := public.library_sees_all(p_user, v_text);
  v_query tsquery;
begin
  if p_query is null or char_length(p_query) not between 2 and 100 then
    raise exception 'the query is invalid'
      using errcode = 'OGA06';
  end if;

  v_query := websearch_to_tsquery('portuguese'::regconfig, p_query);

  if numnode(v_query) = 0 then
    return jsonb_build_object('results', '[]'::jsonb);
  end if;

  return jsonb_build_object('results', coalesce((
    select jsonb_agg(jsonb_build_object('chapterId', r.chapter_id, 'blockId', r.id, 'excerpt', r.excerpt) order by r.chapter_position, r.position)
    from (
      select b.id, b.chapter_id, b.position, c.position as chapter_position,
             left(ts_headline('portuguese'::regconfig, b.body, v_query, 'StartSel="", StopSel="", MaxWords=45, MinWords=20, ShortWord=2'), 300) as excerpt
      from public.library_blocks b
      join public.library_chapters c on c.id = b.chapter_id
      where c.text_id = p_text
        and (v_all or c.status = 'published')
        and b.search @@ v_query
      order by c.position, b.position
      limit 50
    ) as r
  ), '[]'::jsonb));
end;
$$;

-- The account_export of 20261228203117, with libraryMarks.
create or replace function public.account_export(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.profile_require_member(p_user);

  return jsonb_build_object(
    'format', 'oglab-export/1',
    'exportedAt', now(),
    'preferences', jsonb_build_object('activityMetrics', public.privacy_records_activity(p_user)),
    'legalAcceptances', coalesce((
      select jsonb_agg(jsonb_build_object(
        'termsVersion', l.terms_version,
        'privacyVersion', l.privacy_version,
        'adult', l.adult,
        'acceptedAt', l.accepted_at
      ) order by l.accepted_at, l.terms_version, l.privacy_version)
      from public.legal_acceptances l
      where l.user_id = p_user
    ), '[]'::jsonb),
    'account', (
      select jsonb_build_object(
        'email', u.email,
        'displayName', nullif(u.raw_app_meta_data ->> 'display_name', ''),
        'nickname', p.nickname,
        'pronoun', p.pronoun,
        'createdAt', u.created_at,
        'lastSignInAt', u.last_sign_in_at,
        'active', coalesce(s.is_active, false),
        'level', a.level_id,
        'plan', a.plan_id,
        'xp', a.xp,
        'standing', a.standing,
        'standingUntil', a.standing_until,
        'standingReason', a.standing_reason,
        'roles', coalesce((
          select jsonb_agg(jsonb_build_object('name', r.name, 'grantedAt', ur.granted_at) order by ur.granted_at, r.name)
          from public.user_roles ur
          join public.roles r on r.id = ur.role_id
          where ur.user_id = p_user
        ), '[]'::jsonb),
        'erasure', (
          select jsonb_build_object('requestedAt', e.requested_at, 'eraseAfter', e.erase_after, 'reason', e.reason)
          from public.account_erasures e
          where e.user_id = p_user
        )
      )
      from auth.users u
      left join public.profiles p on p.user_id = u.id
      left join public.account_status s on s.user_id = u.id
      left join public.account_access a on a.user_id = u.id
      where u.id = p_user
    ),
    'rulesAccepted', coalesce((
      select jsonb_agg(jsonb_build_object('version', h.version, 'acceptedAt', h.accepted_at) order by h.accepted_at)
      from public.home_rules_acceptances h
      where h.user_id = p_user
    ), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'startedAt', x.started_at,
        'endsAt', x.ends_at,
        'endedAt', x.ended_at,
        'endReason', x.end_reason,
        'remember', x.remember
      ) order by x.started_at)
      from public.app_sessions x
      where x.user_id = p_user
    ), '[]'::jsonb),
    'activityDays', coalesce((
      select jsonb_agg(d.day order by d.day)
      from public.member_activity_days d
      where d.user_id = p_user
    ), '[]'::jsonb),
    'contentViews', coalesce((
      select jsonb_agg(jsonb_build_object(
        'kind', v.kind,
        'itemId', v.item_id,
        'day', v.day,
        'firstAt', v.first_at,
        'lastAt', v.last_at,
        'progress', v.progress
      ) order by v.first_at, v.kind, v.item_id)
      from public.content_views v
      where v.user_id = p_user
    ), '[]'::jsonb),
    'xpEvents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'occurredAt', x.occurred_at,
        'source', x.source,
        'delta', x.delta,
        'reason', x.reason
      ) order by x.occurred_at, x.id)
      from public.xp_events x
      where x.user_id = p_user
    ), '[]'::jsonb),
    'accessOverrides', coalesce((
      select jsonb_agg(jsonb_build_object(
        'target', o.target_id,
        'action', o.action,
        'effect', o.effect,
        'reason', o.reason,
        'createdAt', o.created_at,
        'expiresAt', o.expires_at
      ) order by o.created_at)
      from public.account_overrides o
      where o.user_id = p_user
    ), '[]'::jsonb),
    'auditEvents', coalesce((
      select jsonb_agg(jsonb_build_object('occurredAt', l.occurred_at, 'action', l.action) order by l.occurred_at, l.id)
      from public.access_audit_log l
      where l.target_user_id = p_user or l.actor_id = p_user
    ), '[]'::jsonb),
    'diaries', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id,
        'title', d.title,
        'visibility', d.visibility,
        'strains', coalesce((
          select jsonb_agg(st.name order by st.position)
          from public.diary_strains st
          where st.diary_id = d.id
        ), '[]'::jsonb),
        'createdAt', d.created_at,
        'updatedAt', d.updated_at
      ) order by d.created_at)
      from public.diaries d
      where d.owner_id = p_user
    ), '[]'::jsonb),
    'diaryMessages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'diaryId', m.diary_id,
        'body', m.body,
        'createdAt', m.created_at,
        'editedAt', m.edited_at
      ) order by m.created_at, m.id)
      from public.diary_messages m
      where m.author_id = p_user
    ), '[]'::jsonb),
    'discussions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id,
        'forum', t.forum_id,
        'title', t.title,
        'status', t.status,
        'createdAt', t.created_at,
        'removedAt', t.removed_at,
        'removalReason', t.removal_reason
      ) order by t.created_at)
      from public.discussions t
      where t.author_id = p_user
    ), '[]'::jsonb),
    'discussionMessages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'discussionId', m.discussion_id,
        'body', m.body,
        'createdAt', m.created_at,
        'editedAt', m.edited_at,
        'removedAt', m.removed_at,
        'removalReason', m.removal_reason
      ) order by m.created_at, m.id)
      from public.discussion_messages m
      where m.author_id = p_user
    ), '[]'::jsonb),
    'partnerSpaces', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', sp.id,
        'section', sp.section_id,
        'reviewState', sp.review_state,
        'createdAt', sp.created_at,
        'publishedAt', sp.published_at
      ) order by sp.created_at)
      from public.partner_spaces sp
      where sp.owner_id = p_user
    ), '[]'::jsonb),
    'partnerRoomMessages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'spaceId', m.space_id,
        'body', m.body,
        'createdAt', m.created_at,
        'editedAt', m.edited_at
      ) order by m.created_at, m.id)
      from public.partner_room_messages m
      where m.author_id = p_user
    ), '[]'::jsonb),
    'communityMessages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'tabId', m.tab_id,
        'body', m.body,
        'createdAt', m.created_at,
        'editedAt', m.edited_at,
        'removedAt', m.removed_at,
        'removalReason', m.removal_reason
      ) order by m.created_at, m.id)
      from public.community_messages m
      where m.author_id = p_user
    ), '[]'::jsonb),
    'reportsFiled', coalesce((
      select jsonb_agg(r.item order by r.at)
      from (
        select jsonb_build_object('kind', 'diary-message', 'target', dr.message_id, 'reportedAt', dr.reported_at) as item,
               dr.reported_at as at
        from public.diary_reports dr
        where dr.reporter_id = p_user
        union all
        select jsonb_build_object('kind', 'discussion-message', 'target', xr.message_id, 'reportedAt', xr.reported_at),
               xr.reported_at
        from public.discussion_reports xr
        where xr.reporter_id = p_user
        union all
        select jsonb_build_object('kind', 'partner-room-message', 'target', pr.message_id, 'reportedAt', pr.reported_at),
               pr.reported_at
        from public.partner_room_reports pr
        where pr.reporter_id = p_user
        union all
        select jsonb_build_object('kind', 'community-message', 'target', cr.message_id, 'reportedAt', cr.reported_at),
               cr.reported_at
        from public.community_reports cr
        where cr.reporter_id = p_user
        union all
        select jsonb_build_object(
                 'kind', 'partner-space',
                 'target', ps.space_id,
                 'text', ps.text,
                 'reportedAt', ps.reported_at,
                 'resolution', ps.resolution
               ),
               ps.reported_at
        from public.partner_reports ps
        where ps.reporter_id = p_user
      ) r
    ), '[]'::jsonb),
    'pins', coalesce((
      select jsonb_agg(pn.item order by pn.at)
      from (
        select jsonb_build_object('kind', 'diary', 'target', dp.diary_id, 'pinnedAt', dp.pinned_at) as item, dp.pinned_at as at
        from public.diary_pins dp
        where dp.user_id = p_user
        union all
        select jsonb_build_object('kind', fp.kind, 'target', fp.target_id, 'pinnedAt', fp.pinned_at), fp.pinned_at
        from public.feed_pins fp
        where fp.user_id = p_user
      ) pn
    ), '[]'::jsonb),
    'reads', coalesce((
      select jsonb_agg(rd.item order by rd.at)
      from (
        select jsonb_build_object('kind', 'diary', 'target', dr.diary_id, 'readAt', dr.read_at) as item, dr.read_at as at
        from public.diary_reads dr
        where dr.user_id = p_user
        union all
        select jsonb_build_object('kind', 'discussion', 'target', xr.discussion_id, 'readAt', xr.read_at), xr.read_at
        from public.discussion_reads xr
        where xr.user_id = p_user
        union all
        select jsonb_build_object('kind', 'community-tab', 'target', cr.tab_id, 'readAt', cr.read_at), cr.read_at
        from public.community_reads cr
        where cr.user_id = p_user
      ) rd
    ), '[]'::jsonb),
    'libraryTexts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id,
        'title', t.title,
        'author', t.author,
        'topic', t.topic,
        'description', t.description,
        'source', t.source,
        'status', t.status,
        'createdAt', t.created_at,
        'updatedAt', t.updated_at,
        'publishedAt', t.published_at,
        'chapters', coalesce((
          select jsonb_agg(jsonb_build_object(
            'title', c.title,
            'status', c.status,
            'blocks', coalesce((
              select jsonb_agg(jsonb_build_object('type', b.type, 'text', b.body) order by b.position)
              from public.library_blocks b
              where b.chapter_id = c.id
            ), '[]'::jsonb)
          ) order by c.position)
          from public.library_chapters c
          where c.text_id = t.id
        ), '[]'::jsonb)
      ) order by t.created_at, t.id)
      from public.library_texts t
      where t.created_by = p_user
    ), '[]'::jsonb),
    'libraryProgress', coalesce((
      select jsonb_agg(jsonb_build_object(
        'text', g.text_id,
        'percent', g.percent,
        'updatedAt', g.updated_at
      ) order by g.updated_at, g.text_id)
      from public.library_progress g
      where g.user_id = p_user
    ), '[]'::jsonb),
    'libraryMarks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'text', m.text_id,
        'chapter', m.chapter_id,
        'quote', m.quote,
        'color', m.color,
        'note', m.note,
        'topic', m.topic,
        'createdAt', m.created_at,
        'updatedAt', m.updated_at
      ) order by m.created_at, m.id)
      from public.library_marks m
      where m.user_id = p_user
    ), '[]'::jsonb),
    'betaReports', coalesce((
      select jsonb_agg(jsonb_build_object(
        'reference', r.reference,
        'createdAt', r.created_at,
        'kind', r.kind,
        'blocked', r.blocked,
        'text', r.body,
        'image', r.image_id,
        'page', r.page,
        'context', r.context
      ) order by r.created_at, r.id)
      from public.beta_reports r
      where r.user_id = p_user
    ), '[]'::jsonb),
    'liveClasses', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'title', c.title,
        'startsAt', c.starts_at
      ) order by c.starts_at, c.id)
      from public.live_class_registrants lr
      join public.live_classes c on c.id = lr.live_class_id
      where lr.user_id = p_user
    ), '[]'::jsonb),
    'images', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id,
        'use', i.use,
        'state', i.state,
        'contentType', i.content_type,
        'bytes', i.bytes,
        'width', i.width,
        'height', i.height,
        'createdAt', i.created_at,
        'expiresAt', i.expires_at,
        'deletedAt', i.deleted_at
      ) order by i.created_at, i.id)
      from public.media_images i
      where i.user_id = p_user
    ), '[]'::jsonb)
  );
end;
$$;


revoke all on function public.library_require_participate(uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_mark_json(public.library_marks) from public, anon, authenticated, service_role;
revoke all on function public.library_list_marks(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_notebook(uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_create_mark(uuid, uuid, uuid, uuid, integer, integer, text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.library_change_mark(uuid, uuid, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.library_delete_mark(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_search(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.account_export(uuid) from public, anon, authenticated, service_role;
grant execute on function public.library_list_marks(uuid, uuid) to service_role;
grant execute on function public.library_notebook(uuid) to service_role;
grant execute on function public.library_create_mark(uuid, uuid, uuid, uuid, integer, integer, text, text, text, text) to service_role;
grant execute on function public.library_change_mark(uuid, uuid, text, text, text) to service_role;
grant execute on function public.library_delete_mark(uuid, uuid) to service_role;
grant execute on function public.library_search(uuid, uuid, text) to service_role;
grant execute on function public.account_export(uuid) to service_role;

notify pgrst, 'reload schema';
