-- The operator's first-admin grant refuses an inactive account (auth layer
-- review, L7). Deactivation bans the account at GoTrue, and only the staff
-- panel's «Reativar» lifts that ban, so activating the row here would leave
-- an admin who still cannot sign in. The function now raises 55000 with a
-- hint and changes nothing; everything else is as 20261130120500 wrote it:
-- it registers an account with no row, grants admin with the forced change
-- armed for 7 days, re-arms an expired pending change (N6), writes one audit
-- row per run that changes something, and raises on an unknown e-mail.
-- Same signature, so it stays executable by postgres alone; the revoke is
-- restated here.

create or replace function public.operator_grant_admin(p_email text)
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

  if v_registered and not v_status.is_active then
    raise exception 'the account is inactive, and its GoTrue ban would remain'
      using errcode = '55000',
            hint = 'Reactivate it in the staff panel (Reativar), which lifts the ban, or choose an active account.';
  end if;

  if not v_registered then
    insert into public.account_status (user_id, is_active) values (v_user, true);
    v_changes := v_changes || 'registered'::text;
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

revoke all on function public.operator_grant_admin(text) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
