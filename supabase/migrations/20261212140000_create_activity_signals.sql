-- «Dados» › «Insights», the plan's phase 4 (owner, 2026-12-12: the plan's
-- decision 3, «dias ativos»). Two new signals and the reads that use them.
--
-- member_activity_days holds one row per account per day the account opened
-- the app: the date alone, never the hour, the route or what was done. The
-- backend writes it through access_my_access_today, which GET /access/me
-- calls in place of access_my_access, so the first read of the day marks it
-- and every other read of the day changes nothing.
--
-- content_views holds one row per account, item and day the account saw a
-- piece of content: what kind it is, its id, when it was first and last
-- seen that day and, for content that has one, how far the account went.
-- It is the taxonomy the plan set for what is still to come (lessons, PDFs,
-- posts): each new feature records its views here, and «Insights» reads
-- them without a new telemetry route. Today a diary is recorded when it is
-- marked read (diary_mark_read) and a live class when the backend lets the
-- account in (content_view_record). Milestones only: no clicks, no routes.
--
-- Days are dates in America/Sao_Paulo, the community's time zone, as in the
-- other insights. Deleting an account deletes its rows (cascade). The reads
-- answer aggregates only and hide any group of fewer than five accounts.
-- Additive: one Worker version serves both databases, and the version
-- before this one still calls access_my_access, which stays as it was.

create table public.member_activity_days (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  primary key (user_id, day)
);

comment on table public.member_activity_days is
  'One row per account per day (America/Sao_Paulo) the account opened the app. The date alone. Written by access_my_access_today.';

create index member_activity_days_day_idx on public.member_activity_days (day);

alter table public.member_activity_days enable row level security;
revoke all on table public.member_activity_days from public, anon, authenticated, service_role;
grant select on table public.member_activity_days to service_role;

create table public.content_views (
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null
    constraint content_views_kind_known check (kind in ('diary', 'live_class', 'lesson', 'pdf', 'post')),
  item_id text not null
    constraint content_views_item_id_not_blank check (btrim(item_id) <> '' and char_length(item_id) <= 64),
  day date not null,
  first_at timestamptz not null,
  last_at timestamptz not null,
  -- How far the account went, 0 to 100, for content that has an end
  -- (a lesson, a PDF); null for the rest.
  progress smallint
    constraint content_views_progress_range check (progress between 0 and 100),
  primary key (user_id, kind, item_id, day)
);

comment on table public.content_views is
  'One row per account, item and day (America/Sao_Paulo) the account saw a piece of content. Milestones only. Written by diary_mark_read and content_view_record.';

create index content_views_kind_day_idx on public.content_views (kind, day);

alter table public.content_views enable row level security;
revoke all on table public.content_views from public, anon, authenticated, service_role;
grant select on table public.content_views to service_role;

-- Today's date in the community's time zone.
create function public.insights_today()
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select (now() at time zone 'America/Sao_Paulo')::date;
$$;

-- Records one view: the first of the day inserts the row, the next ones move
-- last_at and keep the furthest progress.
create function public.content_view_record(p_user uuid, p_kind text, p_item text, p_progress smallint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  insert into public.content_views (user_id, kind, item_id, day, first_at, last_at, progress)
  values (p_user, p_kind, p_item, public.insights_today(), now(), now(), p_progress)
  on conflict (user_id, kind, item_id, day) do update
    set last_at = excluded.last_at,
        progress = case
          when public.content_views.progress is null then excluded.progress
          when excluded.progress is null then public.content_views.progress
          else greatest(public.content_views.progress, excluded.progress)
        end;
end;
$$;

-- GET /access/me: marks today as an active day for the account, then answers
-- what access_my_access answers.
create function public.access_my_access_today(p_user uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  insert into public.member_activity_days (user_id, day)
  select u.id, public.insights_today() from auth.users u where u.id = p_user
  on conflict (user_id, day) do nothing;

  return public.access_my_access(p_user);
end;
$$;

-- POST /diaries/{id}/read, as 20261211120100 wrote it, now also recording
-- the view.
create or replace function public.diary_mark_read(p_user uuid, p_diary uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.diary_require(p_user, 'view');
  perform public.diary_find(p_diary);

  insert into public.diary_reads (user_id, diary_id, read_at) values (p_user, p_diary, now())
  on conflict (user_id, diary_id) do update set read_at = excluded.read_at;

  perform public.content_view_record(p_user, 'diary', p_diary::text, null);

  return 1;
end;
$$;

-- Active members: each day of the period, today, the last 7 and 30 days,
-- the members at risk and the views of each kind of content.
create function public.insights_activity(p_days integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := public.insights_today();
  v_from date;
begin
  perform public.insights_check_days(p_days);
  v_from := v_today - (p_days - 1);

  return jsonb_build_object(
    'today', (select count(*) from public.member_activity_days where day = v_today),
    'lastSevenDays', (select count(distinct user_id) from public.member_activity_days where day > v_today - 7),
    'lastThirtyDays', (select count(distinct user_id) from public.member_activity_days where day > v_today - 30),
    'perDay', (
      select jsonb_agg(jsonb_build_object('day', to_char(d.day, 'YYYY-MM-DD'), 'members', coalesce(a.n, 0)) order by d.day)
      from generate_series(v_from, v_today, interval '1 day') as d(day)
      left join (
        select day, count(*) as n from public.member_activity_days where day >= v_from group by day
      ) a on a.day = d.day
    ),
    -- Active accounts that opened the app in the 30 days before the last 14
    -- and not since.
    'atRisk', public.insights_k((
      select count(*)
      from public.account_status s
      where s.is_active
        and exists (
          select 1 from public.member_activity_days a
          where a.user_id = s.user_id and a.day > v_today - 44 and a.day <= v_today - 14
        )
        and not exists (
          select 1 from public.member_activity_days a
          where a.user_id = s.user_id and a.day > v_today - 14
        )
    )),
    'views', (
      select jsonb_agg(
        jsonb_build_object('kind', k.kind, 'views', coalesce(v.views, 0), 'members', public.insights_k(coalesce(v.members, 0)))
        order by k.position
      )
      from unnest(array['diary', 'live_class', 'lesson', 'pdf', 'post']) with ordinality as k(kind, position)
      left join (
        select kind, count(*) as views, count(distinct user_id) as members
        from public.content_views
        where day >= v_from
        group by kind
      ) v on v.kind = k.kind
    )
  );
end;
$$;

-- Retention by week of entry: the accounts created in the period, by the
-- week (from Monday) they were created in, and the share of each week's
-- accounts active in their week N after creation, N from 0 to 8. A week
-- that has not started yet is left out; a cohort of fewer than five
-- accounts shows no number at all.
create function public.insights_retention(p_days integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := public.insights_today();
begin
  perform public.insights_check_days(p_days);

  return jsonb_build_object(
    'cohorts', (
      select coalesce(jsonb_agg(c.item order by c.week), '[]'::jsonb)
      from (
        select
          w.week,
          jsonb_build_object(
            'week', to_char(w.week, 'YYYY-MM-DD'),
            'accounts', public.insights_k(w.accounts),
            'weeks', case when w.accounts < 5 then '[]'::jsonb else (
              select jsonb_agg(
                round(100.0 * (
                  select count(distinct a.user_id)
                  from public.member_activity_days a
                  join (
                    select u.id, (u.created_at at time zone 'America/Sao_Paulo')::date as joined
                    from auth.users u
                    where date_trunc('week', u.created_at at time zone 'America/Sao_Paulo')::date = w.week
                  ) m on m.id = a.user_id
                  where a.day >= m.joined + 7 * n.n and a.day < m.joined + 7 * (n.n + 1)
                ) / w.accounts)::integer
                order by n.n
              )
              from generate_series(0, least(8, (v_today - w.week) / 7)) as n(n)
            ) end
          ) as item
        from (
          select date_trunc('week', u.created_at at time zone 'America/Sao_Paulo')::date as week, count(*) as accounts
          from auth.users u
          where u.created_at >= now() - make_interval(days => p_days)
          group by 1
        ) w
      ) c
    )
  );
end;
$$;

-- The journey of 20261212130000 with one more milestone at its end: the
-- account came back in its second week (days 7 to 13 after it was created).
create or replace function public.insights_journey(p_days integer)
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
    select id, created_at, (created_at at time zone 'America/Sao_Paulo')::date as joined
    from auth.users
    where created_at >= v_since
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
      ) as joined_live_class,
      exists (
        select 1 from public.member_activity_days a
        where a.user_id = c.id and a.day >= c.joined + 7 and a.day < c.joined + 14
      ) as returned_week_two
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
    jsonb_build_object('id', 'joined-live-class', 'accounts', count(*) filter (where joined_live_class)),
    jsonb_build_object('id', 'returned-week-two', 'accounts', count(*) filter (where returned_week_two))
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

-- The academy of 20261212130000 with when the accounts first came into the
-- classes of the period, against each class's start, from the live class
-- views.
create or replace function public.insights_academy(p_days integer)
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
    ),
    -- Each account's first entry into each class, by minutes after the start.
    'joinTiming', (
      select jsonb_agg(jsonb_build_object('window', b.id, 'joins', coalesce(j.n, 0)) order by b.position)
      from unnest(array['before', 'first-5', 'to-15', 'to-30', 'later']) with ordinality as b(id, position)
      left join (
        select
          case
            when f.minutes < 0 then 'before'
            when f.minutes < 5 then 'first-5'
            when f.minutes < 15 then 'to-15'
            when f.minutes < 30 then 'to-30'
            else 'later'
          end as id,
          count(*) as n
        from (
          select extract(epoch from min(v.first_at) - l.starts_at) / 60 as minutes
          from public.content_views v
          join public.live_classes l on l.id = v.item_id
          where v.kind = 'live_class' and l.starts_at >= v_since and l.starts_at <= now()
          group by v.user_id, l.id, l.starts_at
        ) f
        group by 1
      ) j on j.id = b.id
    )
  );
end;
$$;

revoke all on function public.insights_today() from public, anon, authenticated, service_role;
revoke all on function public.content_view_record(uuid, text, text, smallint) from public, anon, authenticated, service_role;
revoke all on function public.access_my_access_today(uuid) from public, anon, authenticated, service_role;
revoke all on function public.insights_activity(integer) from public, anon, authenticated, service_role;
revoke all on function public.insights_retention(integer) from public, anon, authenticated, service_role;
grant execute on function public.content_view_record(uuid, text, text, smallint) to service_role;
grant execute on function public.access_my_access_today(uuid) to service_role;
grant execute on function public.insights_activity(integer) to service_role;
grant execute on function public.insights_retention(integer) to service_role;

notify pgrst, 'reload schema';
