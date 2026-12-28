-- The superadmin (owner, 2026-12-28: «criar um cargo acima do admin [...]
-- para conseguir administrar os admins, quero ter permissão total de fazer
-- qualquer modificação e exclusão nos admins», and, on the scope, «Isso e
-- apagar a conta de vez»). See docs/decisions/2026-12-28-superadmin.md.
--
-- - A second system role, superadmin, with the fixed id the backend names
--   SUPERADMIN_ROLE_ID. It comes on top of admin: the operator's script
--   (supabase/scripts/grant-superadmin.sql, operator_grant_superadmin) gives
--   it only to an active account that already holds admin, and nothing in
--   the app gives it, takes it away, or lets a superadmin drop admin. One
--   account at most holds it, and its row in user_roles is never updated or
--   deleted (a unique index and a trigger; see below).
-- - No admin acts on another admin (security audit L-3, OGA10) still holds,
--   with one exception: a superadmin may act on an admin who is not a
--   superadmin. Nobody acts on a superadmin through the app, another
--   superadmin included; only the operator does, with direct SQL.
--   access_refuse_protected_target holds that rule, and every function that
--   refused another admin now calls it: access_require_other_member (the
--   standing, the exceptions, the report queue, the rooms, the community),
--   admin_set_active, admin_prepare_password_reset, admin_set_account_roles
--   and admin_record_rename. second_factor_of now refuses a superadmin too,
--   so no admin can strip a superadmin's devices.
-- - admin_erase_account erases an account at once, through account_erase
--   (20261222140000, 20261223200200): only a superadmin may call it, never on
--   itself (OGA03) or on another superadmin (OGA10). One audit row,
--   account_erased, keeps the actor and whether the account was an admin,
--   never a name, an e-mail or the erased id.
--
-- Additive: no table the Worker reads changes shape, and a Worker before
-- this change keeps the same answers for every admin who is not a
-- superadmin, which until the operator runs the script is everyone.

-- The role. roles_protect_system refuses any system role but the one its
-- own migration inserted, so the trigger is set aside for this one insert.
alter table public.roles disable trigger roles_system_protected;

insert into public.roles (id, name, is_system)
values ('00000000-0000-4000-8000-000000000002', 'superadmin', true);

alter table public.roles enable trigger roles_system_protected;

comment on table public.roles is
  'Roles that decide who may see and join each live class. The system roles: admin manages them; superadmin, on top of admin, also manages the other admins. Written only by the access functions and the operator''s scripts.';

-- The audit log names the operator's grant and the erasure; the check only
-- widens.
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
      'partner_report_paused',
      'room_report_ignored',
      'room_report_message_deleted',
      'room_report_author_suspended',
      'privacy_activity_metrics_changed',
      'legal_accepted',
      'media.space',
      'second_factor_added',
      'second_factor_removed',
      'community_message_removed',
      'community_report_ignored',
      'community_report_author_suspended',
      'community_tab_created',
      'community_tab_archived',
      'community_tab_unarchived',
      'operator_grant_superadmin',
      'account_erased'
    )
  );

-- One account at most holds superadmin, and once granted it stays (owner,
-- 2026-12-28: «apenas 1 pessoa assuma esse cargo e esse cargo não seja
-- retirado do meu perfil»). The unique index refuses a second holder, the
-- operator's script included; the trigger refuses any update or delete of
-- the holder's row, so no function, no cascade from auth.users (an erasure)
-- and no direct SQL takes it away unless someone with the database owner's
-- rights first disables the trigger on purpose.
create unique index user_roles_one_superadmin_key
  on public.user_roles (role_id)
  where role_id = '00000000-0000-4000-8000-000000000002';

create function public.user_roles_keep_superadmin()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if old.role_id = '00000000-0000-4000-8000-000000000002' then
    raise exception 'the superadmin role is never removed or moved'
      using errcode = 'OGA08';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke all on function public.user_roles_keep_superadmin() from public, anon, authenticated, service_role;

create trigger user_roles_superadmin_kept
  before update or delete on public.user_roles
  for each row execute function public.user_roles_keep_superadmin();

create function public.access_holds_superadmin(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles
    where user_id = p_user
      and role_id = '00000000-0000-4000-8000-000000000002'
  );
$$;

-- OGA10 when p_user is another account that holds admin or superadmin,
-- unless the actor is a superadmin and p_user is not one. The signed-in account itself is the
-- self rules' (OGA03), never this one's.
create function public.access_refuse_protected_target(p_actor uuid, p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_user is distinct from p_actor
    and (public.access_holds_admin(p_user) or public.access_holds_superadmin(p_user))
    and (public.access_holds_superadmin(p_user) or not public.access_holds_superadmin(p_actor)) then
    raise exception 'the action targets another admin account'
      using errcode = 'OGA10';
  end if;
end;
$$;

-- As in 20261208140300, with the target rule above.
create or replace function public.access_require_other_member(p_actor uuid, p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_user = p_actor then
    raise exception 'this action cannot target the signed-in account'
      using errcode = 'OGA03';
  end if;

  perform public.access_refuse_protected_target(p_actor, p_user);
end;
$$;

-- As in 20261209120000, with the target rule above.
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

  perform public.access_refuse_protected_target(p_actor, p_user);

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

-- As in 20261208120100, with the target rule above.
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

  perform public.access_refuse_protected_target(p_actor, p_user);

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

-- As in 20261208120100, with the target rule above: a superadmin may take
-- admin from an admin who is not a superadmin, and nobody changes another
-- superadmin's roles (OGA10). No set may add or remove
-- superadmin, and a superadmin may not drop their own admin (OGA08, the
-- system role's refusal): only the operator changes either.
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

  if p_user <> p_actor and '00000000-0000-4000-8000-000000000002' = any (v_current) then
    raise exception 'the action targets a superadmin account'
      using errcode = 'OGA10';
  end if;

  if ('00000000-0000-4000-8000-000000000002' = any (v_current))
    <> ('00000000-0000-4000-8000-000000000002' = any (p_role_ids))
    or (
      '00000000-0000-4000-8000-000000000002' = any (v_current)
      and not ('00000000-0000-4000-8000-000000000001' = any (p_role_ids))
    ) then
    raise exception 'only the operator grants or removes the superadmin role'
      using errcode = 'OGA08';
  end if;

  if '00000000-0000-4000-8000-000000000001' = any (v_current)
    and not ('00000000-0000-4000-8000-000000000001' = any (p_role_ids)) then
    perform public.access_refuse_protected_target(p_actor, p_user);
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

-- As in 20261209120000, with the target rule above.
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

  perform public.access_refuse_protected_target(p_actor, p_user);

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

-- As in 20261130120500, plus OGA08 for the superadmin role: an account is
-- never created holding it.
create or replace function public.admin_register_account(p_actor uuid, p_user uuid, p_role_ids uuid[])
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

  perform public.access_check_role_ids(p_role_ids);

  if '00000000-0000-4000-8000-000000000002' = any (p_role_ids) then
    raise exception 'only the operator grants the superadmin role'
      using errcode = 'OGA08';
  end if;

  insert into public.account_status (user_id, is_active, must_change_password, temporary_password_expires_at)
  values (p_user, true, true, now() + interval '7 days')
  on conflict (user_id) do nothing;

  if not found then
    return public.access_account_json(p_user);
  end if;

  insert into public.user_roles (user_id, role_id, granted_by)
  select p_user, x, p_actor
  from unnest(p_role_ids) as x;

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_actor,
    'account_created',
    p_user,
    jsonb_build_object(
      'displayName', (select nullif(raw_app_meta_data ->> 'display_name', '') from auth.users where id = p_user),
      'roles', public.access_role_list(p_role_ids)
    )
  );

  return public.access_account_json(p_user);
end;
$$;

-- As in 20261223190500, plus OGA10 for another superadmin's devices: an
-- admin reads them, and so removes them, only for an account the target
-- rule lets them act on, or for any account that is not a superadmin.
create or replace function public.second_factor_of(p_actor uuid, p_target uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);
  perform public.access_require_account(p_target);

  if p_target <> p_actor and public.access_holds_superadmin(p_target) then
    raise exception 'the action targets a superadmin account'
      using errcode = 'OGA10';
  end if;

  return public.second_factor_list(p_target);
end;
$$;

-- DELETE /admin/accounts/{id}: a superadmin erases another account at once,
-- an admin's included. OGA01 unless the actor is an active admin who holds
-- superadmin, OGA02 for no account, OGA03 for the actor, OGA10 for another
-- superadmin. The last-admin rule needs no check: the actor is an admin who
-- stays.
create function public.admin_erase_account(p_actor uuid, p_user uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_was_admin boolean;
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);

  if not public.access_holds_superadmin(p_actor) then
    raise exception 'the actor is not a superadmin'
      using errcode = 'OGA01';
  end if;

  perform public.access_require_account(p_user);

  if p_user = p_actor then
    raise exception 'a superadmin cannot erase their own account here'
      using errcode = 'OGA03';
  end if;

  perform public.access_refuse_protected_target(p_actor, p_user);

  v_was_admin := public.access_holds_admin(p_user);

  perform public.access_end_account_sessions(p_user, 'deactivated', null);
  delete from public.account_erasures where user_id = p_user;
  perform public.account_erase(p_user);

  insert into public.access_audit_log (actor_id, action, details)
  values (p_actor, 'account_erased', jsonb_build_object('wasAdmin', v_was_admin));

  return jsonb_build_object('erased', true);
end;
$$;

-- The operator's script (supabase/scripts/grant-superadmin.sql): grants
-- superadmin to an active account that already holds admin. Idempotent; an
-- unknown e-mail raises OGA02; an inactive account, one without admin, or
-- any account while another holds superadmin raises 55000; nothing changes. One audit row, with a null actor, when it
-- grants.
create function public.operator_grant_superadmin(p_email text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid;
begin
  perform pg_advisory_xact_lock(1869048930, 1);

  select id into v_user from auth.users where lower(email) = lower(btrim(p_email));

  if v_user is null then
    raise exception 'no account has this e-mail'
      using errcode = 'OGA02';
  end if;

  if not exists (
    select 1
    from public.account_status s
    join public.user_roles r on r.user_id = s.user_id
    where s.user_id = v_user
      and s.is_active
      and r.role_id = '00000000-0000-4000-8000-000000000001'
  ) then
    raise exception 'the account is not an active admin'
      using errcode = '55000',
            hint = 'Grant admin first (supabase/scripts/grant-first-admin.sql), or reactivate the account.';
  end if;

  if public.access_holds_superadmin(v_user) then
    return 'no change';
  end if;

  if exists (
    select 1 from public.user_roles
    where role_id = '00000000-0000-4000-8000-000000000002'
  ) then
    raise exception 'another account already holds the superadmin role'
      using errcode = '55000';
  end if;

  insert into public.user_roles (user_id, role_id, granted_by)
  values (v_user, '00000000-0000-4000-8000-000000000002', null);

  insert into public.access_audit_log (actor_id, action, target_user_id, role_id, details)
  values (
    null,
    'operator_grant_superadmin',
    v_user,
    '00000000-0000-4000-8000-000000000002',
    '{}'::jsonb
  );

  return 'superadmin_granted';
end;
$$;

revoke all on function public.access_holds_superadmin(uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_refuse_protected_target(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_require_other_member(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_active(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.admin_prepare_password_reset(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_account_roles(uuid, uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.admin_record_rename(uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_register_account(uuid, uuid, uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.second_factor_of(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_erase_account(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.operator_grant_superadmin(text) from public, anon, authenticated, service_role;
grant execute on function public.admin_set_active(uuid, uuid, boolean) to service_role;
grant execute on function public.admin_prepare_password_reset(uuid, uuid) to service_role;
grant execute on function public.admin_set_account_roles(uuid, uuid, uuid[], uuid[]) to service_role;
grant execute on function public.admin_record_rename(uuid, uuid, text, text) to service_role;
grant execute on function public.admin_register_account(uuid, uuid, uuid[]) to service_role;
grant execute on function public.second_factor_of(uuid, uuid) to service_role;
grant execute on function public.admin_erase_account(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
