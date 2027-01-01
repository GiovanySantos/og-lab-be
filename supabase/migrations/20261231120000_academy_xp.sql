-- The Academia's XP (owner, 2026-12-31: «ok» to +2 XP per lesson, +15 per
-- course and +5 per live class presence; plan «Planejar a Academia do OG
-- Lab», section «Progressão»). See docs/decisions/2026-12-31-academy-xp.md.
--
-- The shared base the Academia's recorded courses and live classes both
-- call; neither writes xp_events itself:
--
-- - xp_events.source also accepts academy_lesson, academy_course and
--   academy_live_presence. This migration is the only one that replaces
--   that check for the Academia.
-- - xp_events.ref, nullable: the lesson, course or live class id an Academia
--   event is for, required for those sources and absent for an admin
--   adjustment. A partial unique index on (user_id, source, ref) lets each
--   award happen once.
-- - academy_award_xp(p_user, p_source, p_ref) adds the source's XP (+2, +15,
--   +5), writes the event, promotes the level as an admin adjustment does
--   (access_promote: never down, never while progression is frozen) and
--   returns the account's XP. A second call for the same account, source and
--   ref changes nothing and returns the XP as it is.
--
-- Not audited in access_audit_log: no staff member acts, and xp_events is
-- the ledger. The export of one's own data keeps listing the events with
-- their source (account_export, unchanged).
--
-- Additive: one nullable column and wider checks. A Worker before this change
-- never calls the new function and reads xp_events as before.

alter table public.xp_events
  drop constraint xp_events_source_known;

alter table public.xp_events
  add constraint xp_events_source_known check (
    source in ('admin_adjustment', 'academy_lesson', 'academy_course', 'academy_live_presence')
  );

alter table public.xp_events
  add column ref text
    constraint xp_events_ref_format check (ref ~ '^[A-Za-z0-9_-]{1,64}$');

alter table public.xp_events
  add constraint xp_events_academy_has_ref check (
    (source = 'admin_adjustment') = (ref is null)
  );

create unique index xp_events_academy_once_idx
  on public.xp_events (user_id, source, ref)
  where source in ('academy_lesson', 'academy_course', 'academy_live_presence');

comment on column public.xp_events.ref is
  'The lesson, course or live class an Academia event is for; null for an admin adjustment.';

create function public.academy_award_xp(p_user uuid, p_source text, p_ref text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.account_access;
  v_delta integer;
begin
  v_delta := case p_source
    when 'academy_lesson' then 2
    when 'academy_course' then 15
    when 'academy_live_presence' then 5
  end;

  if v_delta is null then
    raise exception 'the source is invalid'
      using errcode = 'OGA06';
  end if;

  if p_ref is null or p_ref !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'the reference is invalid'
      using errcode = 'OGA06';
  end if;

  perform public.access_require_account(p_user);

  -- The row lock serialises every award and adjustment of this account, so
  -- two calls for the same reference cannot both pass the check below.
  v_row := public.access_lock_account_row(p_user);

  if exists (
    select 1 from public.xp_events
    where user_id = p_user and source = p_source and ref = p_ref
  ) then
    return v_row.xp;
  end if;

  update public.account_access
  set xp = least(xp + v_delta, 2000000000), updated_at = now()
  where user_id = p_user
  returning * into v_row;

  insert into public.xp_events (user_id, source, delta, ref)
  values (p_user, p_source, v_delta, p_ref);

  perform public.access_promote(p_user);

  return v_row.xp;
end;
$$;

comment on function public.academy_award_xp(uuid, text, text) is
  'Adds an Academia XP award (+2 lesson, +15 course, +5 live presence) once per account, source and reference, promotes, and returns the XP.';

revoke all on function public.academy_award_xp(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.academy_award_xp(uuid, text, text) to service_role;

notify pgrst, 'reload schema';
