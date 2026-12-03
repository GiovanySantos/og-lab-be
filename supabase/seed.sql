-- Local development only: never run against a hosted project.
--
-- Seeds the sign-in account default@example.com for the local Supabase stack.
-- Its password is public, so the guard below refuses to run unless the
-- database carries the default local JWT secret of the pinned Supabase CLI
-- (2.122.1, see DD-002). The CLI's bootstrap sets that secret with
-- ALTER DATABASE postgres SET "app.settings.jwt_secret". This file holds only
-- its sha256, never the secret. Recheck the hash on every CLI upgrade.
--
-- The guard and the inserts share one block, so a runner that continues after
-- an error still cannot insert without passing the guard.

do $$
declare
  seed_user_id constant uuid := '00000000-0000-4000-8000-000000000001';
  seed_email constant text := 'default@example.com';
begin
  if encode(
    extensions.digest(
      coalesce(current_setting('app.settings.jwt_secret', true), ''),
      'sha256'
    ),
    'hex'
  ) is distinct from 'a064b502e61d27e94b8717290e5e1b32e36720e9fbdf952ec81a84c07128cb37' then
    raise exception 'seed.sql runs only on a local Supabase CLI stack that uses the default JWT secret';
  end if;

  -- GoTrue cannot scan NULL token columns, so every one of them is ''.
  insert into auth.users (
    instance_id,
    id,
    aud,
    role,
    email,
    encrypted_password,
    email_confirmed_at,
    raw_app_meta_data,
    raw_user_meta_data,
    created_at,
    updated_at,
    confirmation_token,
    recovery_token,
    email_change_token_new,
    email_change_token_current,
    email_change,
    phone_change,
    phone_change_token,
    reauthentication_token
  )
  values (
    '00000000-0000-0000-0000-000000000000',
    seed_user_id,
    'authenticated',
    'authenticated',
    seed_email,
    extensions.crypt('123@Mudar', extensions.gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb,
    now(),
    now(),
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    ''
  )
  on conflict do nothing;

  insert into auth.identities (
    provider_id,
    user_id,
    identity_data,
    provider,
    created_at,
    updated_at
  )
  values (
    seed_user_id::text,
    seed_user_id,
    jsonb_build_object(
      'sub', seed_user_id::text,
      'email', seed_email,
      'email_verified', true
    ),
    'email',
    now(),
    now()
  )
  on conflict do nothing;

  -- A fresh volume runs this seed after the migrations, whose backfill found
  -- no account yet, so the seeded account gets its active row here (Q5).
  insert into public.account_status (user_id, is_active)
  values (seed_user_id, true)
  on conflict do nothing;
end
$$;
