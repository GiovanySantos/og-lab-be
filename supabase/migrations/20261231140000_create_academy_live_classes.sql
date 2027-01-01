-- The Academia's live classes (contracts/academy-live/v1, approved by the
-- owner on 2026-12-31; docs/decisions/2026-12-31-academy-live-classes.md).
-- Own rooms on Cloudflare Realtime SFU, not Zoom: the Zoom tables
-- (live_classes, live_class_registrants, live_class_roles) are not touched.
--
-- - academy_live_classes: a scheduled class. Its state is scheduled,
--   needs-release (scheduled past the month's cap, waiting for the
--   superadmin) or cancelled; released_at marks a class the superadmin let
--   pass. started_at is when the room really opened (the first ticket inside
--   its window), ended_at when it closed (the host ended it, or its time ran
--   out). course_id has no foreign key yet: the recorded courses
--   (academy_courses) land in another change; a later migration adds the key.
-- - academy_live_presence: one row per entry in a room, written by the room
--   when the person leaves: when, and whether they turned the camera on or
--   shared the screen. Nothing else of the room is kept (nothing recorded).
--   privacy_purge erases it 120 days after the class ended (20261231140100).
-- - academy_live_reminders («Lembrar») and academy_live_notify_next («Me
--   avise da próxima»): shown inside the app only.
-- - academy_live_budget: the monthly cap in person-hours, 720 until the
--   superadmin changes it.
-- - academy_month_person_hours(p_month): the month's used and scheduled
--   person-hours against the cap, read by the lock and by «Gestão»'s meter.
--
-- Access is decided here on every call, from the catalogue: view on the
-- area academia to read the agenda, view on the page academia.aula-ao-vivo
-- to enter a room, create-content on academia to schedule, moderate on
-- academia (or being the host, or an admin) to moderate a room, and the
-- superadmin alone to release a class and change the cap.
--
-- Additive: new tables and functions only. The catalogue and its rules do
-- not change: create-content on academia is seeded for Mestre since
-- 20261208140000; an admin opens it to Professor in «Acesso» if wanted.
--
-- SQLSTATEs: the access functions' OGA01 (forbidden) and OGA02 (not found),
-- the diaries' OGD01 (nickname required), and OGV01 room closed, OGV02 room
-- paused, OGV03 starts in the past, OGV04 no such host, OGV05 no such
-- course, OGV06 not pending.

create table public.academy_live_classes (
  id text primary key
    constraint academy_live_classes_id_form check (id ~ '^lc-[0-9a-f]{12}$'),
  title text not null
    constraint academy_live_classes_title_length check (char_length(title) between 1 and 80),
  course_id uuid,
  host_account_id uuid
    references auth.users (id) on delete set null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  capacity smallint not null
    constraint academy_live_classes_capacity_range check (capacity between 2 and 50),
  state text not null default 'scheduled'
    constraint academy_live_classes_state_known check (state in ('scheduled', 'needs-release', 'cancelled')),
  released_by uuid
    references auth.users (id) on delete set null,
  released_at timestamptz,
  started_at timestamptz,
  ended_at timestamptz,
  peak_people smallint not null default 0
    constraint academy_live_classes_peak_range check (peak_people between 0 and 50),
  created_at timestamptz not null default now(),
  constraint academy_live_classes_duration check (
    ends_at > starts_at
      and extract(epoch from ends_at - starts_at) between 30 * 60 and 240 * 60
      and extract(epoch from ends_at - starts_at)::integer % (15 * 60) = 0
  )
);

comment on table public.academy_live_classes is
  'The Academia''s scheduled live classes (contracts/academy-live/v1). Written only by the academy_live_* functions.';

create index academy_live_classes_starts_at_idx on public.academy_live_classes (starts_at);
create index academy_live_classes_host_idx on public.academy_live_classes (host_account_id);

-- A class whose host's account was erased, and whose room never opened, is
-- cancelled: nobody is left to teach it.
create function public.academy_live_classes_cancel_hostless()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if new.host_account_id is null and old.host_account_id is not null and new.started_at is null then
    new.state := 'cancelled';
  end if;

  return new;
end;
$$;

create trigger academy_live_classes_cancel_hostless
  before update of host_account_id on public.academy_live_classes
  for each row execute function public.academy_live_classes_cancel_hostless();

create table public.academy_live_presence (
  id bigint generated always as identity primary key,
  class_id text not null
    references public.academy_live_classes (id) on delete cascade,
  account_id uuid not null
    references auth.users (id) on delete cascade,
  joined_at timestamptz not null,
  left_at timestamptz not null,
  opened_camera boolean not null default false,
  shared_screen boolean not null default false,
  constraint academy_live_presence_order check (left_at >= joined_at)
);

comment on table public.academy_live_presence is
  'One row per entry in a live class room: when, and whether the camera or the screen was on. Erased 120 days after the class ended.';

create index academy_live_presence_class_idx on public.academy_live_presence (class_id, account_id);
create index academy_live_presence_account_idx on public.academy_live_presence (account_id);

create table public.academy_live_reminders (
  class_id text not null
    references public.academy_live_classes (id) on delete cascade,
  account_id uuid not null
    references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (class_id, account_id)
);

comment on table public.academy_live_reminders is
  '«Lembrar»: the classes an account asked to be reminded of, inside the app only.';

create index academy_live_reminders_account_idx on public.academy_live_reminders (account_id);

create table public.academy_live_notify_next (
  account_id uuid primary key
    references auth.users (id) on delete cascade,
  since timestamptz not null default now()
);

comment on table public.academy_live_notify_next is
  '«Me avise da próxima»: the accounts waiting for the next class scheduled after since; the row goes once one shows.';

create table public.academy_live_budget (
  id smallint primary key default 1
    constraint academy_live_budget_one_row check (id = 1),
  person_hours integer not null default 720
    constraint academy_live_budget_range check (person_hours between 0 and 100000),
  updated_at timestamptz not null default now(),
  updated_by uuid
    references auth.users (id) on delete set null
);

comment on table public.academy_live_budget is
  'The monthly cap of the live classes, in person-hours (720 until the superadmin changes it). One row.';

insert into public.academy_live_budget (id, person_hours) values (1, 720);

alter table public.academy_live_classes enable row level security;
alter table public.academy_live_presence enable row level security;
alter table public.academy_live_reminders enable row level security;
alter table public.academy_live_notify_next enable row level security;
alter table public.academy_live_budget enable row level security;
revoke all on table public.academy_live_classes from public, anon, authenticated, service_role;
grant select on table public.academy_live_classes to service_role;
revoke all on table public.academy_live_presence from public, anon, authenticated, service_role;
grant select on table public.academy_live_presence to service_role;
revoke all on table public.academy_live_reminders from public, anon, authenticated, service_role;
grant select on table public.academy_live_reminders to service_role;
revoke all on table public.academy_live_notify_next from public, anon, authenticated, service_role;
grant select on table public.academy_live_notify_next to service_role;
revoke all on table public.academy_live_budget from public, anon, authenticated, service_role;
grant select on table public.academy_live_budget to service_role;

-- Whether p_user holds p_action on the catalogue target p_target.
create function public.academy_live_allows(p_user uuid, p_target text, p_action text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((public.access_decide(p_user, p_target, p_action) ->> 'allowed')::boolean, false);
$$;

-- OGA01 unless p_user holds p_action on p_target.
create function public.academy_live_require(p_user uuid, p_target text, p_action text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.academy_live_allows(p_user, p_target, p_action) then
    raise exception 'the account may not do this'
      using errcode = 'OGA01';
  end if;
end;
$$;

-- The first day of the month of p_at, counted in São Paulo.
create function public.academy_live_month_of(p_at timestamptz)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select date_trunc('month', p_at at time zone 'America/Sao_Paulo')::date;
$$;

-- When the class's room closes, or closed: when the host ended it, else 30
-- minutes after the planned end.
create function public.academy_live_closes_at(p_class public.academy_live_classes)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(least(p_class.ended_at, p_class.ends_at + interval '30 minutes'), p_class.ends_at + interval '30 minutes');
$$;

-- The person-hours measured in the class's room.
create function public.academy_live_presence_hours(p_class text)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(extract(epoch from p.left_at - p.joined_at)), 0) / 3600
  from public.academy_live_presence p
  where p.class_id = p_class;
$$;

-- The class's planned person-hours: capacity × duration.
create function public.academy_live_planned_hours(p_class public.academy_live_classes)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select p_class.capacity * extract(epoch from p_class.ends_at - p_class.starts_at) / 3600;
$$;

-- A month's person-hours (contract «The model», LiveMonth), with p_extra
-- added to the scheduled ones (the preview): used is the presence measured
-- in the month's classes whose room opened; scheduled the capacity ×
-- duration of the month's classes not pending or cancelled whose room has
-- not opened and whose window has not passed; free what is left of the cap.
create function public.academy_live_month_json(p_month date, p_extra numeric)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cap numeric := (select person_hours from public.academy_live_budget where id = 1);
  v_used numeric;
  v_scheduled numeric;
begin
  select coalesce(sum(public.academy_live_presence_hours(c.id)), 0) into v_used
  from public.academy_live_classes c
  where public.academy_live_month_of(c.starts_at) = p_month
    and c.started_at is not null;

  select coalesce(sum(public.academy_live_planned_hours(c)), 0) into v_scheduled
  from public.academy_live_classes c
  where public.academy_live_month_of(c.starts_at) = p_month
    and c.state = 'scheduled'
    and c.started_at is null
    and public.academy_live_closes_at(c) > now();

  v_scheduled := v_scheduled + p_extra;

  return jsonb_build_object(
    'month', to_char(p_month, 'YYYY-MM'),
    'cap', round(v_cap, 1),
    'used', round(v_used, 1),
    'scheduled', round(v_scheduled, 1),
    'free', round(greatest(0, v_cap - v_used - v_scheduled), 1)
  );
end;
$$;

-- The month's person-hours against the cap, as LiveMonth (the Academia
-- contract, section 5.3): the lock and «Gestão»'s meter read the same.
create function public.academy_month_person_hours(p_month date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select public.academy_live_month_json(date_trunc('month', p_month)::date, 0);
$$;

-- Whether the month of p_at has used its cap (readings chosen 6).
create function public.academy_live_month_spent(p_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (m ->> 'used')::numeric >= (m ->> 'cap')::numeric
  from (select public.academy_live_month_json(public.academy_live_month_of(p_at), 0) as m) x;
$$;

-- The class's status (contract «The model»): ended once its room closed,
-- open while it is, paused when it would open but its month used the cap
-- before it did, scheduled before its window.
create function public.academy_live_status(p_class public.academy_live_classes)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when public.academy_live_closes_at(p_class) <= now() then 'ended'
    when p_class.started_at is not null then 'open'
    when now() < p_class.starts_at - interval '15 minutes' then 'scheduled'
    when public.academy_live_month_spent(p_class.starts_at) then 'paused'
    else 'open'
  end;
$$;

-- The course's title, once the recorded courses' table exists (thread B);
-- null before, or for an unknown course.
create function public.academy_live_course_title(p_course uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_title text;
begin
  if p_course is null or to_regclass('public.academy_courses') is null then
    return null;
  end if;

  execute 'select title from public.academy_courses where id = $1' into v_title using p_course;

  return v_title;
end;
$$;

-- Whether p_user may teach (readings chosen 3): create-content on academia
-- and a nickname.
create function public.academy_live_may_teach(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.profiles p where p.user_id = p_user and p.nickname is not null)
    and public.academy_live_allows(p_user, 'academia', 'create-content');
$$;

-- A class as «Gestão» and the scheduling dialog read it (ManagedLiveClass).
create function public.academy_live_managed_json(p_class public.academy_live_classes, p_reader uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_class.id,
    'title', p_class.title,
    'startsAt', p_class.starts_at,
    'durationMinutes', (extract(epoch from p_class.ends_at - p_class.starts_at) / 60)::integer,
    'capacity', p_class.capacity,
    'host', jsonb_build_object('nickname', (select p.nickname from public.profiles p where p.user_id = p_class.host_account_id)),
    'course', case when public.academy_live_course_title(p_class.course_id) is null then null
      else jsonb_build_object('id', p_class.course_id, 'title', public.academy_live_course_title(p_class.course_id)) end,
    'status', public.academy_live_status(p_class),
    'release', case
      when p_class.state = 'needs-release' then 'pending'
      when p_class.released_at is not null then 'released'
      else 'free'
    end,
    'personHours', round(
      case when p_class.started_at is null then public.academy_live_planned_hours(p_class)
      else public.academy_live_presence_hours(p_class.id) end,
      1
    ),
    'canCancel', public.academy_live_closes_at(p_class) > now()
      and (p_class.host_account_id = p_reader or public.access_holds_admin(p_reader))
  );
$$;

-- GET /academy/live (the Academia contract, section 4.2), without the room's
-- people and sample, which only the room knows: now (the earliest opened
-- room the reader may join), upcoming (at most 10, not pending, cancelled,
-- paused or ended, by start), notifyNext and canSchedule. «Me avise da
-- próxima» turns itself off once a class scheduled after it shows in
-- upcoming (readings chosen 8). OGA01 without view on academia.
create function public.academy_live_summary(p_user uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now public.academy_live_classes;
  v_upcoming jsonb;
  v_since timestamptz;
begin
  perform public.academy_live_require(p_user, 'academia', 'view');

  if public.academy_live_allows(p_user, 'academia.aula-ao-vivo', 'view') then
    select c.* into v_now
    from public.academy_live_classes c
    where c.state = 'scheduled'
      and c.host_account_id is not null
      and public.academy_live_status(c) = 'open'
    order by coalesce(c.started_at, c.starts_at - interval '15 minutes'), c.starts_at, c.id
    limit 1;
  end if;

  select coalesce(jsonb_agg(u.item order by u.starts_at, u.id), '[]'::jsonb) into v_upcoming
  from (
    select c.id, c.starts_at, jsonb_build_object(
      'id', c.id,
      'title', c.title,
      'teacher', jsonb_build_object('nickname', (select p.nickname from public.profiles p where p.user_id = c.host_account_id)),
      'courseId', c.course_id,
      'startsAt', c.starts_at,
      'durationMinutes', (extract(epoch from c.ends_at - c.starts_at) / 60)::integer,
      'capacity', c.capacity,
      'reminded', exists (select 1 from public.academy_live_reminders r where r.class_id = c.id and r.account_id = p_user)
    ) as item
    from public.academy_live_classes c
    where c.state = 'scheduled'
      and c.host_account_id is not null
      and c.id is distinct from v_now.id
      and public.academy_live_status(c) in ('scheduled', 'open')
    order by c.starts_at, c.id
    limit 10
  ) u;

  select n.since into v_since from public.academy_live_notify_next n where n.account_id = p_user;

  if v_since is not null and exists (
    select 1 from public.academy_live_classes c
    where c.id in (select value ->> 'id' from jsonb_array_elements(v_upcoming))
      and c.created_at > v_since
  ) then
    delete from public.academy_live_notify_next where account_id = p_user;
    v_since := null;
  end if;

  return jsonb_build_object(
    'now', case when v_now.id is null then null else jsonb_build_object(
      'id', v_now.id,
      'title', v_now.title,
      'teacher', jsonb_build_object('nickname', (select p.nickname from public.profiles p where p.user_id = v_now.host_account_id)),
      'courseId', v_now.course_id,
      'startedAt', v_now.starts_at,
      'endsAt', v_now.ends_at,
      'capacity', v_now.capacity
    ) end,
    'upcoming', v_upcoming,
    'notifyNext', v_since is not null,
    'canSchedule', public.academy_live_allows(p_user, 'academia', 'create-content')
  );
end;
$$;

-- The class a member may see by id: scheduled (released or free), with a
-- host, and whose room has not closed; OGA02 otherwise.
create function public.academy_live_visible(p_class text)
returns public.academy_live_classes
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_class public.academy_live_classes;
begin
  select * into v_class from public.academy_live_classes where id = p_class;

  if not found or v_class.state <> 'scheduled' or v_class.host_account_id is null
    or public.academy_live_closes_at(v_class) <= now() then
    raise exception 'no such live class'
      using errcode = 'OGA02';
  end if;

  return v_class;
end;
$$;

-- PUT and DELETE /academy/live/{classId}/reminder («Lembrar»).
create function public.academy_live_set_reminder(p_user uuid, p_class text, p_on boolean)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.academy_live_require(p_user, 'academia', 'view');
  perform public.academy_live_visible(p_class);

  if p_on then
    insert into public.academy_live_reminders (class_id, account_id) values (p_class, p_user)
    on conflict (class_id, account_id) do nothing;
  else
    delete from public.academy_live_reminders where class_id = p_class and account_id = p_user;
  end if;

  return 1;
end;
$$;

-- PUT and DELETE /academy/live/notify-next («Me avise da próxima»).
create function public.academy_live_set_notify_next(p_user uuid, p_on boolean)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.academy_live_require(p_user, 'academia', 'view');

  if p_on then
    insert into public.academy_live_notify_next (account_id) values (p_user)
    on conflict (account_id) do nothing;
  else
    delete from public.academy_live_notify_next where account_id = p_user;
  end if;

  return 1;
end;
$$;

-- POST /academy/live/{classId}/ticket: what the room needs to seat the
-- reader (readings chosen 1, 3, 4 and 6). OGA01 without view on the page
-- academia.aula-ao-vivo, OGA02 for a class the reader may not see, OGD01
-- without a nickname, OGV01 outside the room's window, OGV02 when the room
-- has not opened and the month used its cap. The first admission inside the
-- window opens the room (started_at).
create function public.academy_live_admit(p_user uuid, p_class text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_class public.academy_live_classes;
  v_nickname text;
  v_admin boolean := public.access_holds_admin(p_user);
begin
  perform public.academy_live_require(p_user, 'academia.aula-ao-vivo', 'view');

  select * into v_class from public.academy_live_classes where id = p_class for update;

  if not found or v_class.state <> 'scheduled' or v_class.host_account_id is null then
    raise exception 'no such live class'
      using errcode = 'OGA02';
  end if;

  select p.nickname into v_nickname from public.profiles p where p.user_id = p_user;

  if v_nickname is null then
    raise exception 'a nickname is required'
      using errcode = 'OGD01';
  end if;

  if public.academy_live_closes_at(v_class) <= now() or now() < v_class.starts_at - interval '15 minutes' then
    raise exception 'the room is not open'
      using errcode = 'OGV01';
  end if;

  if v_class.started_at is null then
    if public.academy_live_month_spent(v_class.starts_at) then
      raise exception 'the month used its cap'
        using errcode = 'OGV02';
    end if;

    update public.academy_live_classes set started_at = now() where id = p_class
    returning * into v_class;
  end if;

  return jsonb_build_object(
    'classId', v_class.id,
    'title', v_class.title,
    'capacity', v_class.capacity,
    'nickname', v_nickname,
    'role', case
      when v_class.host_account_id = p_user then 'host'
      when v_admin or public.academy_live_allows(p_user, 'academia', 'moderate') then 'moderator'
      else 'member'
    end,
    'canEnd', v_class.host_account_id = p_user or v_admin,
    'openedAt', v_class.started_at,
    'closesAt', public.academy_live_closes_at(v_class)
  );
end;
$$;

-- OGA01 unless p_user may manage live classes: create-content on academia
-- (own classes) or admin (all).
create function public.academy_live_require_manager(p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.access_holds_admin(p_user) then
    perform public.academy_live_require(p_user, 'academia', 'create-content');
  end if;
end;
$$;

-- GET /academy/manage/live?month=: the month, its classes (an admin sees
-- all, a teacher their own), the hosts the reader may choose, the courses,
-- and whether the reader may release a class and choose another host.
create function public.academy_live_manage(p_user uuid, p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin boolean := public.access_holds_admin(p_user);
  v_month date := date_trunc('month', p_month)::date;
  v_courses jsonb := '[]'::jsonb;
begin
  perform public.academy_live_require_manager(p_user);

  if to_regclass('public.academy_courses') is not null then
    execute 'select coalesce(jsonb_agg(jsonb_build_object(''id'', id, ''title'', title) order by title, id), ''[]''::jsonb) from public.academy_courses'
      into v_courses;
  end if;

  return jsonb_build_object(
    'month', public.academy_live_month_json(v_month, 0),
    'classes', coalesce((
      select jsonb_agg(public.academy_live_managed_json(c, p_user) order by c.starts_at, c.id)
      from public.academy_live_classes c
      where public.academy_live_month_of(c.starts_at) = v_month
        and c.state <> 'cancelled'
        and c.host_account_id is not null
        and (v_admin or c.host_account_id = p_user)
    ), '[]'::jsonb),
    'hosts', coalesce((
      select jsonb_agg(jsonb_build_object('nickname', p.nickname) order by p.nickname)
      from public.profiles p
      where p.nickname is not null
        and (case when v_admin then public.academy_live_may_teach(p.user_id) else p.user_id = p_user end)
    ), '[]'::jsonb),
    'courses', v_courses,
    'canRelease', public.access_holds_superadmin(p_user),
    'canChooseHost', v_admin
  );
end;
$$;

-- Checks a class to schedule (POST /academy/live and its preview) and
-- answers its host's id: OGA01 without create-content (or for a teacher
-- naming another host), OGV04 for a nickname of nobody who may teach,
-- OGV05 for an unknown course, OGV03 for a start not in the future.
create function public.academy_live_check_new(
  p_user uuid,
  p_course uuid,
  p_host_nickname text,
  p_starts_at timestamptz
)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_host uuid;
begin
  perform public.academy_live_require(p_user, 'academia', 'create-content');

  select p.user_id into v_host from public.profiles p where p.nickname = p_host_nickname;

  if not public.access_holds_admin(p_user) and v_host is distinct from p_user then
    raise exception 'a teacher schedules as the host'
      using errcode = 'OGA01';
  end if;

  if v_host is null or not public.academy_live_may_teach(v_host) then
    raise exception 'no such host'
      using errcode = 'OGV04';
  end if;

  if p_course is not null and public.academy_live_course_title(p_course) is null then
    raise exception 'no such course'
      using errcode = 'OGV05';
  end if;

  if p_starts_at <= now() then
    raise exception 'a class starts in the future'
      using errcode = 'OGV03';
  end if;

  return v_host;
end;
$$;

-- POST /academy/live/preview: the class's person-hours and its month as it
-- would be with it, saving nothing; fits is false when it would be saved
-- pending (readings chosen 6).
create function public.academy_live_preview(
  p_user uuid,
  p_course uuid,
  p_host_nickname text,
  p_starts_at timestamptz,
  p_duration_minutes integer,
  p_capacity integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_hours numeric := p_capacity * p_duration_minutes / 60.0;
  v_before jsonb;
begin
  perform public.academy_live_check_new(p_user, p_course, p_host_nickname, p_starts_at);

  v_before := public.academy_live_month_json(public.academy_live_month_of(p_starts_at), 0);

  if (v_before ->> 'used')::numeric + (v_before ->> 'scheduled')::numeric + v_hours > (v_before ->> 'cap')::numeric then
    return jsonb_build_object('personHours', round(v_hours, 1), 'month', v_before, 'fits', false);
  end if;

  return jsonb_build_object(
    'personHours', round(v_hours, 1),
    'month', public.academy_live_month_json(public.academy_live_month_of(p_starts_at), v_hours),
    'fits', true
  );
end;
$$;

-- POST /academy/live: schedules the class, pending when it does not fit the
-- month's cap (readings chosen 6). The budget row is locked, so two
-- classes scheduled at once cannot both take the last free hours.
create function public.academy_live_schedule(
  p_user uuid,
  p_title text,
  p_course uuid,
  p_host_nickname text,
  p_starts_at timestamptz,
  p_duration_minutes integer,
  p_capacity integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_host uuid;
  v_month jsonb;
  v_class public.academy_live_classes;
  v_fits boolean;
begin
  v_host := public.academy_live_check_new(p_user, p_course, p_host_nickname, p_starts_at);

  perform 1 from public.academy_live_budget where id = 1 for update;

  v_month := public.academy_live_month_json(public.academy_live_month_of(p_starts_at), 0);
  v_fits := (v_month ->> 'used')::numeric + (v_month ->> 'scheduled')::numeric + p_capacity * p_duration_minutes / 60.0
    <= (v_month ->> 'cap')::numeric;

  insert into public.academy_live_classes (id, title, course_id, host_account_id, starts_at, ends_at, capacity, state)
  values (
    'lc-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
    p_title,
    p_course,
    v_host,
    p_starts_at,
    p_starts_at + make_interval(mins => p_duration_minutes),
    p_capacity,
    case when v_fits then 'scheduled' else 'needs-release' end
  )
  returning * into v_class;

  return jsonb_build_object(
    'class', public.academy_live_managed_json(v_class, p_user),
    'month', public.academy_live_month_json(public.academy_live_month_of(p_starts_at), 0)
  );
end;
$$;

-- DELETE /academy/live/{classId}: the host or an admin cancels a class whose
-- room has not closed; its hours are freed at once. OGA02 otherwise.
create function public.academy_live_cancel(p_user uuid, p_class text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_class public.academy_live_classes;
begin
  select * into v_class from public.academy_live_classes where id = p_class for update;

  if not found or v_class.state = 'cancelled' or public.academy_live_closes_at(v_class) <= now()
    or not (v_class.host_account_id = p_user or public.access_holds_admin(p_user)) then
    raise exception 'no such live class'
      using errcode = 'OGA02';
  end if;

  update public.academy_live_classes set state = 'cancelled' where id = p_class;

  return 1;
end;
$$;

-- POST /academy/live/{classId}/release: the superadmin lets a pending class
-- pass the cap. OGA01 for anyone else, OGA02 for no class (or a cancelled
-- one), OGV06 for a class that does not wait for a release.
create function public.academy_live_release(p_user uuid, p_class text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_class public.academy_live_classes;
begin
  if not public.access_holds_superadmin(p_user) then
    raise exception 'only the superadmin releases a class'
      using errcode = 'OGA01';
  end if;

  select * into v_class from public.academy_live_classes where id = p_class for update;

  if not found or v_class.state = 'cancelled' then
    raise exception 'no such live class'
      using errcode = 'OGA02';
  end if;

  if v_class.state <> 'needs-release' then
    raise exception 'the class does not wait for a release'
      using errcode = 'OGV06';
  end if;

  update public.academy_live_classes
  set state = 'scheduled', released_by = p_user, released_at = now()
  where id = p_class
  returning * into v_class;

  return jsonb_build_object(
    'class', public.academy_live_managed_json(v_class, p_user),
    'month', public.academy_live_month_json(public.academy_live_month_of(v_class.starts_at), 0)
  );
end;
$$;

-- PUT /academy/manage/live/cap: the superadmin sets the monthly cap; answers
-- the current month.
create function public.academy_live_set_cap(p_user uuid, p_person_hours integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not public.access_holds_superadmin(p_user) then
    raise exception 'only the superadmin changes the cap'
      using errcode = 'OGA01';
  end if;

  update public.academy_live_budget
  set person_hours = p_person_hours, updated_at = now(), updated_by = p_user
  where id = 1;

  return jsonb_build_object('month', public.academy_live_month_json(public.academy_live_month_of(now()), 0));
end;
$$;

-- The room, when a person leaves it: one presence row, and +5 XP once the
-- account's presence in the class sums 30 minutes (readings chosen 5 and
-- 7), through thread A's academy_award_xp, which awards once per class.
create function public.academy_live_record_presence(
  p_class text,
  p_user uuid,
  p_joined_at timestamptz,
  p_left_at timestamptz,
  p_opened_camera boolean,
  p_shared_screen boolean
)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.academy_live_classes where id = p_class)
    or not exists (select 1 from auth.users where id = p_user) then
    return 1;
  end if;

  insert into public.academy_live_presence (class_id, account_id, joined_at, left_at, opened_camera, shared_screen)
  values (p_class, p_user, p_joined_at, greatest(p_joined_at, p_left_at), p_opened_camera, p_shared_screen);

  if (
    select sum(extract(epoch from p.left_at - p.joined_at))
    from public.academy_live_presence p
    where p.class_id = p_class and p.account_id = p_user
  ) >= 30 * 60 then
    perform public.academy_award_xp(p_user, 'academy_live_presence', p_class);
  end if;

  return 1;
end;
$$;

-- The room, when its count of people rises past its peak.
create function public.academy_live_record_peak(p_class text, p_people integer)
returns integer
language sql
volatile
security definer
set search_path = ''
as $$
  update public.academy_live_classes
  set peak_people = least(50, greatest(peak_people, p_people))
  where id = p_class;

  select 1;
$$;

-- The room closed: the host ended the class, or its time ran out. It never
-- opens again.
create function public.academy_live_end(p_class text)
returns integer
language sql
volatile
security definer
set search_path = ''
as $$
  update public.academy_live_classes
  set ended_at = least(now(), ends_at + interval '30 minutes')
  where id = p_class and ended_at is null;

  select 1;
$$;

revoke all on function public.academy_live_classes_cancel_hostless() from public, anon, authenticated, service_role;
revoke all on function public.academy_live_allows(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_require(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_month_of(timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_closes_at(public.academy_live_classes) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_presence_hours(text) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_planned_hours(public.academy_live_classes) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_month_json(date, numeric) from public, anon, authenticated, service_role;
revoke all on function public.academy_month_person_hours(date) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_month_spent(timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_status(public.academy_live_classes) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_course_title(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_may_teach(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_managed_json(public.academy_live_classes, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_summary(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_visible(text) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_set_reminder(uuid, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_set_notify_next(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_admit(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_require_manager(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_manage(uuid, date) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_check_new(uuid, uuid, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_preview(uuid, uuid, text, timestamptz, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_schedule(uuid, text, uuid, text, timestamptz, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_cancel(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_release(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_set_cap(uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_record_presence(text, uuid, timestamptz, timestamptz, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_record_peak(text, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_live_end(text) from public, anon, authenticated, service_role;
grant execute on function public.academy_month_person_hours(date) to service_role;
grant execute on function public.academy_live_summary(uuid) to service_role;
grant execute on function public.academy_live_set_reminder(uuid, text, boolean) to service_role;
grant execute on function public.academy_live_set_notify_next(uuid, boolean) to service_role;
grant execute on function public.academy_live_admit(uuid, text) to service_role;
grant execute on function public.academy_live_manage(uuid, date) to service_role;
grant execute on function public.academy_live_preview(uuid, uuid, text, timestamptz, integer, integer) to service_role;
grant execute on function public.academy_live_schedule(uuid, text, uuid, text, timestamptz, integer, integer) to service_role;
grant execute on function public.academy_live_cancel(uuid, text) to service_role;
grant execute on function public.academy_live_release(uuid, text) to service_role;
grant execute on function public.academy_live_set_cap(uuid, integer) to service_role;
grant execute on function public.academy_live_record_presence(text, uuid, timestamptz, timestamptz, boolean, boolean) to service_role;
grant execute on function public.academy_live_record_peak(text, integer) to service_role;
grant execute on function public.academy_live_end(text) to service_role;

notify pgrst, 'reload schema';
