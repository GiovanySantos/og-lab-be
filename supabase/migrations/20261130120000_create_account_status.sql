-- Account status (auth layer spec, «Data model»): one row per account the
-- staff panel manages. An account without a row has no access until the
-- panel activates it (Q5, fail closed). The backend reads the row on every
-- authenticated request through access_context and writes it only through
-- the SECURITY DEFINER functions of 20261130120500.

create table public.account_status (
  user_id uuid primary key
    references auth.users (id) on delete cascade,
  is_active boolean not null,
  -- The account signs in with a temporary password and must choose its own.
  must_change_password boolean not null default false,
  -- When the temporary password stops working. A pending change always has
  -- one: '-infinity' while a reset is prepared and not yet confirmed (M5),
  -- a past instant for an account «Reativar» registered (N8).
  temporary_password_expires_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint account_status_pending_change_has_expiry check (
    must_change_password = (temporary_password_expires_at is not null)
  )
);

comment on table public.account_status is
  'Whether each account may sign in and whether it must change its password. Read by the backend under the service role; written only by the access functions.';

-- Row level security with no policy, and every default privilege revoked:
-- the service role only reads it.
alter table public.account_status enable row level security;
revoke all on table public.account_status from public, anon, authenticated, service_role;
grant select on table public.account_status to service_role;

-- Every account that already exists keeps its access (Q5): one active row
-- each, with no pending change.
insert into public.account_status (user_id, is_active)
select id, true
from auth.users
on conflict (user_id) do nothing;
