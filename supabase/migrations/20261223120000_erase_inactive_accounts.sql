-- LGPD plan, retention (owner, 2026-12-21: «Excluir as contas desativadas
-- há 24 meses, depois de avisar por e-mail e esperar 30 dias» → «ok»).
--
-- account_deactivations holds, for every deactivated account, since when it
-- is deactivated and when it was warned. A trigger on account_status keeps
-- it: a row appears when is_active becomes false and goes away when it
-- becomes true again, which also cancels an erasure scheduled for being
-- inactive. Accounts already deactivated count from their status's
-- updated_at, the last time the row changed.
--
-- The Worker's hourly Cron Trigger asks account_inactivity_due for the
-- accounts deactivated for 24 months and not yet warned, sends each the
-- warning e-mail, and only then calls account_inactivity_warned, which
-- records the warning and schedules the erasure 30 days later in
-- account_erasures with the new reason 'inactive'. Nothing schedules an
-- erasure for inactivity without a recorded warning, so with no e-mail
-- settings nothing is ever erased for this reason.
--
-- account_erasures_run, which privacy_purge calls every day, erases an
-- 'inactive' account only while it is still deactivated, not an admin, and
-- warned at least 30 days before. Admin accounts are never warned: the
-- community must not lose its last admin this way.
-- Additive: no table or function the Worker reads changes shape.

create table public.account_deactivations (
  user_id uuid primary key references auth.users (id) on delete cascade,
  deactivated_at timestamptz not null default now(),
  warned_at timestamptz,
  constraint account_deactivations_warned_after check (warned_at is null or warned_at >= deactivated_at)
);

comment on table public.account_deactivations is
  'Since when each deactivated account is deactivated, and when it was warned that it will be erased (LGPD retention: 24 months, then 30 days after the warning).';

create index account_deactivations_due_idx on public.account_deactivations (deactivated_at) where warned_at is null;

alter table public.account_deactivations enable row level security;
revoke all on table public.account_deactivations from public, anon, authenticated, service_role;
grant select on table public.account_deactivations to service_role;

insert into public.account_deactivations (user_id, deactivated_at)
select s.user_id, s.updated_at
from public.account_status s
where not s.is_active;

create function public.account_deactivations_follow_status()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not new.is_active and (tg_op = 'INSERT' or old.is_active) then
    insert into public.account_deactivations (user_id, deactivated_at)
    values (new.user_id, now())
    on conflict (user_id) do update
    set deactivated_at = excluded.deactivated_at, warned_at = null;
  elsif new.is_active and tg_op = 'UPDATE' and not old.is_active then
    delete from public.account_deactivations where user_id = new.user_id;
    delete from public.account_erasures where user_id = new.user_id and reason = 'inactive';
  end if;

  return null;
end;
$$;

revoke all on function public.account_deactivations_follow_status() from public, anon, authenticated, service_role;

create trigger account_status_follow_deactivation
  after insert or update of is_active on public.account_status
  for each row execute function public.account_deactivations_follow_status();

alter table public.account_erasures drop constraint account_erasures_reason_known;
alter table public.account_erasures
  add constraint account_erasures_reason_known check (reason in ('self', 'banned', 'inactive'));

comment on table public.account_erasures is
  'Accounts waiting to be erased by privacy_purge, and why: self (asked, cancelled by a new session), banned (cancelled when the ban is revisited) or inactive (deactivated for 24 months and warned; cancelled by reactivation).';

-- The accounts to warn now, oldest deactivation first: deactivated for 24
-- months, still deactivated, never warned, not an admin, with an e-mail.
create function public.account_inactivity_due(p_limit integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('userId', d.user_id, 'email', u.email) order by d.deactivated_at, d.user_id), '[]'::jsonb)
  from (
    select d.user_id, d.deactivated_at
    from public.account_deactivations d
    where d.warned_at is null
      and d.deactivated_at <= now() - interval '24 months'
      and not exists (select 1 from public.account_status s where s.user_id = d.user_id and s.is_active)
      and not public.access_holds_admin(d.user_id)
    order by d.deactivated_at, d.user_id
    limit greatest(least(p_limit, 100), 0)
  ) d
  join auth.users u on u.id = d.user_id
  where coalesce(u.email, '') <> '';
$$;

revoke all on function public.account_inactivity_due(integer) from public, anon, authenticated, service_role;
grant execute on function public.account_inactivity_due(integer) to service_role;

-- The warning was sent: records it and schedules the erasure 30 days from
-- now. Answers warned: false, changing nothing, for an account that is no
-- longer due (reactivated, already warned, an admin, or erased meanwhile).
create function public.account_inactivity_warned(p_user uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_warned_at timestamptz;
begin
  update public.account_deactivations d
  set warned_at = now()
  where d.user_id = p_user
    and d.warned_at is null
    and d.deactivated_at <= now() - interval '24 months'
    and not exists (select 1 from public.account_status s where s.user_id = d.user_id and s.is_active)
    and not public.access_holds_admin(d.user_id)
  returning d.warned_at into v_warned_at;

  if v_warned_at is null then
    return jsonb_build_object('warned', false);
  end if;

  insert into public.account_erasures (user_id, reason, requested_at, erase_after)
  values (p_user, 'inactive', v_warned_at, v_warned_at + interval '30 days')
  on conflict (user_id) do nothing;

  return jsonb_build_object('warned', true);
end;
$$;

revoke all on function public.account_inactivity_warned(uuid) from public, anon, authenticated, service_role;
grant execute on function public.account_inactivity_warned(uuid) to service_role;

-- Erases every account whose time has come and whose reason still holds;
-- now also 'inactive', checked again against the recorded warning.
create or replace function public.account_erasures_run()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_count integer := 0;
begin
  for v_user in
    select e.user_id
    from public.account_erasures e
    where e.erase_after <= now()
      and (
        (e.reason = 'self' and not public.access_holds_admin(e.user_id))
        or (e.reason = 'banned' and (public.access_account_row(e.user_id)).standing = 'banned')
        or (
          e.reason = 'inactive'
          and not public.access_holds_admin(e.user_id)
          and not exists (select 1 from public.account_status s where s.user_id = e.user_id and s.is_active)
          and exists (
            select 1 from public.account_deactivations d
            where d.user_id = e.user_id and d.warned_at is not null and d.warned_at <= now() - interval '30 days'
          )
        )
      )
    order by e.erase_after
    for update of e skip locked
  loop
    perform public.account_erase(v_user);
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function public.account_erasures_run() from public, anon, authenticated, service_role;
