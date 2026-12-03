-- The session registry (auth layer spec, «Session»): one row per GoTrue
-- session the backend opened at sign-in. A session is open while its row has
-- no ended_at and ends_at is still ahead; access_context checks both on every
-- request. The row outlives the GoTrue session, so it has no foreign key to
-- auth.sessions.

create table public.app_sessions (
  -- GoTrue's session id, the access token's session_id claim.
  session_id uuid primary key,
  user_id uuid not null
    references auth.users (id) on delete cascade,
  -- «Manter conectado»: the cookie keeps a Max-Age. Both kinds end 7 days
  -- after the sign-in.
  remember boolean not null,
  started_at timestamptz not null default now(),
  ends_at timestamptz not null,
  ended_at timestamptz,
  end_reason text
    constraint app_sessions_end_reason_known check (
      end_reason in (
        'logout',
        'expired',
        'deactivated',
        'password_reset',
        'password_changed',
        'replaced',
        'reuse_detected'
      )
    ),
  constraint app_sessions_seven_days check (ends_at = started_at + interval '7 days'),
  constraint app_sessions_ended_with_reason check ((ended_at is null) = (end_reason is null))
);

comment on table public.app_sessions is
  'Sessions the backend opened, with their 7-day limit and how they ended. Read by the backend under the service role; written only by the access functions.';

-- Deactivation, a reset and a password change end every open row of an account.
create index app_sessions_open_by_user_idx
  on public.app_sessions (user_id)
  where ended_at is null;

alter table public.app_sessions enable row level security;
revoke all on table public.app_sessions from public, anon, authenticated, service_role;
grant select on table public.app_sessions to service_role;
