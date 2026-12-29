-- The Biblioteca's review (the plan's phase 6, 2026-12-29; og-lab-fe
-- contracts/library/v1, readings 17 and 18):
--   - library_marks gains the word a reader hides for review (hidden), the
--     review's step (interval_days: 1, 3, 7, 14 or 30) and its due date
--     (due_on, America/Sao_Paulo), all three set together or none;
--   - library_review_days counts the cards each reader answered each day,
--     library_review_goals keeps each reader's goal (10 a day until set);
--   - library_create_mark and library_change_mark gain p_hidden in new
--     overloads, library_reviews, library_answer_review and
--     library_set_review_goal serve the review, library_mark_json answers
--     hidden;
--   - account_export, as 20261229120000 wrote it, carries each mark's hidden
--     word and schedule, and libraryReviews after libraryMarks.
--
-- Additive: nullable columns, new tables and functions, and two functions
-- replaced with their signatures. The Worker before this one keeps calling
-- the ten- and five-argument library_create_mark and library_change_mark,
-- which leave a mark's review as it is.

alter table public.library_marks
  add column hidden text
    constraint library_marks_hidden check (hidden is null or (char_length(hidden) between 1 and 60 and hidden !~ '\s')),
  add column interval_days smallint
    constraint library_marks_interval check (interval_days in (1, 3, 7, 14, 30)),
  add column due_on date,
  add constraint library_marks_review check (
    (hidden is null and interval_days is null and due_on is null)
    or (hidden is not null and interval_days is not null and due_on is not null)
  );

create index library_marks_due_idx on public.library_marks (user_id, due_on) where hidden is not null;

create table public.library_review_days (
  user_id uuid not null
    references auth.users (id) on delete cascade,
  day date not null,
  cards integer not null
    constraint library_review_days_cards check (cards >= 0),
  primary key (user_id, day)
);

comment on table public.library_review_days is
  'The cards a reader answered each day in the Biblioteca''s review (library v1, reading 18): only its reader reads it.';

create table public.library_review_goals (
  user_id uuid primary key
    references auth.users (id) on delete cascade,
  cards_per_day smallint not null
    constraint library_review_goals_cards check (cards_per_day between 1 and 100)
);

comment on table public.library_review_goals is
  'A reader''s goal of review cards per day (library v1, reading 18).';

alter table public.library_review_days enable row level security;
alter table public.library_review_goals enable row level security;
revoke all on table public.library_review_days from public, anon, authenticated, service_role;
revoke all on table public.library_review_goals from public, anon, authenticated, service_role;
grant select on table public.library_review_days to service_role;
grant select on table public.library_review_goals to service_role;

-- Today in the community's time zone.
create function public.library_today()
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select (now() at time zone 'America/Sao_Paulo')::date;
$$;

-- The step after `p_days` (reading 17): 1 -> 3 -> 7 -> 14 -> 30 -> 30.
create function public.library_review_step_after(p_days integer)
returns integer
language sql
immutable
security definer
set search_path = ''
as $$
  select coalesce((select s from unnest(array[1, 3, 7, 14, 30]) as s where s > p_days order by s limit 1), 30);
$$;

-- The days each answer sets from a card at `p_days` (reading 17).
create function public.library_review_next(p_days integer)
returns jsonb
language sql
immutable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'forgot', 1,
    'hard', greatest(3, p_days),
    'easy', public.library_review_step_after(greatest(3, p_days))
  );
$$;

-- OGA06 unless the hidden word is null, or a word of 1 to 60 characters
-- with no white space that the passage holds.
create function public.library_require_hidden(p_quote text, p_hidden text)
returns void
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if p_hidden is not null
    and (char_length(p_hidden) not between 1 and 60 or p_hidden ~ '\s' or strpos(p_quote, p_hidden) = 0) then
    raise exception 'the hidden word is invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

-- A mark as the contract writes it, with its hidden word.
create or replace function public.library_mark_json(p_mark public.library_marks)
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
    'hidden', p_mark.hidden,
    'changed', not exists (
      select 1 from public.library_blocks b
      where b.id = p_mark.block_id and strpos(b.body, p_mark.quote) > 0
    ),
    'createdAt', public.access_instant(p_mark.created_at),
    'updatedAt', public.access_instant(p_mark.updated_at)
  );
$$;

-- POST /library/texts/{textId}/marks with a hidden word: the mark as the
-- ten-argument function makes it, then its first review tomorrow.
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
  p_topic text,
  p_hidden text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_created jsonb;
  v_mark public.library_marks;
begin
  perform public.library_require_hidden(p_quote, p_hidden);
  v_created := public.library_create_mark(p_user, p_text, p_chapter, p_block, p_start, p_end, p_quote, p_color, p_note, p_topic);

  if p_hidden is null then
    return v_created;
  end if;

  update public.library_marks
  set hidden = p_hidden, interval_days = 1, due_on = public.library_today() + 1
  where id = (v_created ->> 'id')::uuid
  returning * into v_mark;

  return public.library_mark_json(v_mark);
end;
$$;

-- PUT /library/marks/{markId} with a hidden word: a first hidden word
-- starts the review tomorrow, another keeps its schedule, none forgets it.
create function public.library_change_mark(p_user uuid, p_mark uuid, p_color text, p_note text, p_topic text, p_hidden text)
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

  select * into v_mark from public.library_marks where id = p_mark and user_id = p_user for update;

  if not found then
    raise exception 'no such mark'
      using errcode = 'OGA02';
  end if;

  perform public.library_require_hidden(v_mark.quote, p_hidden);
  perform public.library_change_mark(p_user, p_mark, p_color, p_note, p_topic);

  update public.library_marks
  set hidden = p_hidden,
      interval_days = case when p_hidden is null then null when v_mark.hidden is null then 1 else v_mark.interval_days end,
      due_on = case when p_hidden is null then null when v_mark.hidden is null then public.library_today() + 1 else v_mark.due_on end
  where id = p_mark
  returning * into v_mark;

  return public.library_mark_json(v_mark);
end;
$$;

-- The reader's marks in review in texts and chapters they can open now,
-- with their titles and their places in the notebook's order.
create function public.library_review_marks(p_user uuid)
returns table (mark public.library_marks, text_title text, chapter_title text, text_updated timestamptz, chapter_position integer, block_position integer)
language sql
stable
security definer
set search_path = ''
as $$
  select m, t.title, c.title, t.updated_at, c.position, b.position
  from public.library_marks m
  join public.library_texts t on t.id = m.text_id
  join public.library_chapters c on c.id = m.chapter_id
  left join public.library_blocks b on b.id = m.block_id
  where m.user_id = p_user
    and m.hidden is not null
    and public.library_readable(p_user, t)
    and (c.status = 'published' or public.library_sees_all(p_user, t));
$$;

-- GET /library/reviews (reading 18).
create function public.library_reviews(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := public.library_today();
  v_monday date := v_today - (extract(isodow from v_today)::integer - 1);
begin
  perform public.library_require_participate(p_user);

  return jsonb_build_object(
    'due', coalesce((
      select jsonb_agg(jsonb_build_object(
        'mark', public.library_mark_json(x.mark) || jsonb_build_object('textTitle', x.text_title, 'chapterTitle', x.chapter_title),
        'intervalDays', (x.mark).interval_days,
        'dueOn', (x.mark).due_on,
        'next', public.library_review_next((x.mark).interval_days)
      ) order by (x.mark).due_on, x.text_updated desc, (x.mark).text_id, x.chapter_position, x.block_position nulls last, (x.mark).start_offset, (x.mark).created_at, (x.mark).id)
      from (
        select r.* from public.library_review_marks(p_user) r
        where (r.mark).due_on <= v_today
        order by (r.mark).due_on, r.text_updated desc, (r.mark).text_id, r.chapter_position, r.block_position nulls last, (r.mark).start_offset, (r.mark).created_at, (r.mark).id
        limit 100
      ) as x
    ), '[]'::jsonb),
    'goal', coalesce((select g.cards_per_day from public.library_review_goals g where g.user_id = p_user), 10),
    'week', (
      select jsonb_agg(jsonb_build_object('date', w.day::date, 'cards', coalesce(d.cards, 0)) order by w.day)
      from generate_series(v_monday, v_monday + 6, interval '1 day') as w(day)
      left join public.library_review_days d on d.user_id = p_user and d.day = w.day::date
    ),
    'upcoming', coalesce((
      select jsonb_agg(jsonb_build_object('date', u.due_on, 'cards', u.cards) order by u.due_on)
      from (
        select (r.mark).due_on, count(*)::integer as cards
        from public.library_review_marks(p_user) r
        where (r.mark).due_on between v_today + 1 and v_today + 7
        group by (r.mark).due_on
      ) as u
    ), '[]'::jsonb)
  );
end;
$$;

-- POST /library/reviews/{markId} (reading 17): OGA02 for a mark that is not
-- the reader's, in review and openable; OGA05 for one not due yet.
create function public.library_answer_review(p_user uuid, p_mark uuid, p_answer text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := public.library_today();
  v_mark public.library_marks;
  v_days integer;
begin
  perform public.library_require_participate(p_user);

  if p_answer is null or p_answer not in ('forgot', 'hard', 'easy') then
    raise exception 'the answer is invalid'
      using errcode = 'OGA06';
  end if;

  select * into v_mark from public.library_marks where id = p_mark and user_id = p_user for update;

  if not found or not exists (select 1 from public.library_review_marks(p_user) r where (r.mark).id = p_mark) then
    raise exception 'no such card'
      using errcode = 'OGA02';
  end if;

  if v_mark.due_on > v_today then
    raise exception 'the card is not due'
      using errcode = 'OGA05';
  end if;

  v_days := (public.library_review_next(v_mark.interval_days) ->> p_answer)::integer;

  update public.library_marks
  set interval_days = v_days, due_on = v_today + v_days
  where id = p_mark;

  insert into public.library_review_days (user_id, day, cards)
  values (p_user, v_today, 1)
  on conflict (user_id, day) do update set cards = public.library_review_days.cards + 1;

  return jsonb_build_object('markId', p_mark, 'intervalDays', v_days, 'dueOn', v_today + v_days);
end;
$$;

-- PUT /library/reviews/goal (reading 18).
create function public.library_set_review_goal(p_user uuid, p_cards integer)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.library_require_participate(p_user);

  if p_cards is null or p_cards not between 1 and 100 then
    raise exception 'the goal is invalid'
      using errcode = 'OGA06';
  end if;

  insert into public.library_review_goals (user_id, cards_per_day)
  values (p_user, p_cards)
  on conflict (user_id) do update set cards_per_day = excluded.cards_per_day;

  return 1;
end;
$$;

-- The account_export of 20261229120000, with the review.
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
        'hidden', m.hidden,
        'review', case when m.hidden is null then null
          else jsonb_build_object('intervalDays', m.interval_days, 'dueOn', m.due_on) end,
        'createdAt', m.created_at,
        'updatedAt', m.updated_at
      ) order by m.created_at, m.id)
      from public.library_marks m
      where m.user_id = p_user
    ), '[]'::jsonb),
    'libraryReviews', jsonb_build_object(
      'goal', (select g.cards_per_day from public.library_review_goals g where g.user_id = p_user),
      'days', coalesce((
        select jsonb_agg(jsonb_build_object('date', d.day, 'cards', d.cards) order by d.day)
        from public.library_review_days d
        where d.user_id = p_user
      ), '[]'::jsonb)
    ),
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


revoke all on function public.library_today() from public, anon, authenticated, service_role;
revoke all on function public.library_review_step_after(integer) from public, anon, authenticated, service_role;
revoke all on function public.library_review_next(integer) from public, anon, authenticated, service_role;
revoke all on function public.library_require_hidden(text, text) from public, anon, authenticated, service_role;
revoke all on function public.library_mark_json(public.library_marks) from public, anon, authenticated, service_role;
revoke all on function public.library_create_mark(uuid, uuid, uuid, uuid, integer, integer, text, text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.library_change_mark(uuid, uuid, text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.library_review_marks(uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_reviews(uuid) from public, anon, authenticated, service_role;
revoke all on function public.library_answer_review(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.library_set_review_goal(uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.account_export(uuid) from public, anon, authenticated, service_role;
grant execute on function public.library_create_mark(uuid, uuid, uuid, uuid, integer, integer, text, text, text, text, text) to service_role;
grant execute on function public.library_change_mark(uuid, uuid, text, text, text, text) to service_role;
grant execute on function public.library_reviews(uuid) to service_role;
grant execute on function public.library_answer_review(uuid, uuid, text) to service_role;
grant execute on function public.library_set_review_goal(uuid, integer) to service_role;
grant execute on function public.account_export(uuid) to service_role;

notify pgrst, 'reload schema';
