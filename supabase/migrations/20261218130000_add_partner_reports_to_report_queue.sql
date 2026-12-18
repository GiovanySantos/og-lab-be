-- Parceiros, round 4: partner reports in the admins' report queue (og-lab-fe
-- contracts/diaries/v1, readings chosen 17; contracts/partners/v1, reading 7;
-- og-lab-fe 40785ff, PR #65). The queue also lists every published partner
-- space with at least one open report, as one partner report entry
-- (`source: "partner"`), among the message entries by lastReportedAt, newest
-- first. Two actions apply to it, each closing all the space's open reports
-- and writing an audit row with the admin, in one transaction under the
-- space's row lock: ignore leaves the space as it is; pause pauses it with a
-- reason, as PUT /partners/reviews/{id}/pause does (the partner_paused audit
-- row with the admin and the reason), and a space already paused keeps its
-- pause and its reason, so pause then only closes the reports.
--
-- Additive (expand/contract): report_admin_queue stays as it is, because the
-- Worker version before this one reads it and refuses an entry of an unknown
-- source; the new queue is report_admin_list. report_admin_ignore keeps its
-- signature and only gains the partner branch: the Worker before this one
-- never names a partner space, so nothing it does changes.
-- report_admin_delete_message and report_admin_suspend do not change: on a
-- partner space's id they still reach the diary functions, which find no
-- message and raise OGA02 (not-found), as readings chosen 17 asks.
--
-- partner_reports gains `resolution`, how its report was closed ('ignored' or
-- 'space-paused'), null while open; the reports were never closed before
-- this migration, so every existing row is open and passes the new check. The
-- access audit log also names the two resolutions: partner_report_ignored and
-- partner_report_paused. The check only widens: every existing row still
-- passes.

alter table public.partner_reports
  add column resolution text
    constraint partner_reports_resolution_known check (resolution in ('ignored', 'space-paused'));

alter table public.partner_reports
  add constraint partner_reports_resolution_when_resolved check ((resolution is null) = (resolved_at is null));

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
      'partner_report_paused'
    )
  );

-- Locks a published partner space and its open reports, the space first as
-- partner_set_pause takes it, and counts the reports; OGA02 when it has none
-- (another admin closed them, or the id names no published space).
create function public.partner_lock_open_reports(p_space uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform 1 from public.partner_spaces where id = p_space and published_at is not null for update;

  if not found then
    raise exception 'no such published partner space'
      using errcode = 'OGA02';
  end if;

  select count(*)::integer into v_count
  from (
    select 1 from public.partner_reports
    where space_id = p_space and resolved_at is null
    for update
  ) open_reports;

  if v_count = 0 then
    raise exception 'no open reports for this partner space'
      using errcode = 'OGA02';
  end if;

  return v_count;
end;
$$;

-- Closes a partner space's open reports with p_resolution and writes the
-- resolution's audit row (partner_report_ignored or partner_report_paused).
create function public.partner_close_reports(
  p_actor uuid,
  p_space public.partner_spaces,
  p_count integer,
  p_resolution text,
  p_details jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.partner_reports
  set resolved_at = date_trunc('milliseconds', now()),
    resolved_by = p_actor,
    resolution = p_resolution
  where space_id = p_space.id and resolved_at is null;

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_actor,
    case when p_resolution = 'ignored' then 'partner_report_ignored' else 'partner_report_paused' end,
    p_space.owner_id,
    jsonb_build_object('spaceId', p_space.id, 'section', p_space.section_id, 'reports', p_count) || p_details
  );
end;
$$;

-- GET /admin/reports since readings chosen 17: report_admin_queue's message
-- entries and one partner report entry per published space with an open
-- report, the most recently reported first (ties by the entry's id). A
-- partner entry names the space by its published name, its section, whether
-- it is paused now, its owner's nickname and every open report, oldest
-- first; a nickname is null for an account that never chose one.
create function public.report_admin_list(p_actor uuid)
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
            e.body ->> 'messageId' as id,
            e.body
          from jsonb_array_elements(public.report_admin_queue(p_actor) -> 'reports') as e(body)
          union all
          select
            max(r.reported_at) as last_reported_at,
            s.id::text as id,
            jsonb_build_object(
              'source', 'partner',
              'partner', jsonb_build_object(
                'id', s.id,
                'name', c.name,
                'section', public.partner_section_json(s.section_id),
                'paused', s.paused
              ),
              'owner', public.partner_owner_json(s.owner_id),
              'firstReportedAt', public.access_instant(min(r.reported_at)),
              'lastReportedAt', public.access_instant(max(r.reported_at)),
              'reports', jsonb_agg(
                jsonb_build_object(
                  'reporter', rp.nickname,
                  'text', r.text,
                  'reportedAt', public.access_instant(r.reported_at)
                )
                order by r.reported_at, r.id
              )
            ) as body
          from public.partner_reports r
          join public.partner_spaces s on s.id = r.space_id
          join public.partner_contents c on c.space_id = s.id and c.version = 'published'
          left join public.profiles rp on rp.user_id = r.reporter_id
          where r.resolved_at is null and s.published_at is not null
          group by s.id, c.name
        ) entry
      ),
      '[]'::jsonb
    )
  );
end;
$$;

-- POST /admin/reports/{messageId}/ignore: closes the reports; the message, or
-- the partner space, stays. As 20261214130000's, with the partner branch.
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

-- POST /admin/reports/{messageId}/pause (readings chosen 17): a partner
-- space alone; any other id is OGA02. Pauses the space with p_reason as
-- partner_set_pause does, with its partner_paused audit row, unless it is
-- already paused, which keeps its pause and its reason; then closes its open
-- reports as space-paused, with the partner_report_paused audit row.
create function public.report_admin_pause(p_actor uuid, p_space uuid, p_reason text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
  v_count integer;
  v_was_paused boolean;
begin
  perform public.access_require_admin(p_actor);
  perform public.partner_check_reason(p_reason);

  v_count := public.partner_lock_open_reports(p_space);
  select * into v_space from public.partner_spaces where id = p_space;
  v_was_paused := v_space.paused;

  if not v_was_paused then
    update public.partner_spaces
    set paused = true,
      pause_reason = p_reason,
      paused_at = date_trunc('milliseconds', now()),
      updated_at = public.partner_next_updated_at(updated_at)
    where id = p_space
    returning * into v_space;

    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (
      p_actor,
      'partner_paused',
      v_space.owner_id,
      jsonb_build_object('spaceId', p_space, 'section', v_space.section_id, 'reason', p_reason)
    );
  end if;

  perform public.partner_close_reports(
    p_actor,
    v_space,
    v_count,
    'space-paused',
    jsonb_build_object('alreadyPaused', v_was_paused)
  );

  return 1;
end;
$$;

revoke all on function public.partner_lock_open_reports(uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_close_reports(uuid, public.partner_spaces, integer, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_list(uuid) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_ignore(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.report_admin_pause(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.report_admin_list(uuid) to service_role;
grant execute on function public.report_admin_ignore(uuid, uuid) to service_role;
grant execute on function public.report_admin_pause(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
