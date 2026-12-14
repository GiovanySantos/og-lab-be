-- The admins' report queue holds the reports of Diários and of Discussões
-- (og-lab-fe contracts/diaries/v1, readings chosen 16; contracts/discussions/v1,
-- readings chosen 12; plan phase 5): one list, each entry marked with its
-- source, and the same three actions. Additive: the diary_admin_* functions
-- stay as they are, and these new ones call them for a diary message, so the
-- Worker version before this one keeps working on a database that has it.
--
-- On a discussion message, deleting is the moderation's removal, with the
-- reason «Removida em «Denúncias».» (or the suspension's reason when it also
-- removes): a reply stays in the feed as removed; an opening message removes
-- its whole discussion, since it is never removed alone.
--
-- The access audit log also names the two resolutions that remove nothing:
-- discussion_report_ignored and discussion_report_author_suspended. The check
-- only widens: every existing row still passes.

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
      'discussion_report_author_suspended'
    )
  );

-- Locks a discussion message's discussion, its row and its open reports, in
-- the order the discussion functions take them, and counts the reports;
-- OGA02 when it has none (another admin resolved them, or it was removed or
-- deleted), as diary_lock_open_reports does for a diary message.
create function public.discussion_lock_open_reports(p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform 1 from public.discussions
  where id = (select m.discussion_id from public.discussion_messages m where m.id = p_message)
  for update;
  perform 1 from public.discussion_messages where id = p_message for update;

  select count(*)::integer into v_count
  from (
    select 1 from public.discussion_reports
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

-- The moderation's removal of a reported discussion message by an admin: the
-- discussion when the message opens it, else the message. Both close the
-- message's open reports that are still open.
create function public.discussion_admin_remove(p_actor uuid, p_message uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.discussion_messages;
begin
  select * into v_message from public.discussion_messages where id = p_message;

  if v_message.is_opening then
    perform public.discussion_remove(p_actor, v_message.discussion_id, p_reason);
  else
    perform public.discussion_remove_message(p_actor, v_message.discussion_id, p_message, p_reason);
  end if;
end;
$$;

-- GET /admin/reports: every diary or discussion message with an open report,
-- the most recently reported first (diaries v1, readings chosen 6 and 16).
-- A discussion entry names its discussion and forum and whether it is the
-- opening message; a removed message or discussion has no open report.
create function public.report_admin_queue(p_actor uuid)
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
              'source', 'diary',
              'diary', jsonb_build_object('id', d.id, 'title', d.title),
              'discussion', null,
              'isOpening', false,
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
          union all
          select
            m.id as message_id,
            max(r.reported_at) as last_reported_at,
            jsonb_build_object(
              'messageId', m.id,
              'source', 'discussion',
              'diary', null,
              'discussion', jsonb_build_object(
                'id', d.id,
                'title', d.title,
                'forum', jsonb_build_object('id', f.id, 'name', f.name)
              ),
              'isOpening', m.is_opening,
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
          from public.discussion_reports r
          join public.discussion_messages m on m.id = r.message_id
          join public.discussions d on d.id = m.discussion_id
          join public.discussion_forums f on f.id = d.forum_id
          left join public.profiles rp on rp.user_id = r.reporter_id
          where r.resolution_id is null and m.removed_at is null and d.removed_at is null
          group by m.id, d.id, f.id
        ) entry
      ),
      '[]'::jsonb
    )
  );
end;
$$;

-- POST /admin/reports/{messageId}/ignore: closes the reports; the message stays.
create function public.report_admin_ignore(p_actor uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.discussion_messages;
  v_count integer;
begin
  perform public.access_require_admin(p_actor);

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

-- POST /admin/reports/{messageId}/delete-message: a diary message is deleted
-- for good; a discussion message is removed by the moderation (readings
-- chosen 16).
create function public.report_admin_delete_message(p_actor uuid, p_message uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  if not exists (select 1 from public.discussion_messages where id = p_message) then
    return public.diary_admin_delete_message(p_actor, p_message);
  end if;

  perform public.discussion_lock_open_reports(p_message);
  perform public.discussion_admin_remove(p_actor, p_message, 'Removida em «Denúncias».');

  return 1;
end;
$$;

-- POST /admin/reports/{messageId}/suspend: as diary_admin_suspend, for a
-- message of either source. On a discussion message the reports close as
-- author-suspended, and when p_delete_message the moderation removes it with
-- the suspension's reason.
create function public.report_admin_suspend(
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

revoke all on function public.discussion_lock_open_reports(uuid) from public, anon, authenticated, service_role;
revoke all on function public.discussion_admin_remove(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_queue(uuid) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_ignore(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_delete_message(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_suspend(uuid, uuid, text, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.report_admin_queue(uuid) to service_role;
grant execute on function public.report_admin_ignore(uuid, uuid) to service_role;
grant execute on function public.report_admin_delete_message(uuid, uuid) to service_role;
grant execute on function public.report_admin_suspend(uuid, uuid, text, text, boolean) to service_role;

notify pgrst, 'reload schema';
