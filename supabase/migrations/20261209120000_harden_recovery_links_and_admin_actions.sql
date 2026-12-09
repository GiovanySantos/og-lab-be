-- Security review of 2026-12-09 (main 4da6d5b). Additive: one new nullable
-- column and four functions replaced with the same signatures, so the
-- previous Worker version keeps working against this schema.
--
-- M-1  After a recovery link was opened, the old password could still set a
--      new one: session_open_from_link armed a pending change that never
--      expired ('infinity'), session_open lets a password sign-in through
--      while a change is pending, and account_password_changed needed only
--      the pending flag. The backend now replaces the GoTrue password with a
--      random one nobody sees before it opens the link's session; here:
--      - a link-opened pending change expires 1 hour after the link was
--        opened, the link's own lifetime, instead of never;
--      - account_status.link_session_id remembers the session the link
--        opened, and account_password_changed accepts the change only from
--        that session while it is set (and clears it on success);
--      - the pending changes links already opened ('infinity') get the same
--        1 hour from now.
-- L-1  An admin could reactivate another admin the operator deactivated:
--      admin_set_active now refuses another admin (OGA10) in both
--      directions. The backend checks the same before the GoTrue unban.
-- Rename: admin_record_rename refuses another admin (OGA10), like every
--      other action on an admin; the backend checks it before GoTrue.
-- Audit: the reactivation row wrote `registered` swapped (true for an
--      account with no account_status row, false for one with a row); it now
--      writes whether the account was registered before the call. Rows
--      already written are left as they are.

alter table public.account_status
  add column link_session_id uuid;

comment on column public.account_status.link_session_id is
  'The session an e-mailed link opened while its pending change lasts: only that session may complete the change (security review M-1, 2026-12-09). Null otherwise.';

update public.account_status
set temporary_password_expires_at = now() + interval '1 hour',
    updated_at = now()
where must_change_password
  and temporary_password_expires_at = 'infinity';

-- As in 20261208150000, with a pending change that expires in 1 hour and is
-- bound to this session.
create or replace function public.session_open_from_link(p_user uuid, p_session uuid, p_kind text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status public.account_status;
begin
  select * into v_status
  from public.account_status
  where user_id = p_user
  for update;

  if not found
    or not v_status.is_active
    or (public.access_account_row(p_user)).standing <> 'ok'
    or p_kind is null
    or p_kind not in ('invite', 'recovery')
    or not exists (select 1 from auth.sessions where id = p_session and user_id = p_user) then
    delete from auth.sessions where id = p_session and user_id = p_user;

    return jsonb_build_object('open', false, 'reason', 'deactivated');
  end if;

  update public.account_status
  set must_change_password = true,
      temporary_password_expires_at = now() + interval '1 hour',
      link_session_id = p_session,
      updated_at = now()
  where user_id = p_user;

  if p_kind = 'recovery' then
    perform public.access_end_account_sessions(p_user, 'password_reset', p_session);
  end if;

  insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
  values (p_session, p_user, false, now(), now() + interval '7 days');

  return public.access_context(p_user, p_session);
end;
$$;

-- As in 20261130130000, plus: a change a link opened is completed only by
-- the session the link opened.
create or replace function public.account_password_changed(p_user uuid, p_session uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status public.account_status;
begin
  select * into v_status from public.account_status where user_id = p_user for update;

  if not found
    or not v_status.is_active
    or not v_status.must_change_password
    or v_status.temporary_password_expires_at <= now()
    or (v_status.link_session_id is not null and v_status.link_session_id <> p_session)
    or not exists (
      select 1
      from public.app_sessions
      where session_id = p_session
        and user_id = p_user
        and ended_at is null
        and ends_at > now()
    ) then
    return 0;
  end if;

  update public.account_status
  set must_change_password = false,
      temporary_password_expires_at = null,
      link_session_id = null,
      updated_at = now()
  where user_id = p_user;

  perform public.access_end_account_sessions(p_user, 'password_changed', p_session);

  return 1;
end;
$$;

-- As in 20261208120100, plus OGA10 on reactivating another admin, and the
-- audit row's `registered` no longer swapped.
create or replace function public.admin_set_active(p_actor uuid, p_user uuid, p_active boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status public.account_status;
  v_registered boolean;
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);

  if p_active is null then
    raise exception 'p_active is required'
      using errcode = 'OGA06';
  end if;

  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'no such account'
      using errcode = 'OGA02';
  end if;

  if not p_active and p_user = p_actor then
    raise exception 'an admin cannot deactivate their own account'
      using errcode = 'OGA03';
  end if;

  if p_user <> p_actor and exists (
    select 1
    from public.user_roles
    where user_id = p_user
      and role_id = '00000000-0000-4000-8000-000000000001'
  ) then
    raise exception 'the action targets another admin account'
      using errcode = 'OGA10';
  end if;

  select * into v_status from public.account_status where user_id = p_user for update;
  v_registered := found;

  if not p_active then
    if public.access_is_last_active_admin(p_user) then
      raise exception 'this is the last active admin'
        using errcode = 'OGA04';
    end if;

    if v_registered and v_status.is_active then
      update public.account_status
      set is_active = false, updated_at = now()
      where user_id = p_user;

      insert into public.access_audit_log (actor_id, action, target_user_id)
      values (p_actor, 'account_deactivated', p_user);
    end if;

    perform public.access_end_account_sessions(p_user, 'deactivated', null);
  elsif not v_registered then
    insert into public.account_status (user_id, is_active, must_change_password, temporary_password_expires_at)
    values (p_user, true, true, now());

    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (p_actor, 'account_reactivated', p_user, jsonb_build_object('registered', false));
  elsif not v_status.is_active then
    update public.account_status
    set is_active = true, updated_at = now()
    where user_id = p_user;

    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (p_actor, 'account_reactivated', p_user, jsonb_build_object('registered', true));
  end if;

  return public.access_account_json(p_user);
end;
$$;

-- As in 20261130120500, plus OGA10 on renaming another admin.
create or replace function public.admin_record_rename(
  p_actor uuid,
  p_user uuid,
  p_previous_name text,
  p_display_name text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);

  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'no such account'
      using errcode = 'OGA02';
  end if;

  if p_user <> p_actor and exists (
    select 1
    from public.user_roles
    where user_id = p_user
      and role_id = '00000000-0000-4000-8000-000000000001'
  ) then
    raise exception 'the action targets another admin account'
      using errcode = 'OGA10';
  end if;

  if p_previous_name is distinct from p_display_name then
    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (
      p_actor,
      'account_renamed',
      p_user,
      jsonb_build_object('from', p_previous_name, 'to', p_display_name)
    );
  end if;

  return public.access_account_json(p_user);
end;
$$;

revoke all on function public.session_open_from_link(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.account_password_changed(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_active(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.admin_record_rename(uuid, uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.session_open_from_link(uuid, uuid, text) to service_role;
grant execute on function public.account_password_changed(uuid, uuid) to service_role;
grant execute on function public.admin_set_active(uuid, uuid, boolean) to service_role;
grant execute on function public.admin_record_rename(uuid, uuid, text, text) to service_role;

notify pgrst, 'reload schema';
