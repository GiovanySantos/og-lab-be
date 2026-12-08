-- The access functions of contracts/access/v1, and the standing check in
-- the session functions. The backend (service role) calls only the functions
-- granted at the end; the helpers have no grant. Every write takes the same
-- advisory lock as the staff functions (pg_advisory_xact_lock(1869048930, 1))
-- and writes one audit row when it changes something. Errors use the staff
-- codes the backend already maps: OGA01 forbidden, OGA02 not-found, OGA03
-- self, OGA05 stale, OGA06 invalid-input, OGA10 target-is-admin.

-- Helpers --------------------------------------------------------------------

-- An instant as JavaScript's toISOString() writes it.
create function public.access_instant(p_at timestamptz)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
$$;

create function public.access_require_account(p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_user is null or not exists (select 1 from auth.users where id = p_user) then
    raise exception 'no such account'
      using errcode = 'OGA02';
  end if;
end;
$$;

create function public.access_holds_admin(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles
    where user_id = p_user
      and role_id = '00000000-0000-4000-8000-000000000001'
  );
$$;

-- The standing and exception writes never target the actor or another admin
-- (contracts/access/v1, reading 5).
create function public.access_require_other_member(p_actor uuid, p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_user = p_actor then
    raise exception 'this action cannot target the signed-in account'
      using errcode = 'OGA03';
  end if;

  if public.access_holds_admin(p_user) then
    raise exception 'this action cannot target another admin account'
      using errcode = 'OGA10';
  end if;
end;
$$;

create function public.access_check_reason(p_reason text)
returns void
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if p_reason is null
    or not (p_reason is nfc normalized)
    or char_length(p_reason) not between 1 and 500
    or p_reason <> btrim(p_reason)
    or p_reason ~ '[\x1-\x1f\x7f-\x9f]' then
    raise exception 'the reason is invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

-- An end or expiry: later than now and at most 366 days ahead.
create function public.access_check_future(p_at timestamptz)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_at is null or p_at <= now() or p_at > now() + interval '366 days' then
    raise exception 'the instant is invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

-- An area, or a page whose gate is rules, that has this action.
create function public.access_is_rule_target(p_target text, p_action text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.access_areas where id = p_target and p_action = any (actions))
    or exists (select 1 from public.access_pages where id = p_target and gate = 'rules' and p_action = any (actions));
$$;

create function public.access_require_rule_target(p_target text, p_action text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.access_is_rule_target(p_target, p_action) then
    raise exception 'no such target or action'
      using errcode = 'OGA02';
  end if;
end;
$$;

-- The account's access row as it counts now: the defaults when it has none,
-- and an ended suspension read as ok (reading 4).
create function public.access_account_row(p_user uuid)
returns public.account_access
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row public.account_access;
begin
  select * into v_row from public.account_access where user_id = p_user;

  if not found then
    v_row.user_id := p_user;
    v_row.level_id := 'novato';
    v_row.level_source := 'progression';
    v_row.progression_frozen := false;
    v_row.xp := 0;
    v_row.plan_id := 'basic';
    v_row.standing := 'ok';
    v_row.updated_at := now();
  end if;

  if v_row.standing = 'suspended' and v_row.standing_until <= now() then
    v_row.standing := 'ok';
    v_row.standing_until := null;
    v_row.standing_reason := null;
  end if;

  return v_row;
end;
$$;

-- Creates the row with its defaults if missing, then locks it.
create function public.access_lock_account_row(p_user uuid)
returns public.account_access
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.account_access;
begin
  insert into public.account_access (user_id) values (p_user)
  on conflict (user_id) do nothing;

  select * into v_row from public.account_access where user_id = p_user for update;

  return v_row;
end;
$$;

-- Reading 6: promotes to the highest level the XP reaches, never down, never
-- while progression is frozen. The row must be locked.
create function public.access_promote(p_user uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.account_access;
  v_reached public.access_levels;
begin
  select * into v_row from public.account_access where user_id = p_user;

  if not found or v_row.progression_frozen then
    return;
  end if;

  select * into v_reached
  from public.access_levels
  where min_xp <= v_row.xp
  order by rank desc
  limit 1;

  if v_reached.rank > (select rank from public.access_levels where id = v_row.level_id) then
    update public.account_access
    set level_id = v_reached.id, level_source = 'progression', updated_at = now()
    where user_id = p_user;
  end if;
end;
$$;

-- A rule as the contract writes it, or null when the target has none.
create function public.access_rule_json(p_target text, p_action text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'levelAndPlan',
    case when r.min_level_id is null then null
      else jsonb_build_object('minLevelId', r.min_level_id, 'minPlanId', r.min_plan_id) end,
    'roleIds',
    coalesce(
      (select jsonb_agg(x.role_id order by x.role_id::text)
       from public.access_rule_roles x
       where x.target_id = r.target_id and x.action = r.action),
      '[]'::jsonb
    )
  )
  from public.access_rules r
  where r.target_id = p_target and r.action = p_action;
$$;

create function public.access_rule_allows(p_target text, p_action text, p_row public.account_access)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
      select 1
      from public.access_rules r
      join public.access_levels ml on ml.id = r.min_level_id
      join public.access_plans mp on mp.id = r.min_plan_id
      where r.target_id = p_target
        and r.action = p_action
        and (select rank from public.access_levels where id = p_row.level_id) >= ml.rank
        and (select rank from public.access_plans where id = p_row.plan_id) >= mp.rank
    )
    or exists (
      select 1
      from public.access_rule_roles x
      join public.user_roles u on u.role_id = x.role_id and u.user_id = p_row.user_id
      where x.target_id = p_target and x.action = p_action
    );
$$;

create function public.access_account_access_json(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'accountId', p_user,
    'levelId', a.level_id,
    'levelSource', a.level_source,
    'progressionFrozen', a.progression_frozen,
    'xp', a.xp,
    'planId', a.plan_id,
    'standing', jsonb_build_object(
      'state', a.standing,
      'until', case when a.standing_until is null then null else public.access_instant(a.standing_until) end,
      'reason', a.standing_reason
    ),
    'overrides', coalesce(
      (select jsonb_agg(
          jsonb_build_object(
            'id', o.id,
            'targetId', o.target_id,
            'action', o.action,
            'effect', o.effect,
            'reason', o.reason,
            'expiresAt', case when o.expires_at is null then null else public.access_instant(o.expires_at) end,
            'createdAt', public.access_instant(o.created_at)
          )
          order by o.created_at, o.id::text
        )
       from public.account_overrides o
       where o.user_id = p_user
         and (o.expires_at is null or o.expires_at > now())),
      '[]'::jsonb
    )
  )
  from public.access_account_row(p_user) a;
$$;

create function public.access_levels_json()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(jsonb_build_object('id', id, 'name', name, 'rank', rank, 'minXp', min_xp) order by rank),
    '[]'::jsonb
  )
  from public.access_levels;
$$;

-- The decision (reading 1) ----------------------------------------------------

-- What decides one action on one area or rules page for one account, as
-- { "allowed", "layer", "ruleTargetId" }. The backend's guard calls it on
-- every request; nothing here is cached.
create function public.access_decide(p_user uuid, p_target text, p_action text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_active boolean;
  v_row public.account_access;
  v_area text;
  v_effect text;
  v_override text;
begin
  select s.is_active into v_active from public.account_status s where s.user_id = p_user;

  if public.access_holds_admin(p_user) and coalesce(v_active, false) then
    return jsonb_build_object('allowed', true, 'layer', 'admin', 'ruleTargetId', null);
  end if;

  if not coalesce(v_active, false) then
    return jsonb_build_object('allowed', false, 'layer', 'inactive', 'ruleTargetId', null);
  end if;

  v_row := public.access_account_row(p_user);

  if v_row.standing <> 'ok' then
    return jsonb_build_object('allowed', false, 'layer', 'standing', 'ruleTargetId', null);
  end if;

  if not public.access_is_rule_target(p_target, p_action) then
    return jsonb_build_object('allowed', false, 'layer', 'no-rule', 'ruleTargetId', null);
  end if;

  v_area := coalesce((select area_id from public.access_pages where id = p_target and gate = 'rules'), p_target);

  -- A deny on the page or its area wins over any allow; the page's own
  -- exception is named first.
  foreach v_effect in array array['deny', 'allow'] loop
    select target_id into v_override
    from public.account_overrides
    where user_id = p_user
      and action = p_action
      and effect = v_effect
      and target_id in (p_target, v_area)
      and (expires_at is null or expires_at > now())
    order by target_id = p_target desc
    limit 1;

    if found then
      return jsonb_build_object('allowed', v_effect = 'allow', 'layer', 'override-' || v_effect, 'ruleTargetId', v_override);
    end if;
  end loop;

  if v_area <> p_target and exists (select 1 from public.access_rules where target_id = p_target and action = p_action) then
    return jsonb_build_object(
      'allowed', public.access_rule_allows(p_target, p_action, v_row),
      'layer', 'page-rule',
      'ruleTargetId', p_target
    );
  end if;

  if exists (select 1 from public.access_rules where target_id = v_area and action = p_action) then
    return jsonb_build_object(
      'allowed', public.access_rule_allows(v_area, p_action, v_row),
      'layer', 'area-rule',
      'ruleTargetId', v_area
    );
  end if;

  return jsonb_build_object('allowed', false, 'layer', 'no-rule', 'ruleTargetId', null);
end;
$$;

-- GET /access/me: every page the account may open, with its actions.
create function public.access_my_access(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin boolean := public.access_holds_admin(p_user);
  v_row public.account_access := public.access_account_row(p_user);
begin
  return jsonb_build_object(
    'isAdmin', v_admin,
    'levelId', v_row.level_id,
    'planId', v_row.plan_id,
    'pages', coalesce(
      (select jsonb_agg(jsonb_build_object('id', p.id, 'actions', p.allowed) order by p.position)
       from (
         select pg.id, pg.position,
           case
             when pg.gate in ('public', 'signed-in') then '["view"]'::jsonb
             when pg.gate = 'admin' then case when v_admin then '["view"]'::jsonb else '[]'::jsonb end
             else coalesce(
               (select jsonb_agg(a.action order by a.ordinality)
                from unnest(pg.actions) with ordinality as a(action, ordinality)
                where (public.access_decide(p_user, pg.id, a.action) ->> 'allowed')::boolean),
               '[]'::jsonb
             )
           end as allowed
         from public.access_pages pg
       ) p
       where jsonb_array_length(p.allowed) > 0),
      '[]'::jsonb
    )
  );
end;
$$;

-- Admin reads ------------------------------------------------------------------

create function public.admin_access_catalog(p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  return jsonb_build_object(
    'areas', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'actions', to_jsonb(actions)) order by position), '[]'::jsonb) from public.access_areas),
    'pages', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'areaId', area_id, 'name', name, 'gate', gate, 'actions', to_jsonb(actions)) order by position), '[]'::jsonb) from public.access_pages),
    'levels', public.access_levels_json(),
    'plans', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'rank', rank) order by rank), '[]'::jsonb) from public.access_plans)
  );
end;
$$;

create function public.admin_access_rules(p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  return jsonb_build_object(
    'rules',
    coalesce(
      (select jsonb_agg(
          jsonb_build_object('targetId', r.target_id, 'action', r.action, 'rule', public.access_rule_json(r.target_id, r.action))
          order by
            case when a.id is not null then 0 else 1 end,
            coalesce(a.position, p.position),
            array_position(array['view', 'participate', 'create-content', 'create-space', 'moderate'], r.action)
        )
       from public.access_rules r
       left join public.access_areas a on a.id = r.target_id
       left join public.access_pages p on p.id = r.target_id),
      '[]'::jsonb
    )
  );
end;
$$;

create function public.admin_access_check(p_actor uuid, p_user uuid, p_target text, p_action text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);
  perform public.access_require_account(p_user);
  perform public.access_require_rule_target(p_target, p_action);

  return jsonb_build_object('check', public.access_decide(p_user, p_target, p_action));
end;
$$;

create function public.admin_get_account_access(p_actor uuid, p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);
  perform public.access_require_account(p_user);

  return jsonb_build_object('accountAccess', public.access_account_access_json(p_user));
end;
$$;

-- Admin writes -----------------------------------------------------------------

-- p_rule and p_expected are null or { "levelAndPlan", "roleIds" }, the shape
-- the backend already checked; this checks what they name, under the lock.
create function public.admin_set_access_rule(p_actor uuid, p_target text, p_action text, p_rule jsonb, p_expected jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
  v_after jsonb;
  v_level text := p_rule #>> '{levelAndPlan,minLevelId}';
  v_plan text := p_rule #>> '{levelAndPlan,minPlanId}';
  v_roles uuid[];
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);
  perform public.access_require_rule_target(p_target, p_action);

  if p_rule is not null then
    if jsonb_typeof(p_rule -> 'roleIds') is distinct from 'array'
      or (p_rule -> 'levelAndPlan' <> 'null'::jsonb and (v_level is null or v_plan is null)) then
      raise exception 'the rule is invalid'
        using errcode = 'OGA06';
    end if;

    select coalesce(array_agg(x::uuid order by x), '{}') into v_roles
    from jsonb_array_elements_text(p_rule -> 'roleIds') as x;

    perform public.access_check_role_ids(v_roles);

    if '00000000-0000-4000-8000-000000000001' = any (v_roles)
      or (v_level is null and cardinality(v_roles) = 0)
      or (v_level is not null and not exists (select 1 from public.access_levels where id = v_level))
      or (v_plan is not null and not exists (select 1 from public.access_plans where id = v_plan)) then
      raise exception 'the rule is invalid'
        using errcode = 'OGA06';
    end if;
  end if;

  v_before := public.access_rule_json(p_target, p_action);

  if v_before is distinct from p_expected
    and not (v_before is not null and p_expected is not null
      and v_before -> 'levelAndPlan' = p_expected -> 'levelAndPlan'
      and public.access_same_role_set(
        array(select x::uuid from jsonb_array_elements_text(v_before -> 'roleIds') as x),
        array(select x::uuid from jsonb_array_elements_text(coalesce(p_expected -> 'roleIds', '[]'::jsonb)) as x)
      )) then
    raise exception 'the rule changed since it was read'
      using errcode = 'OGA05';
  end if;

  delete from public.access_rules where target_id = p_target and action = p_action;

  if p_rule is not null then
    insert into public.access_rules (target_id, action, min_level_id, min_plan_id)
    values (p_target, p_action, v_level, v_plan);

    insert into public.access_rule_roles (target_id, action, role_id)
    select p_target, p_action, unnest(v_roles);
  end if;

  v_after := public.access_rule_json(p_target, p_action);

  if v_after is distinct from v_before then
    insert into public.access_audit_log (actor_id, action, details)
    values (
      p_actor,
      'access_rule_changed',
      jsonb_build_object('targetId', p_target, 'action', p_action, 'before', v_before, 'after', v_after)
    );
  end if;

  return jsonb_build_object('targetId', p_target, 'action', p_action, 'rule', v_after);
end;
$$;

-- The minimum XP of every level, in rank order (reading 7).
create function public.admin_set_level_thresholds(p_actor uuid, p_min_xp integer[], p_expected integer[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_before integer[];
  v_count integer;
  v_user uuid;
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);

  select count(*), array_agg(min_xp order by rank) into v_count, v_before from public.access_levels;

  if p_min_xp is null or p_expected is null
    or cardinality(p_min_xp) <> v_count or cardinality(p_expected) <> v_count
    or array_position(p_min_xp, null) is not null
    or p_min_xp[1] <> 0
    or exists (
      select 1 from generate_subscripts(p_min_xp, 1) as i
      where p_min_xp[i] > 10000000 or (i > 1 and p_min_xp[i] <= p_min_xp[i - 1])
    ) then
    raise exception 'the thresholds are invalid'
      using errcode = 'OGA06';
  end if;

  if v_before is distinct from p_expected then
    raise exception 'the thresholds changed since they were read'
      using errcode = 'OGA05';
  end if;

  if v_before is distinct from p_min_xp then
    update public.access_levels l
    set min_xp = p_min_xp[l.rank]
    where l.min_xp is distinct from p_min_xp[l.rank];

    for v_user in
      select user_id from public.account_access where not progression_frozen for update
    loop
      perform public.access_promote(v_user);
    end loop;

    insert into public.access_audit_log (actor_id, action, details)
    values (p_actor, 'level_thresholds_changed', jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(p_min_xp)));
  end if;

  return jsonb_build_object('levels', public.access_levels_json());
end;
$$;

create function public.admin_set_account_level(p_actor uuid, p_user uuid, p_level text, p_expected text)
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

  if not exists (select 1 from public.access_levels where id = p_level)
    or not exists (select 1 from public.access_levels where id = p_expected) then
    raise exception 'the level is invalid'
      using errcode = 'OGA06';
  end if;

  v_row := public.access_lock_account_row(p_user);

  if v_row.level_id <> p_expected then
    raise exception 'the level changed since it was read'
      using errcode = 'OGA05';
  end if;

  if v_row.level_id <> p_level then
    update public.account_access
    set level_id = p_level, level_source = 'admin', updated_at = now()
    where user_id = p_user;

    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (p_actor, 'account_level_changed', p_user, jsonb_build_object('before', v_row.level_id, 'after', p_level));
  end if;

  return jsonb_build_object('accountAccess', public.access_account_access_json(p_user));
end;
$$;

create function public.admin_set_account_plan(p_actor uuid, p_user uuid, p_plan text, p_expected text)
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

  if not exists (select 1 from public.access_plans where id = p_plan)
    or not exists (select 1 from public.access_plans where id = p_expected) then
    raise exception 'the plan is invalid'
      using errcode = 'OGA06';
  end if;

  v_row := public.access_lock_account_row(p_user);

  if v_row.plan_id <> p_expected then
    raise exception 'the plan changed since it was read'
      using errcode = 'OGA05';
  end if;

  if v_row.plan_id <> p_plan then
    update public.account_access set plan_id = p_plan, updated_at = now() where user_id = p_user;

    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (p_actor, 'account_plan_changed', p_user, jsonb_build_object('before', v_row.plan_id, 'after', p_plan));
  end if;

  return jsonb_build_object('accountAccess', public.access_account_access_json(p_user));
end;
$$;

-- Suspending or banning ends every session of the account at once, the
-- backend's and GoTrue's (access_end_account_sessions). The reason stays on
-- the account's row; the audit row keeps the states only.
create function public.admin_set_account_standing(
  p_actor uuid,
  p_user uuid,
  p_state text,
  p_until timestamptz,
  p_reason text,
  p_expected text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_current text;
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);
  perform public.access_require_account(p_user);

  if p_expected is null or p_expected not in ('ok', 'suspended', 'banned') then
    raise exception 'the expected standing is invalid'
      using errcode = 'OGA06';
  end if;

  if p_state = 'ok' then
    if p_until is not null or p_reason is not null then
      raise exception 'the standing is invalid'
        using errcode = 'OGA06';
    end if;
  elsif p_state = 'suspended' then
    perform public.access_check_future(p_until);
    perform public.access_check_reason(p_reason);
  elsif p_state = 'banned' then
    if p_until is not null then
      raise exception 'the standing is invalid'
        using errcode = 'OGA06';
    end if;
    perform public.access_check_reason(p_reason);
  else
    raise exception 'the standing is invalid'
      using errcode = 'OGA06';
  end if;

  perform public.access_require_other_member(p_actor, p_user);
  perform public.access_lock_account_row(p_user);
  v_current := (public.access_account_row(p_user)).standing;

  if v_current <> p_expected then
    raise exception 'the standing changed since it was read'
      using errcode = 'OGA05';
  end if;

  update public.account_access
  set standing = p_state, standing_until = p_until, standing_reason = p_reason, updated_at = now()
  where user_id = p_user
    and (standing, standing_until, standing_reason) is distinct from (p_state, p_until, p_reason);

  if found then
    if p_state <> 'ok' then
      perform public.access_end_account_sessions(p_user, p_state, null);
    end if;

    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (
      p_actor,
      'account_standing_changed',
      p_user,
      jsonb_build_object('before', v_current, 'after', p_state, 'until', public.access_instant(p_until))
    );
  end if;

  return jsonb_build_object('accountAccess', public.access_account_access_json(p_user));
end;
$$;

create function public.admin_set_account_progression(p_actor uuid, p_user uuid, p_frozen boolean, p_expected boolean)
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

  if p_frozen is null or p_expected is null then
    raise exception 'the progression flag is invalid'
      using errcode = 'OGA06';
  end if;

  v_row := public.access_lock_account_row(p_user);

  if v_row.progression_frozen <> p_expected then
    raise exception 'the progression changed since it was read'
      using errcode = 'OGA05';
  end if;

  if v_row.progression_frozen <> p_frozen then
    update public.account_access set progression_frozen = p_frozen, updated_at = now() where user_id = p_user;
    perform public.access_promote(p_user);

    insert into public.access_audit_log (actor_id, action, target_user_id, details)
    values (p_actor, 'account_progression_changed', p_user, jsonb_build_object('frozen', p_frozen));
  end if;

  return jsonb_build_object('accountAccess', public.access_account_access_json(p_user));
end;
$$;

-- XP never goes below 0 (reading 6); the event keeps the requested delta.
create function public.admin_adjust_account_xp(p_actor uuid, p_user uuid, p_delta integer, p_reason text)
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

  if p_delta is null or p_delta = 0 or p_delta not between -1000000 and 1000000 then
    raise exception 'the delta is invalid'
      using errcode = 'OGA06';
  end if;

  v_row := public.access_lock_account_row(p_user);

  update public.account_access
  set xp = least(greatest(xp + p_delta, 0), 2000000000), updated_at = now()
  where user_id = p_user;

  insert into public.xp_events (user_id, source, delta, actor_id, reason)
  values (p_user, 'admin_adjustment', p_delta, p_actor, p_reason);

  perform public.access_promote(p_user);

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (p_actor, 'account_xp_adjusted', p_user, jsonb_build_object('delta', p_delta, 'before', v_row.xp));

  return jsonb_build_object('accountAccess', public.access_account_access_json(p_user));
end;
$$;

create function public.admin_add_account_override(
  p_actor uuid,
  p_user uuid,
  p_target text,
  p_action text,
  p_effect text,
  p_reason text,
  p_expires_at timestamptz
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);
  perform public.access_require_account(p_user);

  if p_effect is null or p_effect not in ('allow', 'deny') then
    raise exception 'the effect is invalid'
      using errcode = 'OGA06';
  end if;

  perform public.access_check_reason(p_reason);

  if p_expires_at is not null then
    perform public.access_check_future(p_expires_at);
  end if;

  perform public.access_require_rule_target(p_target, p_action);
  perform public.access_require_other_member(p_actor, p_user);

  insert into public.account_overrides (user_id, target_id, action, effect, reason, expires_at, created_by)
  values (p_user, p_target, p_action, p_effect, p_reason, p_expires_at, p_actor)
  returning id into v_id;

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_actor,
    'account_override_added',
    p_user,
    jsonb_build_object('overrideId', v_id, 'targetId', p_target, 'action', p_action, 'effect', p_effect,
      'expiresAt', public.access_instant(p_expires_at))
  );

  return jsonb_build_object('accountAccess', public.access_account_access_json(p_user));
end;
$$;

create function public.admin_remove_account_override(p_actor uuid, p_user uuid, p_override uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_removed public.account_overrides;
begin
  perform pg_advisory_xact_lock(1869048930, 1);
  perform public.access_require_admin(p_actor);
  perform public.access_require_account(p_user);

  delete from public.account_overrides
  where id = p_override and user_id = p_user
  returning * into v_removed;

  if not found then
    raise exception 'no such override'
      using errcode = 'OGA02';
  end if;

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_actor,
    'account_override_removed',
    p_user,
    jsonb_build_object('overrideId', v_removed.id, 'targetId', v_removed.target_id, 'action', v_removed.action,
      'effect', v_removed.effect)
  );

  return jsonb_build_object('accountAccess', public.access_account_access_json(p_user));
end;
$$;

-- The session functions refuse a suspended or banned account -------------------

-- As in 20261130120500, plus the standing: a suspended or banned account
-- answers like a deactivated one, so every request with its token gets 401.
create or replace function public.access_context(p_user uuid, p_session uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status public.account_status;
  v_session public.app_sessions;
begin
  select * into v_status from public.account_status where user_id = p_user;

  if not found or not v_status.is_active or (public.access_account_row(p_user)).standing <> 'ok' then
    return jsonb_build_object('open', false, 'reason', 'deactivated');
  end if;

  select * into v_session
  from public.app_sessions
  where session_id = p_session
    and user_id = p_user;

  if not found
    or v_session.ended_at is not null
    or v_session.ends_at <= now()
    or (v_status.must_change_password and v_status.temporary_password_expires_at <= now()) then
    return jsonb_build_object('open', false, 'reason', 'expired');
  end if;

  return (
    select jsonb_build_object(
      'open', true,
      'email', u.email,
      'displayName', nullif(u.raw_app_meta_data ->> 'display_name', ''),
      'roleIds', coalesce(
        (select jsonb_agg(r.role_id order by r.role_id::text) from public.user_roles r where r.user_id = u.id),
        '[]'::jsonb
      ),
      'mustChangePassword', v_status.must_change_password,
      'remember', v_session.remember,
      'startedAt', v_session.started_at,
      'endsAt', v_session.ends_at
    )
    from auth.users u
    where u.id = p_user
  );
end;
$$;

-- As in 20261130120500, plus the standing: signing in to a suspended or
-- banned account gets the same failure as a deactivated one.
create or replace function public.session_open(p_user uuid, p_session uuid, p_remember boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status public.account_status;
begin
  select * into v_status
  from public.account_status
  where user_id = p_user
  for share;

  if not found
    or not v_status.is_active
    or (public.access_account_row(p_user)).standing <> 'ok'
    or (v_status.must_change_password and v_status.temporary_password_expires_at <= now())
    or p_remember is null
    or not exists (select 1 from auth.sessions where id = p_session and user_id = p_user) then
    delete from auth.sessions where id = p_session and user_id = p_user;

    return jsonb_build_object('open', false, 'reason', 'deactivated');
  end if;

  insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
  values (p_session, p_user, p_remember, now(), now() + interval '7 days');

  return public.access_context(p_user, p_session);
end;
$$;

revoke all on function public.access_instant(timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.access_require_account(uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_holds_admin(uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_require_other_member(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_check_reason(text) from public, anon, authenticated, service_role;
revoke all on function public.access_check_future(timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.access_is_rule_target(text, text) from public, anon, authenticated, service_role;
revoke all on function public.access_require_rule_target(text, text) from public, anon, authenticated, service_role;
revoke all on function public.access_account_row(uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_lock_account_row(uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_promote(uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_rule_json(text, text) from public, anon, authenticated, service_role;
revoke all on function public.access_rule_allows(text, text, public.account_access) from public, anon, authenticated, service_role;
revoke all on function public.access_account_access_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_levels_json() from public, anon, authenticated, service_role;
revoke all on function public.access_decide(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.access_my_access(uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_access_catalog(uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_access_rules(uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_access_check(uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_get_account_access(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_access_rule(uuid, text, text, jsonb, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_level_thresholds(uuid, integer[], integer[]) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_account_level(uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_account_plan(uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_account_standing(uuid, uuid, text, timestamptz, text, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_set_account_progression(uuid, uuid, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function public.admin_adjust_account_xp(uuid, uuid, integer, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_add_account_override(uuid, uuid, text, text, text, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.admin_remove_account_override(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.access_context(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.session_open(uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.access_decide(uuid, text, text) to service_role;
grant execute on function public.access_my_access(uuid) to service_role;
grant execute on function public.admin_access_catalog(uuid) to service_role;
grant execute on function public.admin_access_rules(uuid) to service_role;
grant execute on function public.admin_access_check(uuid, uuid, text, text) to service_role;
grant execute on function public.admin_get_account_access(uuid, uuid) to service_role;
grant execute on function public.admin_set_access_rule(uuid, text, text, jsonb, jsonb) to service_role;
grant execute on function public.admin_set_level_thresholds(uuid, integer[], integer[]) to service_role;
grant execute on function public.admin_set_account_level(uuid, uuid, text, text) to service_role;
grant execute on function public.admin_set_account_plan(uuid, uuid, text, text) to service_role;
grant execute on function public.admin_set_account_standing(uuid, uuid, text, timestamptz, text, text) to service_role;
grant execute on function public.admin_set_account_progression(uuid, uuid, boolean, boolean) to service_role;
grant execute on function public.admin_adjust_account_xp(uuid, uuid, integer, text) to service_role;
grant execute on function public.admin_add_account_override(uuid, uuid, text, text, text, text, timestamptz) to service_role;
grant execute on function public.admin_remove_account_override(uuid, uuid, uuid) to service_role;
grant execute on function public.access_context(uuid, uuid) to service_role;
grant execute on function public.session_open(uuid, uuid, boolean) to service_role;

-- PostgREST sees a new rpc function only after it reloads its schema (P10).
notify pgrst, 'reload schema';
