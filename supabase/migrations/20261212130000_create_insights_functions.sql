-- «Dados» › «Insights» (data v1, owner, 2026-12-12: the plan's phase 3). Five
-- read-only functions the backend calls under the service role, one per
-- route of /admin/data/insights. Each reads the tables already there and
-- answers aggregates only: counts, shares and rankings. A ranking of people
-- names them by @apelido alone (the plan's decision 4), never by name or
-- e-mail; «genéticas» are diary_strains (decision 5). A breakdown of people
-- into groups (pronoun, level, plan) answers null for any group of fewer
-- than five accounts, and the journey's steps stay hidden for a cohort of
-- fewer than five, so no small group can be told apart. Days and hours are
-- read in America/Sao_Paulo, the community's time zone. An account with no
-- account_access row is a novato on the basic plan, as access_account_row
-- reads it.
--
-- p_days is the period: 7, 30 or 90 days back from now().

create function public.insights_check_days(p_days integer)
returns void
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if p_days is null or p_days not in (7, 30, 90) then
    raise exception 'insights: the period must be 7, 30 or 90 days' using errcode = '22023';
  end if;
end;
$$;

-- A count of people shown only from five on.
create function public.insights_k(p_count bigint)
returns integer
language sql
immutable
security definer
set search_path = ''
as $$
  select case when p_count >= 5 then p_count::integer else null end;
$$;

-- Members, sign-ins, profiles, levels, plans and the rules' acceptance.
create function public.insights_community(p_days integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since timestamptz;
  v_result jsonb;
begin
  perform public.insights_check_days(p_days);
  v_since := now() - make_interval(days => p_days);

  with accounts as (
    select u.id, u.created_at, coalesce(s.is_active, false) as is_active
    from auth.users u
    left join public.account_status s on s.user_id = u.id
  ),
  active as (
    select id from accounts where is_active
  ),
  sessions as (
    select * from public.app_sessions where started_at >= v_since
  ),
  current_rules as (
    select version, published_at from public.home_rules_versions order by version desc limit 1
  )
  select jsonb_build_object(
    'members', jsonb_build_object(
      'total', (select count(*) from accounts),
      'active', (select count(*) from active),
      'inactive', (select count(*) from accounts where not is_active),
      'new', (select count(*) from accounts where created_at >= v_since)
    ),
    'signIns', jsonb_build_object(
      'sessions', (select count(*) from sessions),
      'remembered', (select count(*) from sessions where remember),
      'members', (select count(distinct user_id) from sessions),
      'lastSevenDays', (
        select count(distinct user_id) from public.app_sessions where started_at >= now() - interval '7 days'
      ),
      'endReasons', (
        select coalesce(jsonb_object_agg(end_reason, n order by end_reason), '{}'::jsonb)
        from (
          select end_reason, count(*) as n
          from public.app_sessions
          where ended_at >= v_since
          group by end_reason
        ) r
      )
    ),
    'profiles', jsonb_build_object(
      'withNickname', (
        select count(*) from active a join public.profiles p on p.user_id = a.id where p.nickname is not null
      ),
      'pronouns', (
        select jsonb_build_object(
          'ela', public.insights_k(count(*) filter (where p.pronoun = 'ela')),
          'ele', public.insights_k(count(*) filter (where p.pronoun = 'ele')),
          'elu', public.insights_k(count(*) filter (where p.pronoun = 'elu')),
          'none', public.insights_k(count(*) filter (where p.pronoun is null))
        )
        from active a
        left join public.profiles p on p.user_id = a.id
      )
    ),
    'levels', (
      select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'members', public.insights_k(
        (select count(*) from active a left join public.account_access x on x.user_id = a.id where coalesce(x.level_id, 'novato') = l.id)
      )) order by l.rank), '[]'::jsonb)
      from public.access_levels l
    ),
    'plans', (
      select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'members', public.insights_k(
        (select count(*) from active a left join public.account_access x on x.user_id = a.id where coalesce(x.plan_id, 'basic') = p.id)
      )) order by p.rank), '[]'::jsonb)
      from public.access_plans p
    ),
    'rules', (
      select jsonb_build_object(
        'version', r.version,
        'publishedAt', r.published_at,
        'accepted', (
          select count(*)
          from active a
          join public.home_rules_acceptances h on h.user_id = a.id and h.version = r.version
        )
      )
      from current_rules r
    )
  )
  into v_result;

  return v_result;
end;
$$;

-- The milestones of the accounts created in the period, in the order a
-- member usually reaches them. Hidden below five accounts.
create function public.insights_journey(p_days integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since timestamptz;
  v_accounts integer;
  v_steps jsonb;
begin
  perform public.insights_check_days(p_days);
  v_since := now() - make_interval(days => p_days);

  select count(*) into v_accounts from auth.users where created_at >= v_since;

  if v_accounts < 5 then
    return jsonb_build_object('accounts', v_accounts, 'steps', '[]'::jsonb, 'medianHoursToFirstSignIn', null);
  end if;

  with cohort as (
    select id, created_at from auth.users where created_at >= v_since
  ),
  marks as (
    select
      c.id,
      exists (select 1 from public.app_sessions s where s.user_id = c.id) as signed_in,
      exists (select 1 from public.home_rules_acceptances h where h.user_id = c.id) as accepted_rules,
      exists (select 1 from public.profiles p where p.user_id = c.id and p.nickname is not null) as nickname,
      exists (select 1 from public.diary_reads r where r.user_id = c.id) as read_diary,
      exists (select 1 from public.diary_pins p where p.user_id = c.id) as pinned_diary,
      exists (select 1 from public.diary_messages m where m.author_id = c.id) as wrote_message,
      exists (select 1 from public.diaries d where d.owner_id = c.id) as created_diary,
      exists (
        select 1 from public.live_class_registrants l where l.user_id = c.id and l.registrant_id is not null
      ) as joined_live_class
    from cohort c
  )
  select jsonb_build_array(
    jsonb_build_object('id', 'signed-in', 'accounts', count(*) filter (where signed_in)),
    jsonb_build_object('id', 'accepted-rules', 'accounts', count(*) filter (where accepted_rules)),
    jsonb_build_object('id', 'nickname', 'accounts', count(*) filter (where nickname)),
    jsonb_build_object('id', 'read-diary', 'accounts', count(*) filter (where read_diary)),
    jsonb_build_object('id', 'pinned-diary', 'accounts', count(*) filter (where pinned_diary)),
    jsonb_build_object('id', 'wrote-message', 'accounts', count(*) filter (where wrote_message)),
    jsonb_build_object('id', 'created-diary', 'accounts', count(*) filter (where created_diary)),
    jsonb_build_object('id', 'joined-live-class', 'accounts', count(*) filter (where joined_live_class))
  )
  into v_steps
  from marks;

  return jsonb_build_object(
    'accounts', v_accounts,
    'steps', v_steps,
    'medianHoursToFirstSignIn', (
      select round((percentile_cont(0.5) within group (order by extract(epoch from f.first - c.created_at)) / 3600)::numeric, 1)
      from (select id, created_at from auth.users where created_at >= v_since) c
      join lateral (
        select min(s.started_at) as first from public.app_sessions s where s.user_id = c.id
      ) f on f.first is not null
    )
  );
end;
$$;

-- Diaries, messages, «genéticas», when the community writes, who writes
-- the most (by @apelido) and the most read diaries.
create function public.insights_diaries(p_days integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since timestamptz;
  v_result jsonb;
begin
  perform public.insights_check_days(p_days);
  v_since := now() - make_interval(days => p_days);

  with recent as (
    select m.*, d.owner_id, (m.created_at at time zone 'America/Sao_Paulo') as local_at
    from public.diary_messages m
    join public.diaries d on d.id = m.diary_id
    where m.created_at >= v_since
  ),
  strains as (
    select lower(btrim(name)) as key, btrim(name) as name, diary_id from public.diary_strains
  )
  select jsonb_build_object(
    'diaries', jsonb_build_object(
      'total', (select count(*) from public.diaries),
      'public', (select count(*) from public.diaries where visibility = 'public'),
      'new', (select count(*) from public.diaries where created_at >= v_since),
      'alive', (select count(*) from public.diaries where last_activity_at >= now() - interval '7 days'),
      'stalled', (select count(*) from public.diaries where last_activity_at < now() - interval '30 days'),
      'pinnedBy', (select count(*) from public.diary_pins)
    ),
    'messages', jsonb_build_object(
      'total', (select count(*) from public.diary_messages),
      'inPeriod', (select count(*) from recent),
      'edited', (select count(*) from recent where edited_at is not null),
      'inOthersDiaries', (select count(*) from recent where author_id <> owner_id),
      'writers', (select count(distinct author_id) from recent),
      'averageLength', (select round(avg(char_length(body)))::integer from recent)
    ),
    'perDay', (
      select coalesce(jsonb_agg(jsonb_build_object('day', day, 'messages', n) order by day), '[]'::jsonb)
      from (select to_char(local_at, 'YYYY-MM-DD') as day, count(*) as n from recent group by 1) d
    ),
    'heatmap', (
      select coalesce(
        jsonb_agg(jsonb_build_object('weekday', weekday, 'hour', hour, 'messages', n) order by weekday, hour),
        '[]'::jsonb
      )
      from (
        select extract(isodow from local_at)::integer as weekday, extract(hour from local_at)::integer as hour, count(*) as n
        from recent
        group by 1, 2
      ) h
    ),
    'strains', jsonb_build_object(
      'distinct', (select count(distinct key) from strains),
      'top', (
        select coalesce(jsonb_agg(jsonb_build_object('name', name, 'diaries', n) order by n desc, name), '[]'::jsonb)
        from (
          select mode() within group (order by name) as name, count(distinct diary_id) as n
          from strains
          group by key
          order by n desc, 1
          limit 10
        ) t
      )
    ),
    'topWriters', (
      select coalesce(jsonb_agg(jsonb_build_object('nickname', nickname, 'messages', n) order by n desc, nickname), '[]'::jsonb)
      from (
        select p.nickname, count(*) as n
        from recent r
        left join public.profiles p on p.user_id = r.author_id
        group by r.author_id, p.nickname
        order by n desc, p.nickname
        limit 5
      ) w
    ),
    'mostRead', (
      select coalesce(
        jsonb_agg(jsonb_build_object('title', title, 'ownerNickname', nickname, 'readers', n) order by n desc, title),
        '[]'::jsonb
      )
      from (
        select d.title, p.nickname, count(*) as n
        from public.diary_reads r
        join public.diaries d on d.id = r.diary_id
        left join public.profiles p on p.user_id = d.owner_id
        where r.user_id <> d.owner_id
        group by d.id, d.title, p.nickname
        order by n desc, d.title
        limit 5
      ) t
    )
  )
  into v_result;

  return v_result;
end;
$$;

-- The live classes that started in the period: who could join and who did.
create function public.insights_academy(p_days integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since timestamptz;
begin
  perform public.insights_check_days(p_days);
  v_since := now() - make_interval(days => p_days);

  return jsonb_build_object(
    'upcoming', (select count(*) from public.live_classes where starts_at > now()),
    'classes', (
      select coalesce(jsonb_agg(c.item order by c.starts_at desc), '[]'::jsonb)
      from (
        select
          l.starts_at,
          jsonb_build_object(
            'title', l.title,
            'startsAt', l.starts_at,
            -- A class with no roles is open to every active account.
            'eligible', (
              select count(*)
              from public.account_status s
              where s.is_active
                and (
                  not exists (select 1 from public.live_class_roles r where r.live_class_id = l.id)
                  or exists (
                    select 1
                    from public.live_class_roles r
                    join public.user_roles u on u.role_id = r.role_id
                    where r.live_class_id = l.id and u.user_id = s.user_id
                  )
                )
            ),
            'joined', (
              select count(*) from public.live_class_registrants g where g.live_class_id = l.id and g.registrant_id is not null
            )
          ) as item
        from public.live_classes l
        where l.starts_at >= v_since and l.starts_at <= now()
        order by l.starts_at desc
        limit 20
      ) c
    )
  );
end;
$$;

-- Reports and their outcomes, the team's actions and the notices.
create function public.insights_moderation(p_days integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since timestamptz;
begin
  perform public.insights_check_days(p_days);
  v_since := now() - make_interval(days => p_days);

  return jsonb_build_object(
    'reports', (select count(*) from public.diary_reports where reported_at >= v_since),
    'reportedMessages', (select count(distinct message_id) from public.diary_reports where reported_at >= v_since),
    'messages', (select count(*) from public.diary_messages where created_at >= v_since),
    'open', (select count(distinct message_id) from public.diary_reports where resolution_id is null),
    'medianHoursToResolve', (
      select round((percentile_cont(0.5) within group (order by extract(epoch from x.resolved_at - x.first)) / 3600)::numeric, 1)
      from (
        select z.resolved_at, (select min(r.reported_at) from public.diary_reports r where r.resolution_id = z.id) as first
        from public.diary_report_resolutions z
        where z.resolved_at >= v_since
      ) x
      where x.first is not null
    ),
    'outcomes', jsonb_build_object(
      'ignored', (select count(*) from public.diary_report_resolutions where resolved_at >= v_since and action = 'ignored'),
      'messageDeleted', (
        select count(*) from public.diary_report_resolutions where resolved_at >= v_since and action = 'message-deleted'
      ),
      'authorSuspended', (
        select count(*) from public.diary_report_resolutions where resolved_at >= v_since and action = 'author-suspended'
      )
    ),
    -- Authors with two or more upheld reports, ever.
    'repeatAuthors', (
      select count(*)
      from (
        select author_id
        from public.diary_report_resolutions
        where action <> 'ignored'
        group by author_id
        having count(*) >= 2
      ) a
    ),
    'staffActions', (
      select coalesce(jsonb_agg(jsonb_build_object('action', action, 'count', n) order by n desc, action), '[]'::jsonb)
      from (
        select action, count(*) as n
        from public.access_audit_log
        where occurred_at >= v_since and actor_id is not null
        group by action
      ) a
    ),
    'notices', (select count(*) from public.home_notices where published_at >= v_since)
  );
end;
$$;

revoke all on function public.insights_check_days(integer) from public, anon, authenticated, service_role;
revoke all on function public.insights_k(bigint) from public, anon, authenticated, service_role;
revoke all on function public.insights_community(integer) from public, anon, authenticated, service_role;
revoke all on function public.insights_journey(integer) from public, anon, authenticated, service_role;
revoke all on function public.insights_diaries(integer) from public, anon, authenticated, service_role;
revoke all on function public.insights_academy(integer) from public, anon, authenticated, service_role;
revoke all on function public.insights_moderation(integer) from public, anon, authenticated, service_role;
grant execute on function public.insights_community(integer) to service_role;
grant execute on function public.insights_journey(integer) to service_role;
grant execute on function public.insights_diaries(integer) to service_role;
grant execute on function public.insights_academy(integer) to service_role;
grant execute on function public.insights_moderation(integer) to service_role;

notify pgrst, 'reload schema';
