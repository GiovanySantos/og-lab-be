-- The forced change records only a change still pending on an open session
-- (auth layer review, M1). GoTrue answers PUT /user before the backend calls
-- account_password_changed; an admin reset that lands in between ends this
-- session and arms a new temporary password the admin knows. Clearing the
-- pending change then would make that password permanent, so the function
-- now returns 0 and changes nothing unless, under the account_status row
-- lock, the account is active, its change is pending and has not expired,
-- and the session's registry row is open. The backend answers that 0 with
-- 401. Same signature, so the grants of 20261130120500 stay; they are
-- restated here.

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
      updated_at = now()
  where user_id = p_user;

  perform public.access_end_account_sessions(p_user, 'password_changed', p_session);

  return 1;
end;
$$;

revoke all on function public.account_password_changed(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.account_password_changed(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
