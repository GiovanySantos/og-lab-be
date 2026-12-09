-- The e-mailed invite and recovery links (contracts/session/v1, «E-mail
-- links», and contracts/admin/v1, «Invites and resets by e-mail»). Two new
-- functions, executable by the service role alone; nothing existing changes.

-- Who «Esqueci minha senha» and the staff reset write to. NULL when no
-- account has the e-mail; otherwise whether it may get an e-mail at all
-- (active, neither banned at GoTrue nor deleted, standing ok) and whether its
-- invite was never used: GoTrue confirms the e-mail when an invite link is
-- verified, so an unconfirmed account has never set a password, and gets a
-- new invite instead of a recovery e-mail (readings chosen 12).
create function public.session_recovery_target(p_email text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user auth.users;
  v_status public.account_status;
begin
  select * into v_user
  from auth.users
  where lower(email) = lower(trim(p_email))
    and not is_sso_user
  order by created_at
  limit 1;

  if not found then
    return null;
  end if;

  select * into v_status from public.account_status where user_id = v_user.id;

  return jsonb_build_object(
    'eligible',
      coalesce(v_status.is_active, false)
      and (v_user.banned_until is null or v_user.banned_until <= now())
      and v_user.deleted_at is null
      and (public.access_account_row(v_user.id)).standing = 'ok',
    'invitePending', v_user.email_confirmed_at is null
  );
end;
$$;

-- Registers the session GoTrue's verify just opened for an e-mailed link,
-- as a browser-session sign-in with a pending change that does not expire
-- ('infinity'): it ends when the password is set (account_password_changed).
-- A recovery link also ends every other session of the account. An account
-- that cannot sign in (no account_status row, inactive, standing not ok), a
-- kind other than invite or recovery, or a session GoTrue does not have gets
-- its GoTrue session deleted and the same refusal as session_open.
create function public.session_open_from_link(p_user uuid, p_session uuid, p_kind text)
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
      temporary_password_expires_at = 'infinity',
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

revoke all on function public.session_recovery_target(text) from public, anon, authenticated, service_role;
revoke all on function public.session_open_from_link(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.session_recovery_target(text) to service_role;
grant execute on function public.session_open_from_link(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
