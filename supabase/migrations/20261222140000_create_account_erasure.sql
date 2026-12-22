-- LGPD plan, erasure (owner, 2026-12-21: «tem que deixar fácil a opção de
-- apagar a própria conta e todos os dados»; «quando a pessoa exclui a
-- própria conta ou é banida, após 7 dias a conta deve ser apagada se não for
-- revisto o ban ou se não for logado novamente»; LGPD art. 16 and 18, VI).
--
-- account_erasures holds the accounts waiting to be erased, with why and
-- from when:
--
--   - 'self': the account asked (account_erasure_request, which the Worker
--     calls only after checking the password). Every session of the account
--     ends at once, and it is erased 7 days later. Opening a session again
--     before then cancels the request: a trigger on app_sessions removes it.
--   - 'banned': a trigger on account_access schedules the erasure when the
--     standing becomes banned and removes it when the standing leaves
--     banned. A banned account cannot open a session, so only an admin who
--     revisits the ban stops it.
--
-- privacy_purge (20261222130000) now ends by erasing every account whose
-- time has come and whose reason still holds. account_erase:
--
--   - removes the account's own XP history and keeps no trace of it in the
--     audit log: the rows about the account lose their target and details,
--     the rows it wrote as staff lose their actor (in the XP history, whose
--     adjustments must name one, the actor becomes the nil uuid);
--   - takes the account out of what it touched as staff: the nullable
--     columns become null, and the required ones (who resolved a report)
--     become the nil uuid, which names no one;
--   - deletes the resolutions of reports against the account's messages;
--   - deletes the GoTrue user, and with it, by cascade, the profile, the
--     sessions, the diaries, messages, discussions, rooms, reads, pins,
--     reports it sent, activity days, views, roles and every other row of
--     the account.
--
-- An admin account cannot ask to be erased (OGA10): another admin must take
-- the role away first, so the community never loses its last admin this
-- way. The account's photos (media_images, 20261221130000) lose their
-- user_id with the GoTrue user (on delete set null), so they are unreadable
-- at once and the Worker's hourly removal deletes their files from R2 and
-- then their rows. Additive: no table the Worker reads changes shape.

create table public.account_erasures (
  user_id uuid primary key references auth.users (id) on delete cascade,
  reason text not null
    constraint account_erasures_reason_known check (reason in ('self', 'banned')),
  requested_at timestamptz not null default now(),
  erase_after timestamptz not null,
  constraint account_erasures_after_request check (erase_after > requested_at)
);

comment on table public.account_erasures is
  'Accounts waiting to be erased by privacy_purge, and why: self (asked, cancelled by a new session) or banned (cancelled when the ban is revisited).';

create index account_erasures_erase_after_idx on public.account_erasures (erase_after);

alter table public.account_erasures enable row level security;
revoke all on table public.account_erasures from public, anon, authenticated, service_role;
grant select on table public.account_erasures to service_role;

-- The audit log and the XP history stay append-only. Inside account_erase
-- (the transaction-local setting oglab.account_erase, holding the erased
-- account's id) the audit log lets through an update that only clears the
-- erased account from a row (its actor, or its target with the details),
-- and the XP history lets through the delete of that account's own rows and
-- an update that only turns the account, as the staff who adjusted another
-- account's XP, into the nil uuid (an adjustment must name an actor).
create or replace function public.access_audit_log_refuse_change()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_erased text := nullif(current_setting('oglab.account_erase', true), '');
begin
  if tg_op = 'DELETE'
    and current_setting('oglab.privacy_purge', true) = 'on'
    and old.occurred_at < now() - interval '5 years' then
    return old;
  end if;

  if tg_op = 'UPDATE'
    and v_erased is not null
    and new.id = old.id
    and new.occurred_at = old.occurred_at
    and new.action = old.action
    and new.role_id is not distinct from old.role_id
    and new.live_class_id is not distinct from old.live_class_id
    and (
      new.actor_id is not distinct from old.actor_id
      or (old.actor_id::text = v_erased and new.actor_id is null)
    )
    and (
      (new.target_user_id is not distinct from old.target_user_id and new.details = old.details)
      or (old.target_user_id::text = v_erased and new.target_user_id is null and new.details = '{}'::jsonb)
    )
    and (old.actor_id::text = v_erased or old.target_user_id::text = v_erased) then
    return new;
  end if;

  raise exception 'access_audit_log rows are never changed or removed'
    using errcode = 'OGA10';
end;
$$;

revoke all on function public.access_audit_log_refuse_change() from public, anon, authenticated, service_role;

create or replace function public.xp_events_refuse_change()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_erased text := nullif(current_setting('oglab.account_erase', true), '');
begin
  if tg_op = 'DELETE' and v_erased is not null and old.user_id::text = v_erased then
    return old;
  end if;

  if tg_op = 'UPDATE'
    and v_erased is not null
    and old.actor_id::text = v_erased
    and new.actor_id = '00000000-0000-0000-0000-000000000000'
    and new.id = old.id
    and new.occurred_at = old.occurred_at
    and new.user_id = old.user_id
    and new.source = old.source
    and new.delta = old.delta
    and new.reason is not distinct from old.reason then
    return new;
  end if;

  raise exception 'xp_events rows are never changed or removed'
    using errcode = 'OGA11';
end;
$$;

revoke all on function public.xp_events_refuse_change() from public, anon, authenticated, service_role;

create function public.account_erase(p_user uuid)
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

  delete from auth.users where id = p_user;
end;
$$;

revoke all on function public.account_erase(uuid) from public, anon, authenticated, service_role;

-- The account asks to be erased. The Worker calls it only after checking
-- the password; the session must be open. Ends every session of the account
-- and answers when the erasure happens.
create function public.account_erasure_request(p_user uuid, p_session uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_after timestamptz;
begin
  if not exists (
    select 1 from public.app_sessions
    where session_id = p_session and user_id = p_user and ended_at is null and ends_at > now()
  ) then
    raise exception 'the session is not open'
      using errcode = 'OGA01';
  end if;

  if public.access_holds_admin(p_user) then
    raise exception 'an admin account cannot ask to be erased; another admin must remove the role first'
      using errcode = 'OGA10';
  end if;

  insert into public.account_erasures (user_id, reason, requested_at, erase_after)
  values (p_user, 'self', now(), now() + interval '7 days')
  on conflict (user_id) do update
  set reason = 'self', requested_at = excluded.requested_at, erase_after = excluded.erase_after
  where public.account_erasures.reason <> 'banned'
  returning erase_after into v_after;

  perform public.access_end_account_sessions(p_user, 'deactivated', null);

  return jsonb_build_object('eraseAfter', coalesce(v_after, (select erase_after from public.account_erasures where user_id = p_user)));
end;
$$;

revoke all on function public.account_erasure_request(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.account_erasure_request(uuid, uuid) to service_role;

-- A new session cancels the account's own request.
create function public.account_erasures_cancel_on_session()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  delete from public.account_erasures where user_id = new.user_id and reason = 'self';
  return null;
end;
$$;

revoke all on function public.account_erasures_cancel_on_session() from public, anon, authenticated, service_role;

create trigger app_sessions_cancel_erasure
  after insert on public.app_sessions
  for each row execute function public.account_erasures_cancel_on_session();

-- A ban schedules the erasure; revisiting it cancels it.
create function public.account_erasures_follow_ban()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if new.standing = 'banned' and (tg_op = 'INSERT' or old.standing <> 'banned') then
    insert into public.account_erasures (user_id, reason, requested_at, erase_after)
    values (new.user_id, 'banned', now(), now() + interval '7 days')
    on conflict (user_id) do update
    set reason = 'banned', requested_at = excluded.requested_at, erase_after = excluded.erase_after;
  elsif new.standing <> 'banned' and tg_op = 'UPDATE' and old.standing = 'banned' then
    delete from public.account_erasures where user_id = new.user_id and reason = 'banned';
  end if;

  return null;
end;
$$;

revoke all on function public.account_erasures_follow_ban() from public, anon, authenticated, service_role;

create trigger account_access_follow_ban
  after insert or update of standing on public.account_access
  for each row execute function public.account_erasures_follow_ban();

-- Erases every account whose time has come and whose reason still holds.
create function public.account_erasures_run()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_count integer := 0;
begin
  for v_user in
    select e.user_id
    from public.account_erasures e
    where e.erase_after <= now()
      and (
        (e.reason = 'self' and not public.access_holds_admin(e.user_id))
        or (e.reason = 'banned' and (public.access_account_row(e.user_id)).standing = 'banned')
      )
    order by e.erase_after
    for update of e skip locked
  loop
    perform public.account_erase(v_user);
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function public.account_erasures_run() from public, anon, authenticated, service_role;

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

notify pgrst, 'reload schema';
