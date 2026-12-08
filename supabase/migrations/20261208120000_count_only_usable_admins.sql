-- The last-admin check counts only admins who can still sign in (security
-- audit L-7). access_is_last_active_admin counted every other active admin,
-- including one whose temporary password expired or whose reset is still
-- prepared ('-infinity'), and one GoTrue bans; with such an admin left, the
-- last usable admin could still remove their own admin role and leave the
-- panel with nobody able to use it. Another admin now counts only when the
-- account is active, has no pending change or an unexpired one, and is
-- neither banned nor deleted at GoTrue. The account being checked itself is
-- tested as before. Same signature, so the privileges of 20261130120500 stay;
-- they are restated here.

create or replace function public.access_is_last_active_admin(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
      select 1
      from public.account_status s
      join public.user_roles r on r.user_id = s.user_id
      where s.user_id = p_user
        and s.is_active
        and r.role_id = '00000000-0000-4000-8000-000000000001'
    )
    and not exists (
      select 1
      from public.account_status s
      join public.user_roles r on r.user_id = s.user_id
      join auth.users u on u.id = s.user_id
      where s.user_id <> p_user
        and s.is_active
        and r.role_id = '00000000-0000-4000-8000-000000000001'
        and (not s.must_change_password or s.temporary_password_expires_at > now())
        and (u.banned_until is null or u.banned_until <= now())
        and u.deleted_at is null
    );
$$;

revoke all on function public.access_is_last_active_admin(uuid) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
