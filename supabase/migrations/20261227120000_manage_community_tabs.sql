-- Creating, archiving and deleting Comunidade's tabs (og-lab-fe
-- contracts/community/v1, readings chosen 12 and 13, approved by the owner on
-- 2026-12-27 with the canvas «Comunidade: criar e apagar abas»). Until now the
-- groups and tabs were written only by migrations (20261223200100, reading
-- 2); from here an admin also writes them, through the functions below, under
-- the service role, each checking again that the actor is an active admin.
--
-- - Creating: a tab, last in an existing group or in a new group that comes
--   last, with its catalogue page comunidade.<id> (view, participate,
--   moderate) and no rule of its own, so it follows the area comunidade. The
--   backend makes the ids from the names; OGA07 when a tab, archived ones
--   included, already has the id, OGC01 when a group already has it.
-- - Archiving: community_tabs.archived_at. community_allows lets only an
--   admin view an archived tab, and no one participate in or moderate it;
--   community_find_message refuses every message write on it (OGA01). So
--   for anyone else it reads as a tab without view everywhere: the lists,
--   the pinned tabs, its routes and its images (media_image_readable). Its
--   pins and everything else are kept.
-- - Deleting: for good and without a trace, as the owner asked: the
--   messages (their images at once, through the existing triggers, and the
--   files by the hourly removal), reads, pins, reports and resolutions, feed
--   versions, the page with its rules and exceptions, the audit rows that
--   name the tab or its page, and the group once empty. The audit log lets
--   those rows go only inside this function (the transaction-local setting
--   oglab.community_tab_delete), the way it lets the erasure and the purge
--   through.
--
-- Additive (expand): a nullable column, new functions; community_allows,
-- community_find_message and access_audit_log_refuse_change are replaced
-- with their signatures, and the audit check only widens. The Worker before
-- this one never archives a tab, so it never meets an archived one.

alter table public.community_tabs
  add column archived_at timestamptz;

comment on column public.community_tabs.archived_at is
  'When an admin archived the tab; null while it is open. Only admins view an archived tab, and nobody writes in it.';

comment on table public.community_groups is
  'The groups of Comunidade''s tabs, in order. Written by migrations and by community_admin_create_tab and community_admin_delete_tab.';

comment on table public.community_tabs is
  'The tabs of Comunidade, each on its catalogue page comunidade.<id>. Written by migrations and by the community_admin_* functions.';

-- The audit log names the creating and archiving of tabs; the check only
-- widens.
alter table public.access_audit_log
  drop constraint access_audit_log_action_known;

alter table public.access_audit_log
  add constraint access_audit_log_action_known check (
    action in (
      'account_created',
      'account_renamed',
      'account_deactivated',
      'account_reactivated',
      'password_reset',
      'account_roles_changed',
      'role_created',
      'role_renamed',
      'role_deleted',
      'live_class_roles_changed',
      'operator_grant_admin',
      'access_rule_changed',
      'level_thresholds_changed',
      'account_level_changed',
      'account_plan_changed',
      'account_standing_changed',
      'account_progression_changed',
      'account_xp_adjusted',
      'account_override_added',
      'account_override_removed',
      'profile_nickname_changed',
      'profile_renamed',
      'profile_pronoun_changed',
      'profile_password_changed',
      'home_notice_created',
      'home_notice_edited',
      'home_notice_deleted',
      'home_rules_published',
      'diary_settings_changed',
      'diary_deleted',
      'diary_report_ignored',
      'diary_report_message_deleted',
      'diary_report_author_suspended',
      'discussion_locked',
      'discussion_unlocked',
      'discussion_featured',
      'discussion_unfeatured',
      'discussion_moved',
      'discussion_removed',
      'discussion_message_removed',
      'discussion_report_ignored',
      'discussion_report_author_suspended',
      'partner_approved',
      'partner_refused',
      'partner_paused',
      'partner_unpaused',
      'partner_report_ignored',
      'partner_report_paused',
      'room_report_ignored',
      'room_report_message_deleted',
      'room_report_author_suspended',
      'privacy_activity_metrics_changed',
      'legal_accepted',
      'media.space',
      'second_factor_added',
      'second_factor_removed',
      'community_message_removed',
      'community_report_ignored',
      'community_report_author_suspended',
      'community_tab_created',
      'community_tab_archived',
      'community_tab_unarchived'
    )
  );

create or replace function public.access_audit_log_refuse_change()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_erased text := nullif(current_setting('oglab.account_erase', true), '');
  v_tab text := nullif(current_setting('oglab.community_tab_delete', true), '');
begin
  -- Inside community_admin_delete_tab: the rows that name the tab being
  -- deleted, or its catalogue page, go with it (readings chosen 12).
  if tg_op = 'DELETE'
    and v_tab is not null
    and (
      (old.action like 'community\_%' and old.details ->> 'tabId' = v_tab)
      or (
        old.action in ('access_rule_changed', 'account_override_added', 'account_override_removed')
        and old.details ->> 'targetId' = 'comunidade.' || v_tab
      )
    ) then
    return old;
  end if;

  if tg_op = 'DELETE'
    and current_setting('oglab.privacy_purge', true) = 'on'
    and old.occurred_at < now() - interval '5 years' then
    return old;
  end if;

  if tg_op = 'UPDATE'
    and v_erased is not null
    and new.id = old.id
    and new.occurred_at = old.occurred_at
    and new.action = old.action
    and new.role_id is not distinct from old.role_id
    and new.live_class_id is not distinct from old.live_class_id
    and (
      new.actor_id is not distinct from old.actor_id
      or (old.actor_id::text = v_erased and new.actor_id is null)
    )
    and (
      (new.target_user_id is not distinct from old.target_user_id and new.details = old.details)
      or (old.target_user_id::text = v_erased and new.target_user_id is null and new.details = '{}'::jsonb)
    )
    and (old.actor_id::text = v_erased or old.target_user_id::text = v_erased) then
    return new;
  end if;

  raise exception 'access_audit_log rows are never changed or removed'
    using errcode = 'OGA10';
end;
$$;


revoke all on function public.access_audit_log_refuse_change() from public, anon, authenticated, service_role;

-- Whether the account may take this action on the tab's page now: an
-- archived tab only lets an admin view it (reading 13).
create or replace function public.community_allows(p_user uuid, p_tab text, p_action text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select case
        when t.archived_at is null then (public.access_decide(p_user, t.page_id, p_action) ->> 'allowed')::boolean
        else p_action = 'view' and public.access_holds_admin(p_user)
      end
      from public.community_tabs t
      where t.id = p_tab
    ),
    false
  );
$$;

-- A message of the tab, locked for an update, or OGA02; OGA01 when the tab
-- is archived, since every caller writes the message (reading 13).
create or replace function public.community_find_message(p_tab text, p_message uuid)
returns public.community_messages
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_message public.community_messages;
begin
  if exists (select 1 from public.community_tabs where id = p_tab and archived_at is not null) then
    raise exception 'the tab is archived'
      using errcode = 'OGA01';
  end if;

  select * into v_message from public.community_messages where id = p_message and tab_id = p_tab for update;

  if not found then
    raise exception 'no such message'
      using errcode = 'OGA02';
  end if;

  return v_message;
end;
$$;

-- A tab as the admins manage it.
create function public.community_managed_tab_json(p_tab public.community_tabs)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_tab.id,
    'name', p_tab.name,
    'description', p_tab.description,
    'group', (select jsonb_build_object('id', g.id, 'name', g.name) from public.community_groups g where g.id = p_tab.group_id),
    'archived', p_tab.archived_at is not null,
    'messageCount', (select count(*) from public.community_messages m where m.tab_id = p_tab.id),
    'imageCount', (select count(m.image_id) from public.community_messages m where m.tab_id = p_tab.id)
  );
$$;

-- GET /admin/community/tabs: every group and every tab, in order.
create function public.community_admin_tabs(p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  return jsonb_build_object(
    'groups',
    coalesce(
      (select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) order by g.position) from public.community_groups g),
      '[]'::jsonb
    ),
    'tabs',
    coalesce(
      (select jsonb_agg(public.community_managed_tab_json(t) order by t.position) from public.community_tabs t),
      '[]'::jsonb
    )
  );
end;
$$;

-- A name as the contract takes it: NFC, trimmed, of p_min to p_max
-- characters, with no control or format character.
create function public.community_name_valid(p_name text, p_min integer, p_max integer)
returns boolean
language sql
immutable
security definer
set search_path = ''
as $$
  select p_name is not null
    and p_name is nfc normalized
    and p_name = btrim(p_name)
    and char_length(p_name) between p_min and p_max
    and p_name !~ '[\x1-\x1f\x7f-\x9f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]';
$$;

-- POST /admin/community/tabs: p_group names an existing group, or, when it
-- is null, p_new_group and p_group_name a new one. The ids come from the
-- backend; OGA06 when one is off-form, OGA02 when p_group names none, OGA07
-- when the tab's id is taken, OGC01 when the new group's id is.
create function public.community_admin_create_tab(
  p_actor uuid,
  p_id text,
  p_name text,
  p_description text,
  p_group text,
  p_new_group text,
  p_group_name text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_slug constant text := '^[a-z]+(-[a-z]+)*$';
  v_group text := p_group;
  v_after smallint;
  v_page_position smallint;
  v_tab public.community_tabs;
begin
  perform public.access_require_admin(p_actor);

  if p_id is null or p_id !~ v_slug or char_length(p_id) > 40
    or not public.community_name_valid(p_name, 1, 40)
    or p_description is null or (p_description <> '' and not public.community_name_valid(p_description, 1, 300))
    or (p_group is null) = (p_new_group is null)
    or (p_new_group is not null and (
      p_new_group !~ v_slug or char_length(p_new_group) > 40 or not public.community_name_valid(p_group_name, 1, 60)
    )) then
    raise exception 'invalid tab'
      using errcode = 'OGA06';
  end if;

  -- One creation at a time, so the positions stay whole.
  perform pg_advisory_xact_lock(hashtextextended('community_tabs:layout', 0));

  if exists (select 1 from public.community_tabs where id = p_id)
    or exists (select 1 from public.access_pages where id = 'comunidade.' || p_id) then
    raise exception 'a tab already has this id'
      using errcode = 'OGA07';
  end if;

  if p_group is not null then
    if not exists (select 1 from public.community_groups where id = p_group) then
      raise exception 'no such group'
        using errcode = 'OGA02';
    end if;

    select max(position) into v_after from public.community_tabs where group_id = p_group;
  else
    if exists (select 1 from public.community_groups where id = p_new_group) then
      raise exception 'a group already has this id'
        using errcode = 'OGC01';
    end if;

    insert into public.community_groups (id, name, position)
    select p_new_group, p_group_name, coalesce(max(position), 0) + 1 from public.community_groups;

    v_group := p_new_group;
  end if;

  v_after := coalesce(v_after, (select max(position) from public.community_tabs), 0);

  -- The tabs after the new one move down by one, through negative positions
  -- so the unique position never collides midway.
  update public.community_tabs set position = -position - 1 where position > v_after;
  update public.community_tabs set position = -position where position < 0;

  select coalesce(max(position), 0) + 1 into v_page_position from public.access_pages;

  insert into public.access_pages (id, area_id, name, gate, position, actions)
  values ('comunidade.' || p_id, 'comunidade', p_name, 'rules', v_page_position, array['view', 'participate', 'moderate']);

  insert into public.community_tabs (id, page_id, group_id, name, description, position)
  values (p_id, 'comunidade.' || p_id, v_group, p_name, p_description, v_after + 1)
  returning * into v_tab;

  insert into public.access_audit_log (actor_id, action, details)
  values (p_actor, 'community_tab_created', jsonb_build_object('tabId', p_id));

  return jsonb_build_object('tab', public.community_managed_tab_json(v_tab));
end;
$$;

-- PUT /admin/community/tabs/{tabId}/archived: a tab already in that state
-- changes nothing and writes no audit row.
create function public.community_admin_set_archived(p_actor uuid, p_tab text, p_archived boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_tab public.community_tabs;
begin
  perform public.access_require_admin(p_actor);

  if p_archived is null then
    raise exception 'invalid archived'
      using errcode = 'OGA06';
  end if;

  select * into v_tab from public.community_tabs where id = p_tab for update;

  if not found then
    raise exception 'no such tab'
      using errcode = 'OGA02';
  end if;

  if (v_tab.archived_at is not null) <> p_archived then
    update public.community_tabs
    set archived_at = case when p_archived then now() end
    where id = p_tab
    returning * into v_tab;

    insert into public.access_audit_log (actor_id, action, details)
    values (
      p_actor,
      case when p_archived then 'community_tab_archived' else 'community_tab_unarchived' end,
      jsonb_build_object('tabId', p_tab)
    );
  end if;

  return jsonb_build_object('tab', public.community_managed_tab_json(v_tab));
end;
$$;

-- DELETE /admin/community/tabs/{tabId}: everything of the tab, without a
-- trace (reading 12). Deleting the messages runs their triggers: each image
-- is deleted at once and each deletion is noted in the feed, which goes
-- right after.
create function public.community_admin_delete_tab(p_actor uuid, p_tab text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_tab public.community_tabs;
begin
  perform public.access_require_admin(p_actor);
  perform pg_advisory_xact_lock(hashtextextended('community_tabs:layout', 0));

  select * into v_tab from public.community_tabs where id = p_tab for update;

  if not found then
    raise exception 'no such tab'
      using errcode = 'OGA02';
  end if;

  perform set_config('oglab.community_tab_delete', p_tab, true);

  delete from public.community_messages where tab_id = p_tab;
  delete from public.community_feed_deletions where tab_id = p_tab;
  delete from public.community_feed_heads where tab_id = p_tab;
  delete from public.community_reads where tab_id = p_tab;
  delete from public.community_report_resolutions where tab_id = p_tab;
  delete from public.feed_pins where kind = 'community_tab' and target_id = p_tab;
  delete from public.access_audit_log
  where (action like 'community\_%' and details ->> 'tabId' = p_tab)
    or (
      action in ('access_rule_changed', 'account_override_added', 'account_override_removed')
      and details ->> 'targetId' = v_tab.page_id
    );
  delete from public.access_rule_roles where target_id = v_tab.page_id;
  delete from public.access_rules where target_id = v_tab.page_id;
  delete from public.account_overrides where target_id = v_tab.page_id;
  delete from public.community_tabs where id = p_tab;
  delete from public.access_pages where id = v_tab.page_id;
  delete from public.community_groups g
  where g.id = v_tab.group_id and not exists (select 1 from public.community_tabs t where t.group_id = g.id);

  perform set_config('oglab.community_tab_delete', '', true);

  return 1;
end;
$$;

revoke all on function public.community_allows(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.community_find_message(text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_managed_tab_json(public.community_tabs) from public, anon, authenticated, service_role;
revoke all on function public.community_admin_tabs(uuid) from public, anon, authenticated, service_role;
revoke all on function public.community_name_valid(text, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.community_admin_create_tab(uuid, text, text, text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.community_admin_set_archived(uuid, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.community_admin_delete_tab(uuid, text) from public, anon, authenticated, service_role;

grant execute on function public.community_admin_tabs(uuid) to service_role;
grant execute on function public.community_admin_create_tab(uuid, text, text, text, text, text, text) to service_role;
grant execute on function public.community_admin_set_archived(uuid, text, boolean) to service_role;
grant execute on function public.community_admin_delete_tab(uuid, text) to service_role;

notify pgrst, 'reload schema';
