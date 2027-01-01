-- The recorded courses (20270101150600) and the live classes
-- (20261231140000) landed in separate changes, each written against the
-- database before the other:
--
--   - account_export: 20270101150700 added academyProgress,
--     academyCourseCompletions, academyTeacherTerms, academyVideoRequests and
--     academyVideos before liveClasses; 20261231140100, written from
--     20261229150000, added academyLive after liveClasses and so dropped the
--     first five. This one carries both, in that order;
--   - academy_live_classes.course_id gains the foreign key 20261231140000
--     left for later: a live class keeps its course while it exists and
--     loses it (set null) when the course is deleted. Every class scheduled
--     so far names no course or an existing one (academy_live_check_new
--     refuses an unknown course), so the key holds for the rows already
--     there.
--
-- Additive: one function replaced with its signature and privileges, and one
-- constraint added; the Worker before it reads the export as a whole.

-- As 20261231140100 wrote it, with the recorded courses' keys of
-- 20270101150700 before liveClasses.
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
    'academyProgress', coalesce((
      select jsonb_agg(jsonb_build_object(
        'lesson', p.lesson_id,
        'startedAt', p.started_at,
        'positionSeconds', p.position_seconds,
        'furthestSeconds', p.furthest_seconds,
        'completion', p.completion,
        'completedAt', p.completed_at,
        'reportedAt', p.reported_at
      ) order by p.started_at, p.lesson_id)
      from public.academy_lesson_progress p
      where p.user_id = p_user
    ), '[]'::jsonb),
    'academyCourseCompletions', coalesce((
      select jsonb_agg(jsonb_build_object('course', c.course_id, 'completedAt', c.completed_at) order by c.completed_at, c.course_id)
      from public.academy_course_completions c
      where c.user_id = p_user
    ), '[]'::jsonb),
    'academyTeacherTerms', coalesce((
      select jsonb_agg(jsonb_build_object('version', t.version, 'acceptedAt', t.accepted_at) order by t.accepted_at, t.version)
      from public.academy_teacher_terms t
      where t.user_id = p_user
    ), '[]'::jsonb),
    'academyVideoRequests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id,
        'course', r.course_id,
        'module', r.module_id,
        'title', r.title,
        'summary', r.summary,
        'durationSeconds', r.duration_seconds,
        'sizeBytes', r.size_bytes,
        'status', public.academy_request_status(r),
        'reason', r.reason,
        'createdAt', r.created_at,
        'decidedAt', r.decided_at,
        'expiresAt', r.expires_at
      ) order by r.created_at, r.id)
      from public.academy_video_requests r
      where r.requested_by = p_user
    ), '[]'::jsonb),
    'academyVideos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', v.id,
        'lesson', v.lesson_id,
        'state', v.state,
        'sizeBytes', coalesce(v.size_bytes, v.reserved_bytes),
        'durationSeconds', v.duration_seconds,
        'createdAt', v.created_at,
        'readyAt', v.ready_at,
        'deletedAt', v.deleted_at
      ) order by v.created_at, v.id)
      from public.academy_videos v
      where v.uploaded_by = p_user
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
    'academyLive', jsonb_build_object(
      'presence', coalesce((
        select jsonb_agg(jsonb_build_object(
          'classId', x.class_id,
          'title', c.title,
          'joinedAt', x.joined_at,
          'leftAt', x.left_at,
          'openedCamera', x.opened_camera,
          'sharedScreen', x.shared_screen
        ) order by x.joined_at, x.id)
        from public.academy_live_presence x
        join public.academy_live_classes c on c.id = x.class_id
        where x.account_id = p_user
      ), '[]'::jsonb),
      'reminders', coalesce((
        select jsonb_agg(jsonb_build_object(
          'classId', r.class_id,
          'title', c.title,
          'createdAt', r.created_at
        ) order by r.created_at, r.class_id)
        from public.academy_live_reminders r
        join public.academy_live_classes c on c.id = r.class_id
        where r.account_id = p_user
      ), '[]'::jsonb),
      'notifyNextSince', (select n.since from public.academy_live_notify_next n where n.account_id = p_user),
      'hostedClasses', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', c.id,
          'title', c.title,
          'startsAt', c.starts_at,
          'endsAt', c.ends_at,
          'capacity', c.capacity,
          'state', c.state,
          'createdAt', c.created_at
        ) order by c.starts_at, c.id)
        from public.academy_live_classes c
        where c.host_account_id = p_user
      ), '[]'::jsonb)
    ),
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
revoke all on function public.account_export(uuid) from public, anon, authenticated, service_role;
grant execute on function public.account_export(uuid) to service_role;

alter table public.academy_live_classes
  add constraint academy_live_classes_course_fk foreign key (course_id)
  references public.academy_courses (id) on delete set null;

notify pgrst, 'reload schema';
