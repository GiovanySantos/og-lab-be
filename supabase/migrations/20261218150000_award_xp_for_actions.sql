-- XP progression (og-lab-fe docs/decisions.md, 2026-12-18, «XP progression,
-- its scale and the actions that earn XP»; contracts/access/v1). The level
-- thresholds move to the seeded ones times 20; accepting the house rules,
-- creating a diary, posting in one's own diary, opening a discussion,
-- replying in another person's diary or discussion and having a partner space
-- approved earn XP in the same transaction as the action, under daily and
-- once-only limits; nothing takes XP away, so the admin's adjustment refuses a
-- delta below 1.
--
-- Additive: xp_events gains sources and a nullable item_key; the awards are
-- after-row triggers, so no function the deployed API calls changes its
-- signature or answers. admin_adjust_account_xp keeps its signature, and no
-- route calls it yet. diary_admin_suspend keeps its signature and answers and
-- now locks the diary before the author's account, the order a post takes
-- with its award, so a suspension and a post in the same diary cannot
-- deadlock. The thresholds change only while all six still hold the seeded
-- values.

-- The sources and the item each award is for.

alter table public.xp_events drop constraint xp_events_source_known;
alter table public.xp_events add constraint xp_events_source_known check (
  source in (
    'admin_adjustment',
    'rules_accepted',
    'diary_created',
    'diary_updated',
    'discussion_opened',
    'reply',
    'partner_space_approved'
  )
);

alter table public.xp_events add column item_key text
  constraint xp_events_item_key_length check (char_length(item_key) between 1 and 200);

comment on column public.xp_events.item_key is
  'The id of what earned the XP (a diary, a message, a discussion, a rules version, a space); null for an admin adjustment.';

-- One award per account for the once-only sources, whatever the item.
create unique index xp_events_once_per_account_idx on public.xp_events (user_id, source)
  where source in ('rules_accepted', 'partner_space_approved');

-- The daily limits count an account's events of one source since midnight.
create index xp_events_user_source_time_idx on public.xp_events (user_id, source, occurred_at);

-- The scale, times 20.

update public.access_levels l
set min_xp = l.min_xp * 20
where (select array_agg(min_xp order by rank) from public.access_levels) = array[0, 100, 300, 700, 1500, 3000];

-- Awards p_delta to p_user for p_source unless a limit is reached, then
-- promotes. Locks the account's access row first, which serialises the
-- limits of one account. Called only by the triggers below.
create function public.xp_award(p_user uuid, p_source text, p_delta integer, p_item text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_day_start timestamptz := date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
  v_daily integer;
begin
  perform public.access_lock_account_row(p_user);

  if p_source in ('rules_accepted', 'partner_space_approved') then
    if exists (select 1 from public.xp_events where user_id = p_user and source = p_source) then
      return;
    end if;
  else
    v_daily := case p_source
      when 'diary_created' then 1
      when 'diary_updated' then 3
      when 'discussion_opened' then 2
      when 'reply' then 5
    end;

    -- A source with no limit here earns nothing rather than earning without one.
    if v_daily is null then
      return;
    end if;

    if (
      select count(*) from public.xp_events
      where user_id = p_user and source = p_source and occurred_at >= v_day_start
    ) >= v_daily then
      return;
    end if;

    if p_source = 'reply' and exists (
      select 1 from public.xp_events
      where user_id = p_user and source = 'reply' and occurred_at > now() - interval '60 seconds'
    ) then
      return;
    end if;
  end if;

  update public.account_access
  set xp = least(xp + p_delta, 2000000000), updated_at = now()
  where user_id = p_user;

  insert into public.xp_events (user_id, source, delta, item_key)
  values (p_user, p_source, p_delta, p_item);

  perform public.access_promote(p_user);
end;
$$;

revoke all on function public.xp_award(uuid, text, integer, text) from public, anon, authenticated, service_role;

-- The triggers, one per table whose rows are the actions.

create function public.xp_on_rules_accepted()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.xp_award(new.user_id, 'rules_accepted', 500, new.version::text);
  return null;
end;
$$;

create function public.xp_on_diary_created()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.xp_award(new.owner_id, 'diary_created', 300, new.id::text);
  return null;
end;
$$;

-- A post in one's own diary is an update; in another person's, a reply.
create function public.xp_on_diary_message()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if new.author_id = (select owner_id from public.diaries where id = new.diary_id) then
    perform public.xp_award(new.author_id, 'diary_updated', 100, new.id::text);
  else
    perform public.xp_award(new.author_id, 'reply', 100, new.id::text);
  end if;
  return null;
end;
$$;

create function public.xp_on_discussion_opened()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.xp_award(new.author_id, 'discussion_opened', 200, new.id::text);
  return null;
end;
$$;

-- The opening message is part of opening; a post in one's own discussion earns nothing.
create function public.xp_on_discussion_message()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not new.is_opening
    and new.author_id <> (select author_id from public.discussions where id = new.discussion_id) then
    perform public.xp_award(new.author_id, 'reply', 100, new.id::text);
  end if;
  return null;
end;
$$;

create function public.xp_on_partner_space_approved()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.xp_award(new.owner_id, 'partner_space_approved', 1000, new.id::text);
  return null;
end;
$$;

revoke all on function public.xp_on_rules_accepted() from public, anon, authenticated, service_role;
revoke all on function public.xp_on_diary_created() from public, anon, authenticated, service_role;
revoke all on function public.xp_on_diary_message() from public, anon, authenticated, service_role;
revoke all on function public.xp_on_discussion_opened() from public, anon, authenticated, service_role;
revoke all on function public.xp_on_discussion_message() from public, anon, authenticated, service_role;
revoke all on function public.xp_on_partner_space_approved() from public, anon, authenticated, service_role;

create trigger xp_rules_accepted
  after insert on public.home_rules_acceptances
  for each row execute function public.xp_on_rules_accepted();

create trigger xp_diary_created
  after insert on public.diaries
  for each row execute function public.xp_on_diary_created();

create trigger xp_diary_message
  after insert on public.diary_messages
  for each row execute function public.xp_on_diary_message();

create trigger xp_discussion_opened
  after insert on public.discussions
  for each row execute function public.xp_on_discussion_opened();

create trigger xp_discussion_message
  after insert on public.discussion_messages
  for each row execute function public.xp_on_discussion_message();

-- Only a moderator's approval publishes (partner_decide sets published_at);
-- discarding a draft returns a space to approved without publishing it again.
create trigger xp_partner_space_approved
  after update of published_at on public.partner_spaces
  for each row
  when (new.review_state = 'approved' and new.published_at is distinct from old.published_at)
  execute function public.xp_on_partner_space_approved();

-- diary_admin_suspend as 20261211120100 wrote it, but taking the diary's row
-- right after the reports, before admin_set_account_standing locks the
-- author's account: a post holds the diary and then, through its award, the
-- account, so both now take them in that order.
create or replace function public.diary_admin_suspend(
  p_actor uuid,
  p_message uuid,
  p_duration text,
  p_reason text,
  p_delete_message boolean
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.diary_messages;
  v_state text;
  v_until timestamptz;
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);

  if p_duration = '7d' then
    v_state := 'suspended';
    v_until := now() + interval '7 days';
  elsif p_duration = '30d' then
    v_state := 'suspended';
    v_until := now() + interval '30 days';
  elsif p_duration = 'none' then
    v_state := 'banned';
    v_until := null;
  else
    raise exception 'the duration is invalid'
      using errcode = 'OGA06';
  end if;

  if p_delete_message is null then
    raise exception 'the request is invalid'
      using errcode = 'OGA06';
  end if;

  perform public.diary_lock_open_reports(p_message);
  perform 1 from public.diaries where id = (select diary_id from public.diary_messages where id = p_message) for update;
  select * into v_message from public.diary_messages where id = p_message;
  perform public.access_require_other_member(p_actor, v_message.author_id);
  perform public.admin_set_account_standing(
    p_actor,
    v_message.author_id,
    v_state,
    v_until,
    p_reason,
    (public.access_account_row(v_message.author_id)).standing
  );
  perform public.diary_resolve_reports(
    p_actor,
    p_message,
    'author-suspended',
    jsonb_build_object('duration', p_duration, 'messageDeleted', p_delete_message)
  );

  if p_delete_message then
    delete from public.diary_messages where id = p_message;
    perform public.diary_touch(v_message.diary_id);
  end if;

  return 1;
end;
$$;

-- The admin's adjustment only adds (contracts/access/v1: delta 1 to 1000000).
create or replace function public.admin_adjust_account_xp(p_actor uuid, p_user uuid, p_delta integer, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.account_access;
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);
  perform public.access_require_account(p_user);
  perform public.access_check_reason(p_reason);

  if p_delta is null or p_delta not between 1 and 1000000 then
    raise exception 'the delta is invalid'
      using errcode = 'OGA06';
  end if;

  v_row := public.access_lock_account_row(p_user);

  update public.account_access
  set xp = least(xp + p_delta, 2000000000), updated_at = now()
  where user_id = p_user;

  insert into public.xp_events (user_id, source, delta, actor_id, reason)
  values (p_user, 'admin_adjustment', p_delta, p_actor, p_reason);

  perform public.access_promote(p_user);

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (p_actor, 'account_xp_adjusted', p_user, jsonb_build_object('delta', p_delta, 'before', v_row.xp));

  return jsonb_build_object('accountAccess', public.access_account_access_json(p_user));
end;
$$;

notify pgrst, 'reload schema';
