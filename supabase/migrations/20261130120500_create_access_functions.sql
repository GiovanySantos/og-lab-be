-- The access functions (auth layer spec, «Data model and migrations»). Every
-- write to account_status, app_sessions, roles, user_roles, live_class_roles
-- and access_audit_log happens here. Each function is SECURITY DEFINER,
-- owned by postgres, with an empty search_path; reads are STABLE and writes
-- VOLATILE (L7). The service role may execute only the functions the backend
-- calls; the helpers, the operator's operator_grant_admin and the trigger
-- functions run for their owner alone.
--
-- Errors the backend maps carry their own SQLSTATE and never a token, a
-- password or an e-mail:
--   OGA01  p_actor is not an active admin (H4)
--   OGA02  the account, role or class does not exist
--   OGA03  the action targets the signed-in account (self)
--   OGA04  it would leave no active admin (last admin)
--   OGA05  expectedRoleIds no longer matches the stored set (stale, M3)
--   OGA06  invalid input (an unknown or repeated role id, a bad name)
--   OGA07  a role with this name exists
--   OGA08  the system role cannot be changed
--   OGA09  the role is the only role of a class that has not ended
--
-- Every admin write takes pg_advisory_xact_lock(1869048930, 1) first: the
-- first key is 'oglb' as a 32-bit integer, the namespace; the second names
-- access management. The actor, last-admin, self and stale checks then run
-- on a stable state. A function that changes one account then takes its
-- account_status row for update (M4).

-- Helpers: no grant, so only the functions below (as postgres) run them.

create function public.access_require_admin(p_actor uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.account_status s
    join public.user_roles r on r.user_id = s.user_id
    where s.user_id = p_actor
      and s.is_active
      and r.role_id = '00000000-0000-4000-8000-000000000001'
  ) then
    raise exception 'the actor is not an active admin'
      using errcode = 'OGA01';
  end if;
end;
$$;

create function public.access_is_last_active_admin(p_user uuid)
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
      where s.user_id <> p_user
        and s.is_active
        and r.role_id = '00000000-0000-4000-8000-000000000001'
    );
$$;

create function public.access_check_role_ids(p_role_ids uuid[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_role_ids is null
    or cardinality(p_role_ids) > 50
    or (select count(distinct x) from unnest(p_role_ids) as x) <> cardinality(p_role_ids)
    or exists (
      select 1
      from unnest(p_role_ids) as x
      where not exists (select 1 from public.roles r where r.id = x)
    ) then
    raise exception 'the role ids are invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

-- Compares role sets as sets, so order never makes a write stale.
create function public.access_same_role_set(p_left uuid[], p_right uuid[])
returns boolean
language sql
immutable
security definer
set search_path = ''
as $$
  select coalesce((select array_agg(distinct x order by x) from unnest(p_left) as x), '{}')
    = coalesce((select array_agg(distinct x order by x) from unnest(p_right) as x), '{}');
$$;

create function public.access_role_list(p_role_ids uuid[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name) order by r.id::text),
    '[]'::jsonb
  )
  from public.roles r
  where r.id = any (p_role_ids);
$$;

-- The account as admin v1 shows it; null when the user does not exist.
create function public.access_account_json(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', u.id,
    'email', u.email,
    'displayName', nullif(u.raw_app_meta_data ->> 'display_name', ''),
    'status', case when s.is_active then 'active' else 'inactive' end,
    'mustChangePassword', coalesce(s.must_change_password, false),
    'roleIds', coalesce(
      (select jsonb_agg(r.role_id order by r.role_id::text) from public.user_roles r where r.user_id = u.id),
      '[]'::jsonb
    ),
    'createdAt', u.created_at
  )
  from auth.users u
  left join public.account_status s on s.user_id = u.id
  where u.id = p_user;
$$;

-- The role as admin v1 shows it. liveClassCount counts only classes that
-- have not ended, the ones «Acesso às aulas ao vivo» shows.
create function public.access_role_json(p_role uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.id,
    'name', r.name,
    'isSystem', r.is_system,
    'accountCount', (select count(*) from public.user_roles ur where ur.role_id = r.id),
    'liveClassCount', (
      select count(*)
      from public.live_class_roles lcr
      join public.live_classes lc on lc.id = lcr.live_class_id
      where lcr.role_id = r.id
        and lc.ends_at > now()
    )
  )
  from public.roles r
  where r.id = p_role;
$$;

-- The class with its role ids; the backend derives startsAt and the status.
create function public.access_live_class_json(p_class text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', lc.id,
    'title', lc.title,
    'startsAt', lc.starts_at,
    'endsAt', lc.ends_at,
    'timeZone', lc.time_zone,
    'roleIds', coalesce(
      (select jsonb_agg(lcr.role_id order by lcr.role_id::text) from public.live_class_roles lcr where lcr.live_class_id = lc.id),
      '[]'::jsonb
    )
  )
  from public.live_classes lc
  where lc.id = p_class;
$$;

-- Ends the account's open registry rows with p_reason and deletes its GoTrue
-- sessions, whose refresh tokens cascade (P8). A ban ends no session (P2),
-- so deactivation and a reset rely on this, never on the ban. p_keep spares
-- the session that made a password change.
create function public.access_end_account_sessions(p_user uuid, p_reason text, p_keep uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.app_sessions
  set ended_at = now(), end_reason = p_reason
  where user_id = p_user
    and ended_at is null
    and session_id is distinct from p_keep;

  delete from auth.sessions
  where user_id = p_user
    and id is distinct from p_keep;
end;
$$;

-- Access context, read on every authenticated request (auth layer spec,
-- «Single auth point»). Open only when the account_status row exists and is
-- active, the registry row is open and before its ends_at, and any pending
-- change has not expired. A refusal names the end reason the refresh uses.
create function public.access_context(p_user uuid, p_session uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status public.account_status;
  v_session public.app_sessions;
begin
  select * into v_status from public.account_status where user_id = p_user;

  if not found or not v_status.is_active then
    return jsonb_build_object('open', false, 'reason', 'deactivated');
  end if;

  select * into v_session
  from public.app_sessions
  where session_id = p_session
    and user_id = p_user;

  if not found
    or v_session.ended_at is not null
    or v_session.ends_at <= now()
    or (v_status.must_change_password and v_status.temporary_password_expires_at <= now()) then
    return jsonb_build_object('open', false, 'reason', 'expired');
  end if;

  return (
    select jsonb_build_object(
      'open', true,
      'email', u.email,
      'displayName', nullif(u.raw_app_meta_data ->> 'display_name', ''),
      'roleIds', coalesce(
        (select jsonb_agg(r.role_id order by r.role_id::text) from public.user_roles r where r.user_id = u.id),
        '[]'::jsonb
      ),
      'mustChangePassword', v_status.must_change_password,
      'remember', v_session.remember,
      'startedAt', v_session.started_at,
      'endsAt', v_session.ends_at
    )
    from auth.users u
    where u.id = p_user
  );
end;
$$;

-- Sign-in (auth layer spec, «Session», Create). Reads the status for share,
-- so deactivation, a reset or a password change, which take it for update,
-- either end this row after it or are seen by it (M4). Refuses unless the
-- account is registered and active, its temporary password (if any) has not
-- expired and the GoTrue session still exists (N7); a refusal deletes that
-- GoTrue session (P8) and writes no row.
create function public.session_open(p_user uuid, p_session uuid, p_remember boolean)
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
  for share;

  if not found
    or not v_status.is_active
    or (v_status.must_change_password and v_status.temporary_password_expires_at <= now())
    or p_remember is null
    or not exists (select 1 from auth.sessions where id = p_session and user_id = p_user) then
    delete from auth.sessions where id = p_session and user_id = p_user;

    return jsonb_build_object('open', false, 'reason', 'deactivated');
  end if;

  insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
  values (p_session, p_user, p_remember, now(), now() + interval '7 days');

  return public.access_context(p_user, p_session);
end;
$$;

-- Ends one session: its registry row, if open, and its GoTrue session (H3).
-- Returns 1 when either existed. Used by «Sair» with a valid Bearer and by a
-- refresh the access context refuses.
create function public.session_end(p_user uuid, p_session uuid, p_reason text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_rows integer;
  v_sessions integer;
begin
  if p_reason is null or p_reason not in ('logout', 'expired', 'deactivated') then
    raise exception 'session_end does not accept this reason'
      using errcode = '22023';
  end if;

  update public.app_sessions
  set ended_at = now(), end_reason = p_reason
  where session_id = p_session
    and user_id = p_user
    and ended_at is null;
  get diagnostics v_rows = row_count;

  delete from auth.sessions where id = p_session and user_id = p_user;
  get diagnostics v_sessions = row_count;

  return case when v_rows + v_sessions > 0 then 1 else 0 end;
end;
$$;

-- Ends the session a refresh token names (N1, P10), with no GoTrue call:
-- «Sair» without a valid Bearer, a sign-in that replaces a cookie, and a
-- refresh GoTrue reports as reused. A revoked token still names its session.
-- Deletes the auth.sessions row (its refresh tokens cascade) and ends the
-- registry row if open, in one transaction. Returns 1, or 0 when no token
-- matches or the token names no session. Never stores, returns or raises
-- with the token.
create function public.session_end_by_refresh_token(p_token text, p_reason text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_session uuid;
begin
  if p_reason is null or p_reason not in ('logout', 'replaced', 'reuse_detected') then
    raise exception 'session_end_by_refresh_token does not accept this reason'
      using errcode = '22023';
  end if;

  select t.session_id into v_session
  from auth.refresh_tokens t
  where t.token = p_token;

  if v_session is null then
    return 0;
  end if;

  update public.app_sessions
  set ended_at = now(), end_reason = p_reason
  where session_id = v_session
    and ended_at is null;

  delete from auth.sessions where id = v_session;

  return 1;
end;
$$;

-- The forced change succeeded at GoTrue (H2): clears the pending change and
-- ends the account's other open rows. GoTrue already ended their sessions
-- (P7), but their access tokens verify until exp, so the rows end too, and
-- any GoTrue session left is deleted.
create function public.account_password_changed(p_user uuid, p_session uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform 1 from public.account_status where user_id = p_user for update;

  if not found then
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

-- Reads for the staff panel.

-- Accounts, 25 per page: by lower-cased display name, accounts without one
-- last, then e-mail. The search matches with strpos on the lower-cased
-- e-mail and name, so no character of the term is special (N10).
create function public.admin_list_accounts(p_actor uuid, p_search text, p_page integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  if p_page is null
    or p_page < 1
    or p_page > 1000
    or (p_search is not null and char_length(p_search) not between 2 and 100) then
    raise exception 'invalid search or page'
      using errcode = 'OGA06';
  end if;

  return (
    with matches as (
      select
        u.id,
        lower(nullif(u.raw_app_meta_data ->> 'display_name', '')) as sort_name,
        lower(u.email) as sort_email
      from auth.users u
      where p_search is null
        or strpos(lower(coalesce(u.email, '')), lower(p_search)) > 0
        or strpos(lower(coalesce(u.raw_app_meta_data ->> 'display_name', '')), lower(p_search)) > 0
    ),
    page as (
      select m.id, m.sort_name, m.sort_email
      from matches m
      order by m.sort_name nulls last, m.sort_email, m.id
      limit 25
      offset (p_page - 1) * 25
    )
    select jsonb_build_object(
      'total', (select count(*) from matches),
      'accounts', coalesce(
        (select jsonb_agg(public.access_account_json(p.id) order by p.sort_name nulls last, p.sort_email, p.id) from page p),
        '[]'::jsonb
      )
    )
  );
end;
$$;

create function public.admin_get_account(p_actor uuid, p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_account jsonb;
begin
  perform public.access_require_admin(p_actor);

  v_account := public.access_account_json(p_user);

  if v_account is null then
    raise exception 'no such account'
      using errcode = 'OGA02';
  end if;

  return v_account;
end;
$$;

-- Roles: admin first, then by lower-cased name.
create function public.admin_list_roles(p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  return (
    select jsonb_build_object(
      'roles', coalesce(
        jsonb_agg(
          public.access_role_json(r.id)
          order by (r.id = '00000000-0000-4000-8000-000000000001') desc, lower(r.name), r.id
        ),
        '[]'::jsonb
      )
    )
    from public.roles r
  );
end;
$$;

-- Every class that has not ended, restricted ones included (Q3 (b)), by start.
create function public.admin_list_live_classes(p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  return (
    select jsonb_build_object(
      'liveClasses', coalesce(
        jsonb_agg(public.access_live_class_json(lc.id) order by lc.starts_at, lc.id),
        '[]'::jsonb
      )
    )
    from public.live_classes lc
    where lc.ends_at > now()
  );
end;
$$;

-- Writes for the staff panel.

-- Registers an account GoTrue has just created with a temporary password:
-- active, the forced change armed for 7 days, and its roles. A repeat after
-- a lost answer finds the row and changes nothing.
create function public.admin_register_account(p_actor uuid, p_user uuid, p_role_ids uuid[])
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

-- Records a rename GoTrue has already applied to app_metadata. The backend
-- read the previous name first, so a repeat that changes nothing writes no
-- row.
create function public.admin_record_rename(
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

-- «Desativar» and «Reativar». Deactivation refuses self and the last active
-- admin, then ends every open row with 'deactivated' and deletes every
-- GoTrue session of the account, also when it is already inactive (H3): the
-- backend calls it again after the ban, which deletes any session opened in
-- between and writes no row. Activating an account with no row registers it
-- with the forced change pending and already expired (N8).
create function public.admin_set_active(p_actor uuid, p_user uuid, p_active boolean)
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

-- «Redefinir senha», first step (M5): arms the forced change with an expiry
-- of '-infinity', so neither the old nor the new password signs in until
-- admin_confirm_password_reset, ends every open row with 'password_reset'
-- and deletes every GoTrue session (H3). A repeat of a prepare that already
-- ran changes nothing and writes no second row. An inactive account stays
-- inactive; an unregistered one gets an inactive row, so it still needs
-- «Reativar» (Q5).
create function public.admin_prepare_password_reset(p_actor uuid, p_user uuid)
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

-- «Redefinir senha», last step, after GoTrue set the temporary password: it
-- works for 7 days from now. Writes no audit row (the prepare step did).
create function public.admin_confirm_password_reset(p_actor uuid, p_user uuid)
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

-- An account's roles (M3, N11). p_expected is the set the screen showed;
-- a mismatch, a deleted role in it included, is stale and changes nothing.
create function public.admin_set_account_roles(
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

-- A class's roles (M3, N11), for a class that has not ended.
create function public.admin_set_live_class_roles(
  p_actor uuid,
  p_class text,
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

  perform 1 from public.live_classes where id = p_class and ends_at > now() for update;

  if not found then
    raise exception 'no such class'
      using errcode = 'OGA02';
  end if;

  perform public.access_check_role_ids(p_role_ids);

  if p_expected_role_ids is null then
    raise exception 'the expected role ids are required'
      using errcode = 'OGA06';
  end if;

  select coalesce(array_agg(role_id), '{}') into v_current
  from public.live_class_roles
  where live_class_id = p_class;

  if not public.access_same_role_set(v_current, p_expected_role_ids) then
    raise exception 'the role set changed since it was read'
      using errcode = 'OGA05';
  end if;

  if public.access_same_role_set(v_current, p_role_ids) then
    return public.access_live_class_json(p_class);
  end if;

  insert into public.access_audit_log (actor_id, action, live_class_id, details)
  values (
    p_actor,
    'live_class_roles_changed',
    p_class,
    jsonb_build_object(
      'added', public.access_role_list(array(select x from unnest(p_role_ids) as x where x <> all (v_current))),
      'removed', public.access_role_list(array(select x from unnest(v_current) as x where x <> all (p_role_ids)))
    )
  );

  delete from public.live_class_roles
  where live_class_id = p_class
    and role_id <> all (p_role_ids);

  insert into public.live_class_roles (live_class_id, role_id)
  select p_class, x
  from unnest(p_role_ids) as x
  on conflict (live_class_id, role_id) do nothing;

  return public.access_live_class_json(p_class);
end;
$$;

create function public.admin_create_role(p_actor uuid, p_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_role uuid;
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);

  if exists (select 1 from public.roles where lower(name) = lower(p_name)) then
    raise exception 'a role with this name exists'
      using errcode = 'OGA07';
  end if;

  begin
    insert into public.roles (name) values (p_name) returning id into v_role;
  exception
    when check_violation or not_null_violation then
      raise exception 'the role name is invalid'
        using errcode = 'OGA06';
  end;

  insert into public.access_audit_log (actor_id, action, role_id, details)
  values (p_actor, 'role_created', v_role, jsonb_build_object('name', p_name));

  return public.access_role_json(v_role);
end;
$$;

create function public.admin_rename_role(p_actor uuid, p_role uuid, p_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_role public.roles;
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);

  select * into v_role from public.roles where id = p_role for update;

  if not found then
    raise exception 'no such role'
      using errcode = 'OGA02';
  end if;

  if v_role.is_system then
    raise exception 'the system role cannot be renamed'
      using errcode = 'OGA08';
  end if;

  if v_role.name = p_name then
    return public.access_role_json(p_role);
  end if;

  if exists (select 1 from public.roles where lower(name) = lower(p_name) and id <> p_role) then
    raise exception 'a role with this name exists'
      using errcode = 'OGA07';
  end if;

  begin
    update public.roles set name = p_name, updated_at = now() where id = p_role;
  exception
    when check_violation or not_null_violation then
      raise exception 'the role name is invalid'
        using errcode = 'OGA06';
  end;

  insert into public.access_audit_log (actor_id, action, role_id, details)
  values (p_actor, 'role_renamed', p_role, jsonb_build_object('from', v_role.name, 'to', p_name));

  return public.access_role_json(p_role);
end;
$$;

-- Refuses while the role is the only role of a class that has not ended
-- (role-guards-live); otherwise removes it from every class, ended ones
-- included, and deletes it with its account grants.
create function public.admin_delete_role(p_actor uuid, p_role uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_role public.roles;
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);

  select * into v_role from public.roles where id = p_role for update;

  if not found then
    raise exception 'no such role'
      using errcode = 'OGA02';
  end if;

  if v_role.is_system then
    raise exception 'the system role cannot be deleted'
      using errcode = 'OGA08';
  end if;

  if exists (
    select 1
    from public.live_class_roles lcr
    join public.live_classes lc on lc.id = lcr.live_class_id
    where lcr.role_id = p_role
      and lc.ends_at > now()
      and not exists (
        select 1
        from public.live_class_roles other
        where other.live_class_id = lcr.live_class_id
          and other.role_id <> p_role
      )
  ) then
    raise exception 'the role is the only role of a class that has not ended'
      using errcode = 'OGA09';
  end if;

  insert into public.access_audit_log (actor_id, action, role_id, details)
  values (
    p_actor,
    'role_deleted',
    p_role,
    jsonb_build_object(
      'name', v_role.name,
      'accountCount', (select count(*) from public.user_roles where role_id = p_role),
      'liveClassIds', coalesce(
        (select jsonb_agg(live_class_id order by live_class_id) from public.live_class_roles where role_id = p_role),
        '[]'::jsonb
      )
    )
  );

  delete from public.live_class_roles where role_id = p_role;
  delete from public.roles where id = p_role;

  return 1;
end;
$$;

-- The operator's first-admin grant (supabase/scripts/grant-first-admin.sql),
-- executable by postgres alone. Registers or activates the account; when it
-- does not hold admin, grants it and arms the forced change for 7 days; when
-- it holds admin and its pending change has expired, re-arms it for 7 days
-- (N6), and never arms a change on an admin with none pending. A run that
-- changes something writes one audit row with a null actor; a run that
-- changes nothing writes none. An unknown e-mail raises.
create function public.operator_grant_admin(p_email text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_status public.account_status;
  v_registered boolean;
  v_changes text[] := '{}';
begin
  perform pg_advisory_xact_lock(1869048930, 1);

  select id into v_user from auth.users where lower(email) = lower(btrim(p_email));

  if v_user is null then
    raise exception 'no account has this e-mail'
      using errcode = 'OGA02';
  end if;

  select * into v_status from public.account_status where user_id = v_user for update;
  v_registered := found;

  if not v_registered then
    insert into public.account_status (user_id, is_active) values (v_user, true);
    v_changes := v_changes || 'registered'::text;
  elsif not v_status.is_active then
    update public.account_status set is_active = true, updated_at = now() where user_id = v_user;
    v_changes := v_changes || 'activated'::text;
  end if;

  if not exists (
    select 1 from public.user_roles
    where user_id = v_user and role_id = '00000000-0000-4000-8000-000000000001'
  ) then
    insert into public.user_roles (user_id, role_id, granted_by)
    values (v_user, '00000000-0000-4000-8000-000000000001', null);

    update public.account_status
    set must_change_password = true,
        temporary_password_expires_at = now() + interval '7 days',
        updated_at = now()
    where user_id = v_user;

    v_changes := v_changes || 'admin_granted'::text || 'password_change_armed'::text;
  elsif v_registered
    and v_status.must_change_password
    and v_status.temporary_password_expires_at <= now() then
    update public.account_status
    set temporary_password_expires_at = now() + interval '7 days',
        updated_at = now()
    where user_id = v_user;

    v_changes := v_changes || 'password_change_rearmed'::text;
  end if;

  if cardinality(v_changes) = 0 then
    return 'no change';
  end if;

  insert into public.access_audit_log (actor_id, action, target_user_id, role_id, details)
  values (
    null,
    'operator_grant_admin',
    v_user,
    '00000000-0000-4000-8000-000000000001',
    jsonb_build_object('changes', to_jsonb(v_changes))
  );

  return array_to_string(v_changes, ', ');
end;
$$;

-- Privileges (H4, M11): Supabase's default privileges grant every new
-- function to anon, authenticated and service_role, and functions are
-- executable by public, so every one is revoked first. The service role then
-- gets exactly the functions the backend calls.

revoke all on function public.access_require_admin(uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_is_last_active_admin(uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_check_role_ids(uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.access_same_role_set(uuid[], uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.access_role_list(uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.access_account_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_role_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_live_class_json(text) from public, anon, authenticated, service_role;
revoke all on function public.access_end_account_sessions(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_context(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.session_open(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.session_end(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.session_end_by_refresh_token(text, text) from public, anon, authenticated, service_role;
revoke all on function public.account_password_changed(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_list_accounts(uuid, text, integer) from public, anon, authenticated, service_role;
revoke all on function public.admin_get_account(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_list_roles(uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_list_live_classes(uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_register_account(uuid, uuid, uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.admin_record_rename(uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_active(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.admin_prepare_password_reset(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_confirm_password_reset(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_account_roles(uuid, uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_live_class_roles(uuid, text, uuid[], uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.admin_create_role(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_rename_role(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_delete_role(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.operator_grant_admin(text) from public, anon, authenticated, service_role;

grant execute on function public.access_context(uuid, uuid) to service_role;
grant execute on function public.session_open(uuid, uuid, boolean) to service_role;
grant execute on function public.session_end(uuid, uuid, text) to service_role;
grant execute on function public.session_end_by_refresh_token(text, text) to service_role;
grant execute on function public.account_password_changed(uuid, uuid) to service_role;
grant execute on function public.admin_list_accounts(uuid, text, integer) to service_role;
grant execute on function public.admin_get_account(uuid, uuid) to service_role;
grant execute on function public.admin_list_roles(uuid) to service_role;
grant execute on function public.admin_list_live_classes(uuid) to service_role;
grant execute on function public.admin_register_account(uuid, uuid, uuid[]) to service_role;
grant execute on function public.admin_record_rename(uuid, uuid, text, text) to service_role;
grant execute on function public.admin_set_active(uuid, uuid, boolean) to service_role;
grant execute on function public.admin_prepare_password_reset(uuid, uuid) to service_role;
grant execute on function public.admin_confirm_password_reset(uuid, uuid) to service_role;
grant execute on function public.admin_set_account_roles(uuid, uuid, uuid[], uuid[]) to service_role;
grant execute on function public.admin_set_live_class_roles(uuid, text, uuid[], uuid[]) to service_role;
grant execute on function public.admin_create_role(uuid, text) to service_role;
grant execute on function public.admin_rename_role(uuid, uuid, text) to service_role;
grant execute on function public.admin_delete_role(uuid, uuid) to service_role;

-- PostgREST sees a new rpc function only after it reloads its schema (P10).
notify pgrst, 'reload schema';
