-- Comunidade in the LGPD functions (og-lab-fe contracts/community/v1; LGPD
-- plan, 20261222130000, 20261222140000 and 20261222160000): the community
-- messages, reads, reports and pins are covered the way the discussions'
-- are.
--
--   - account_erase: as 20261222140000 wrote it, and the account is taken
--     out of the community removals it made (removed_by becomes null, the
--     removal stays) and of the report resolutions it made as an admin (the
--     nil uuid), and the resolutions of reports against its messages are
--     deleted. Its messages, reads, reports and pins go with the GoTrue user
--     by cascade, and its messages' images are deleted at once by the
--     community_messages triggers.
--   - privacy_purge: as 20261222140000 wrote it, and the community report
--     resolutions older than 1 year and the community feed deletions older
--     than 30 days are erased, as the discussions' are.
--   - account_export: as 20261222190000 wrote it, and the account's community
--     messages (communityMessages, after partnerRoomMessages), the community
--     messages it reported (reportsFiled, kind community-message) and the
--     tabs it read (reads, kind community-tab). Its pinned tabs were already
--     in pins, since feed_pins holds every kind.
--
-- Erasing a moderator who removed a discussion or a discussion message
-- failed: account_erase sets removed_by to null there, which
-- discussions_removal_whole and discussion_messages_removal_whole refused.
-- Both checks now let removed_by be null on a removed row, as
-- community_messages_removal_whole does; they only widen, so every existing
-- row still passes.
--
-- Additive: two checks widened and three functions replaced with their
-- signatures; the Worker before this one calls account_export with the same
-- argument and reads only its format.

alter table public.discussions
  drop constraint discussions_removal_whole;

alter table public.discussions
  add constraint discussions_removal_whole check (
    (removed_at is null) = (removal_reason is null) and (removed_by is null or removed_at is not null)
  );

alter table public.discussion_messages
  drop constraint discussion_messages_removal_whole;

alter table public.discussion_messages
  add constraint discussion_messages_removal_whole check (
    (removed_at is null) = (removal_reason is null) and (removed_by is null or removed_at is not null)
  );

-- As 20261222140000 wrote it, with the community tables.
create or replace function public.account_erase(p_user uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_nobody constant uuid := '00000000-0000-0000-0000-000000000000';
begin
  perform set_config('oglab.account_erase', p_user::text, true);

  update public.access_audit_log
  set target_user_id = null, details = '{}'::jsonb
  where target_user_id = p_user;
  update public.access_audit_log set actor_id = null where actor_id = p_user;

  delete from public.xp_events where user_id = p_user;
  update public.xp_events set actor_id = v_nobody where actor_id = p_user;

  perform set_config('oglab.account_erase', '', true);

  update public.account_overrides set created_by = null where created_by = p_user;
  update public.user_roles set granted_by = null where granted_by = p_user;
  update public.home_notices set author_id = null where author_id = p_user;
  update public.home_rules_versions set published_by = null where published_by = p_user;
  update public.discussions set removed_by = null where removed_by = p_user;
  update public.discussion_messages set removed_by = null where removed_by = p_user;
  update public.community_messages set removed_by = null where removed_by = p_user;
  update public.partner_reports set resolved_by = v_nobody where resolved_by = p_user;

  delete from public.diary_reports r
  using public.diary_report_resolutions z
  where z.id = r.resolution_id and z.author_id = p_user;
  delete from public.diary_report_resolutions where author_id = p_user;
  update public.diary_report_resolutions set admin_id = v_nobody where admin_id = p_user;

  delete from public.discussion_reports r
  using public.discussion_report_resolutions z
  where z.id = r.resolution_id and z.author_id = p_user;
  delete from public.discussion_report_resolutions where author_id = p_user;
  update public.discussion_report_resolutions set actor_id = v_nobody where actor_id = p_user;

  delete from public.partner_room_reports r
  using public.partner_room_report_resolutions z
  where z.id = r.resolution_id and z.author_id = p_user;
  delete from public.partner_room_report_resolutions where author_id = p_user;
  update public.partner_room_report_resolutions set admin_id = v_nobody where admin_id = p_user;

  delete from public.community_reports r
  using public.community_report_resolutions z
  where z.id = r.resolution_id and z.author_id = p_user;
  delete from public.community_report_resolutions where author_id = p_user;
  update public.community_report_resolutions set actor_id = v_nobody where actor_id = p_user;

  delete from auth.users where id = p_user;
end;
$$;

revoke all on function public.account_erase(uuid) from public, anon, authenticated, service_role;

-- As 20261222140000 wrote it, with the community tables.
create or replace function public.privacy_purge()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_result jsonb := '{}'::jsonb;
  v_count bigint;
begin
  delete from public.member_activity_days where day < v_today - 120;
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('memberActivityDays', v_count);

  delete from public.content_views where day < v_today - 120;
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('contentViews', v_count);

  delete from public.live_class_registrants r
  using public.live_classes c
  where c.id = r.live_class_id and c.ends_at < now() - interval '120 days';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('liveClassRegistrants', v_count);

  delete from public.app_sessions
  where coalesce(ended_at, ends_at) < now() - interval '6 months';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('sessions', v_count);

  delete from public.diary_reports r
  using public.diary_report_resolutions z
  where z.id = r.resolution_id and z.resolved_at < now() - interval '1 year';
  delete from public.diary_report_resolutions where resolved_at < now() - interval '1 year';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('diaryReportResolutions', v_count);

  delete from public.discussion_reports r
  using public.discussion_report_resolutions z
  where z.id = r.resolution_id and z.resolved_at < now() - interval '1 year';
  delete from public.discussion_report_resolutions where resolved_at < now() - interval '1 year';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('discussionReportResolutions', v_count);

  delete from public.partner_room_reports r
  using public.partner_room_report_resolutions z
  where z.id = r.resolution_id and z.resolved_at < now() - interval '1 year';
  delete from public.partner_room_report_resolutions where resolved_at < now() - interval '1 year';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('partnerRoomReportResolutions', v_count);

  delete from public.community_reports r
  using public.community_report_resolutions z
  where z.id = r.resolution_id and z.resolved_at < now() - interval '1 year';
  delete from public.community_report_resolutions where resolved_at < now() - interval '1 year';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('communityReportResolutions', v_count);

  delete from public.partner_reports where resolved_at < now() - interval '1 year';
  get diagnostics v_count = row_count;
  v_result := v_result || jsonb_build_object('partnerReports', v_count);

  with forgotten as (
    delete from public.diary_feed_deletions
    where deleted_at < now() - interval '30 days'
    returning diary_id, version
  ),
  floors as (
    select diary_id, max(version) as version, count(*) as n from forgotten group by diary_id
  ),
  raised as (
    update public.diary_feed_heads h
    set floor = greatest(h.floor, f.version)
    from floors f
    where h.diary_id = f.diary_id
  )
  select coalesce(sum(n), 0) into v_count from floors;
  v_result := v_result || jsonb_build_object('diaryFeedDeletions', v_count);

  with forgotten as (
    delete from public.discussion_feed_deletions
    where deleted_at < now() - interval '30 days'
    returning discussion_id, version
  ),
  floors as (
    select discussion_id, max(version) as version, count(*) as n from forgotten group by discussion_id
  ),
  raised as (
    update public.discussion_feed_heads h
    set floor = greatest(h.floor, f.version)
    from floors f
    where h.discussion_id = f.discussion_id
  )
  select coalesce(sum(n), 0) into v_count from floors;
  v_result := v_result || jsonb_build_object('discussionFeedDeletions', v_count);

  with forgotten as (
    delete from public.partner_room_feed_deletions
    where deleted_at < now() - interval '30 days'
    returning space_id, version
  ),
  floors as (
    select space_id, max(version) as version, count(*) as n from forgotten group by space_id
  ),
  raised as (
    update public.partner_room_feed_heads h
    set floor = greatest(h.floor, f.version)
    from floors f
    where h.space_id = f.space_id
  )
  select coalesce(sum(n), 0) into v_count from floors;
  v_result := v_result || jsonb_build_object('partnerRoomFeedDeletions', v_count);

  with forgotten as (
    delete from public.community_feed_deletions
    where deleted_at < now() - interval '30 days'
    returning tab_id, version
  ),
  floors as (
    select tab_id, max(version) as version, count(*) as n from forgotten group by tab_id
  ),
  raised as (
    update public.community_feed_heads h
    set floor = greatest(h.floor, f.version)
    from floors f
    where h.tab_id = f.tab_id
  )
  select coalesce(sum(n), 0) into v_count from floors;
  v_result := v_result || jsonb_build_object('communityFeedDeletions', v_count);

  perform set_config('oglab.privacy_purge', 'on', true);
  delete from public.access_audit_log where occurred_at < now() - interval '5 years';
  get diagnostics v_count = row_count;
  perform set_config('oglab.privacy_purge', 'off', true);
  v_result := v_result || jsonb_build_object('accessAuditLog', v_count);

  v_result := v_result || jsonb_build_object('accountsErased', public.account_erasures_run());

  return v_result;
end;
$$;

revoke all on function public.privacy_purge() from public, anon, authenticated, service_role;

-- As 20261222190000 wrote it, with the community messages, reports and reads.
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

revoke all on function public.account_export(uuid) from public, anon, authenticated, service_role;
grant execute on function public.account_export(uuid) to service_role;

notify pgrst, 'reload schema';
