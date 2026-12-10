-- The profile (og-lab-fe docs/specs/profile.md, contracts/profile/v1): one
-- row per account that set a nickname or a pronoun. The display name stays in
-- GoTrue's app_metadata, as the staff panel keeps it, and the e-mail in
-- auth.users. An account with no row reads a null nickname and pronoun, so
-- every account created before this migration keeps working (expand only).
--
-- The backend reads and writes the table only through the SECURITY DEFINER
-- functions below, under the service role; nobody else reaches it.

create table public.profiles (
  user_id uuid primary key
    references auth.users (id) on delete cascade,
  -- The public @apelido: 3 to 20 of a-z, 0-9, _ and ., starting with a letter
  -- or a digit, stored in lower case. Unique across accounts; the backend
  -- refuses the reserved ones, kept in one list in src/domain/nicknames.ts.
  nickname text
    constraint profiles_nickname_form check (nickname ~ '^[a-z0-9][a-z0-9_.]{2,19}$')
    constraint profiles_nickname_unique unique,
  pronoun text
    constraint profiles_pronoun_known check (pronoun in ('ela', 'ele', 'elu')),
  updated_at timestamptz not null default now()
);

comment on table public.profiles is
  'Each account''s public nickname and pronoun. Read by the backend under the service role; written only by the profile functions.';

alter table public.profiles enable row level security;
revoke all on table public.profiles from public, anon, authenticated, service_role;
grant select on table public.profiles to service_role;

-- An active account in standing ok, the people the profile serves; any other
-- account is refused (OGP02), which the backend answers with 503: its own
-- gate already refused such an account with 401.
create function public.profile_require_member(p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.account_status where user_id = p_user and is_active)
    or (public.access_account_row(p_user)).standing <> 'ok' then
    raise exception 'the account cannot use the profile'
      using errcode = 'OGP02';
  end if;
end;
$$;

create function public.profile_get(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.profile_require_member(p_user);

  return (
    select jsonb_build_object(
      'displayName', nullif(u.raw_app_meta_data ->> 'display_name', ''),
      'email', u.email,
      'nickname', p.nickname,
      'pronoun', p.pronoun
    )
    from auth.users u
    left join public.profiles p on p.user_id = u.id
    where u.id = p_user
  );
end;
$$;

-- Sets the nickname; another account holding it raises OGP01 (nickname-taken).
-- A change writes an audit row; the same nickname writes none.
create function public.profile_set_nickname(p_user uuid, p_nickname text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_previous text;
begin
  perform public.profile_require_member(p_user);

  select nickname into v_previous from public.profiles where user_id = p_user for update;

  if v_previous is not distinct from p_nickname then
    return 1;
  end if;

  begin
    insert into public.profiles (user_id, nickname)
    values (p_user, p_nickname)
    on conflict (user_id) do update
      set nickname = excluded.nickname, updated_at = now();
  exception
    when unique_violation then
      raise exception 'the nickname is taken'
        using errcode = 'OGP01';
  end;

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (p_user, 'profile_nickname_changed', p_user, jsonb_build_object('from', v_previous, 'to', p_nickname));

  return 1;
end;
$$;

-- The audit row of a name the backend already changed at GoTrue (as
-- admin_record_rename does for the staff panel); the same name writes none.
create function public.profile_record_rename(p_user uuid, p_previous_name text, p_display_name text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.profile_require_member(p_user);

  if p_previous_name is distinct from p_display_name then
    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (p_user, 'profile_renamed', p_user, jsonb_build_object('from', p_previous_name, 'to', p_display_name));
  end if;

  return 1;
end;
$$;

-- Sets the pronoun, or clears it with null; a change writes an audit row.
create function public.profile_set_pronoun(p_user uuid, p_pronoun text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_previous text;
begin
  perform public.profile_require_member(p_user);

  select pronoun into v_previous from public.profiles where user_id = p_user for update;

  if v_previous is not distinct from p_pronoun then
    return 1;
  end if;

  insert into public.profiles (user_id, pronoun)
  values (p_user, p_pronoun)
  on conflict (user_id) do update
    set pronoun = excluded.pronoun, updated_at = now();

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (p_user, 'profile_pronoun_changed', p_user, jsonb_build_object('from', v_previous, 'to', p_pronoun));

  return 1;
end;
$$;

-- After GoTrue changed the password as this session: ends the account's other
-- sessions, registry rows and GoTrue sessions, and writes the audit row. 0,
-- changing nothing, unless the account is active and this session is open.
-- Under the access functions' lock, so it never interleaves with a
-- deactivation or a reset.
create function public.profile_password_changed(p_user uuid, p_session uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(1869048930, 1);

  if not exists (select 1 from public.account_status where user_id = p_user and is_active)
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

  perform public.access_end_account_sessions(p_user, 'password_changed', p_session);

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (p_user, 'profile_password_changed', p_user, '{}'::jsonb);

  return 1;
end;
$$;

revoke all on function public.profile_require_member(uuid) from public, anon, authenticated, service_role;
revoke all on function public.profile_get(uuid) from public, anon, authenticated, service_role;
revoke all on function public.profile_set_nickname(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.profile_record_rename(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.profile_set_pronoun(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.profile_password_changed(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.profile_get(uuid) to service_role;
grant execute on function public.profile_set_nickname(uuid, text) to service_role;
grant execute on function public.profile_record_rename(uuid, text, text) to service_role;
grant execute on function public.profile_set_pronoun(uuid, text) to service_role;
grant execute on function public.profile_password_changed(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
