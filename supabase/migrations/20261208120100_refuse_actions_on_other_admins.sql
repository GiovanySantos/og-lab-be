-- No admin acts on another admin (security audit L-3). Any admin could reset
-- another admin's password, and the temporary password came back to them,
-- or deactivate another admin or remove their admin role: one compromised or
-- careless admin account could take over or lock out every other one. These
-- four functions now refuse with OGA10 when the target holds the admin role
-- and is not the actor:
--   admin_set_active         deactivating (reactivating stays allowed)
--   admin_prepare_password_reset, admin_confirm_password_reset
--   admin_set_account_roles  a set that removes admin (adding roles stays allowed)
-- The checks run after the actor, existence and self checks, under the same
-- advisory lock, so self.json still wins for the signed-in account, and an
-- admin may still drop their own admin role while another usable admin
-- remains (OGA04 otherwise). Only the operator, with direct SQL as postgres
-- (supabase/scripts/grant-first-admin.sql and its like), may deactivate,
-- reset or demote an admin.
--
-- New SQLSTATE: OGA10  the action targets another admin account
--
-- Same signatures, so the privileges of 20261130120500 stay; they are
-- restated here.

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

  select * into v_status from public.account_status where user_id = p_user for update;
  v_registered := found;

  if not p_active then
    if p_user = p_actor then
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
    values (p_actor, 'account_reactivated', p_user, jsonb_build_object('registered', true));
  elsif not v_status.is_active then
    update public.account_status
    set is_active = true, updated_at = now()
    where user_id = p_user;

    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (p_actor, 'account_reactivated', p_user, jsonb_build_object('registered', false));
  end if;

  return public.access_account_json(p_user);
end;
$$;

create or replace function public.admin_prepare_password_reset(p_actor uuid, p_user uuid)
returns integer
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

  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'no such account'
      using errcode = 'OGA02';
  end if;

  if p_user = p_actor then
    raise exception 'an admin cannot reset their own password'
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

  perform public.access_end_account_sessions(p_user, 'password_reset', null);

  if v_registered
    and v_status.must_change_password
    and v_status.temporary_password_expires_at = '-infinity' then
    return 0;
  end if;

  if v_registered then
    update public.account_status
    set must_change_password = true,
        temporary_password_expires_at = '-infinity',
        updated_at = now()
    where user_id = p_user;
  else
    insert into public.account_status (user_id, is_active, must_change_password, temporary_password_expires_at)
    values (p_user, false, true, '-infinity');
  end if;

  insert into public.access_audit_log (actor_id, action, target_user_id)
  values (p_actor, 'password_reset', p_user);

  return 1;
end;
$$;

create or replace function public.admin_confirm_password_reset(p_actor uuid, p_user uuid)
returns integer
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

  if p_user = p_actor then
    raise exception 'an admin cannot reset their own password'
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

  update public.account_status
  set temporary_password_expires_at = now() + interval '7 days',
      updated_at = now()
  where user_id = p_user
    and must_change_password;

  if not found then
    raise exception 'no reset is pending for this account';
  end if;

  return 1;
end;
$$;

create or replace function public.admin_set_account_roles(
  p_actor uuid,
  p_user uuid,
  p_role_ids uuid[],
  p_expected_role_ids uuid[]
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_current uuid[];
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);

  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'no such account'
      using errcode = 'OGA02';
  end if;

  perform public.access_check_role_ids(p_role_ids);

  if p_expected_role_ids is null then
    raise exception 'the expected role ids are required'
      using errcode = 'OGA06';
  end if;

  select coalesce(array_agg(role_id), '{}') into v_current
  from public.user_roles
  where user_id = p_user;

  if not public.access_same_role_set(v_current, p_expected_role_ids) then
    raise exception 'the role set changed since it was read'
      using errcode = 'OGA05';
  end if;

  if p_user <> p_actor
    and '00000000-0000-4000-8000-000000000001' = any (v_current)
    and not ('00000000-0000-4000-8000-000000000001' = any (p_role_ids)) then
    raise exception 'the action targets another admin account'
      using errcode = 'OGA10';
  end if;

  if '00000000-0000-4000-8000-000000000001' = any (v_current)
    and not ('00000000-0000-4000-8000-000000000001' = any (p_role_ids))
    and public.access_is_last_active_admin(p_user) then
    raise exception 'this is the last active admin'
      using errcode = 'OGA04';
  end if;

  if public.access_same_role_set(v_current, p_role_ids) then
    return public.access_account_json(p_user);
  end if;

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_actor,
    'account_roles_changed',
    p_user,
    jsonb_build_object(
      'added', public.access_role_list(array(select x from unnest(p_role_ids) as x where x <> all (v_current))),
      'removed', public.access_role_list(array(select x from unnest(v_current) as x where x <> all (p_role_ids)))
    )
  );

  delete from public.user_roles
  where user_id = p_user
    and role_id <> all (p_role_ids);

  insert into public.user_roles (user_id, role_id, granted_by)
  select p_user, x, p_actor
  from unnest(p_role_ids) as x
  on conflict (user_id, role_id) do nothing;

  return public.access_account_json(p_user);
end;
$$;

revoke all on function public.admin_set_active(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.admin_prepare_password_reset(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_confirm_password_reset(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_account_roles(uuid, uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.admin_set_active(uuid, uuid, boolean) to service_role;
grant execute on function public.admin_prepare_password_reset(uuid, uuid) to service_role;
grant execute on function public.admin_confirm_password_reset(uuid, uuid) to service_role;
grant execute on function public.admin_set_account_roles(uuid, uuid, uuid[], uuid[]) to service_role;

notify pgrst, 'reload schema';
