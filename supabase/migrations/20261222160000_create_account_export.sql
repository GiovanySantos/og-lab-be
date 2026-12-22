-- The export of one's own data (LGPD art. 18, II and V; og-lab-fe
-- contracts/profile/v1, reading 11): `account_export(p_user)` gathers, in
-- one JSON object, everything the database holds about the account and
-- everything it wrote. It never carries another person's identity: no other
-- account's id, nickname, e-mail or message, no staff member who acted on the
-- account, no Zoom registrant id and no session id. Messages in the account's
-- own diaries written by others stay out; the account's own messages
-- anywhere are in. Image bytes are not in the database: the images are listed
-- by their metadata. Additive: a new function only.

create function public.account_export(p_user uuid)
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
      ) rd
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

comment on function public.account_export(uuid) is
  'The account''s own data as one JSON object (LGPD art. 18, II and V; profile v1, reading 11). Never another person''s identity.';

revoke all on function public.account_export(uuid) from public, anon, authenticated, service_role;
grant execute on function public.account_export(uuid) to service_role;

notify pgrst, 'reload schema';
