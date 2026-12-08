-- Each account's access (contracts/access/v1): its level, plan, standing,
-- progression and XP, its exceptions, and the XP events. An account with no
-- account_access row is at novato, on basic, in standing ok, with 0 XP: the
-- access functions read those defaults and write the row on the first change.
-- Only the access functions write these tables.

create table public.account_access (
  user_id uuid primary key
    references auth.users (id) on delete cascade,
  level_id text not null default 'novato'
    references public.access_levels (id),
  level_source text not null default 'progression'
    constraint account_access_level_source_known check (level_source in ('progression', 'admin')),
  progression_frozen boolean not null default false,
  xp integer not null default 0
    constraint account_access_xp_range check (xp between 0 and 2000000000),
  plan_id text not null default 'basic'
    references public.access_plans (id),
  standing text not null default 'ok'
    constraint account_access_standing_known check (standing in ('ok', 'suspended', 'banned')),
  standing_until timestamptz,
  standing_reason text
    constraint account_access_standing_reason_text check (
      standing_reason is nfc normalized
      and char_length(standing_reason) between 1 and 500
      and standing_reason = btrim(standing_reason)
      and standing_reason !~ '[\x1-\x1f\x7f-\x9f]'
    ),
  updated_at timestamptz not null default now(),
  -- A suspension has an end and a reason, a ban a reason and no end, ok neither.
  constraint account_access_standing_fits check (
    (standing = 'ok' and standing_until is null and standing_reason is null)
    or (standing = 'suspended' and standing_until is not null and standing_reason is not null)
    or (standing = 'banned' and standing_until is null and standing_reason is not null)
  )
);

comment on table public.account_access is
  'Each account''s level, plan, standing and progression; no row means the defaults. Written only by the access functions.';

-- Exceptions for one account, one target and one action. created_by has no
-- foreign key, so the row outlives the admin who added it.
create table public.account_overrides (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null
    references auth.users (id) on delete cascade,
  target_id text not null,
  action text not null
    constraint account_overrides_action_known check (
      action in ('view', 'participate', 'create-content', 'create-space', 'moderate')
    ),
  effect text not null
    constraint account_overrides_effect_known check (effect in ('allow', 'deny')),
  reason text not null
    constraint account_overrides_reason_text check (
      reason is nfc normalized
      and char_length(reason) between 1 and 500
      and reason = btrim(reason)
      and reason !~ '[\x1-\x1f\x7f-\x9f]'
    ),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid
);

comment on table public.account_overrides is
  'Per-account exceptions that allow or deny one action on one area or page. Written only by the access functions.';

create index account_overrides_user_id_idx on public.account_overrides (user_id);

-- XP events: append-only, one row per change of an account's XP. Ids, the
-- source, the delta and the time only, never content, an e-mail or an IP; an
-- admin adjustment keeps the admin's reason. No foreign keys, like the audit
-- log: a row outlives the account.
create table public.xp_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  user_id uuid not null,
  source text not null
    constraint xp_events_source_known check (source in ('admin_adjustment')),
  delta integer not null
    constraint xp_events_delta_range check (delta <> 0 and delta between -1000000 and 1000000),
  actor_id uuid,
  reason text
    constraint xp_events_reason_text check (
      reason is nfc normalized
      and char_length(reason) between 1 and 500
      and reason = btrim(reason)
      and reason !~ '[\x1-\x1f\x7f-\x9f]'
    ),
  constraint xp_events_admin_has_actor_and_reason check (
    source <> 'admin_adjustment' or (actor_id is not null and reason is not null)
  )
);

comment on table public.xp_events is
  'Every change of an account''s XP. Written only by the access functions; never updated or deleted.';

create index xp_events_user_id_idx on public.xp_events (user_id);

create function public.xp_events_refuse_change()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  raise exception 'xp_events rows are never changed or removed'
    using errcode = 'OGA11';
end;
$$;

revoke all on function public.xp_events_refuse_change() from public, anon, authenticated, service_role;

create trigger xp_events_no_update_or_delete
  before update or delete on public.xp_events
  for each row execute function public.xp_events_refuse_change();

create trigger xp_events_no_truncate
  before truncate on public.xp_events
  for each statement execute function public.xp_events_refuse_change();

alter table public.account_access enable row level security;
alter table public.account_overrides enable row level security;
alter table public.xp_events enable row level security;
revoke all on table public.account_access from public, anon, authenticated, service_role;
revoke all on table public.account_overrides from public, anon, authenticated, service_role;
revoke all on table public.xp_events from public, anon, authenticated, service_role;
revoke all on sequence public.xp_events_id_seq from public, anon, authenticated, service_role;
grant select on table public.account_access to service_role;
grant select on table public.account_overrides to service_role;
grant select on table public.xp_events to service_role;
