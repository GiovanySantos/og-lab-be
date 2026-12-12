-- The recorded courses of the Academia OG (og-lab-fe docs/specs/courses.md,
-- contracts/academy/v1; owner, 2026-12-12): courses, their cover photo,
-- their ordered lessons and each member's progress.
--
-- The backend reads and writes these tables only through the SECURITY
-- DEFINER functions below, under the service role; nobody else reaches them.
-- A member's function asks access_decide(user, 'academia', 'view') and finds
-- published courses only; a management function re-checks that the actor is
-- an active admin (access_require_admin), takes the course's row lock and
-- writes one audit row. Refusals: OGA01 forbidden, OGA02 not found, OGA05
-- stale, OGA06 invalid, OGC01 publishing a course with no lesson, OGC02
-- deleting the last lesson of a published course.

create table public.academy_courses (
  id uuid primary key default gen_random_uuid(),
  title text not null
    constraint academy_courses_title_length check (char_length(title) between 1 and 80),
  description text not null
    constraint academy_courses_description_length check (char_length(description) <= 240),
  status text not null default 'draft'
    constraint academy_courses_status_known check (status in ('draft', 'published')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.academy_courses is
  'The recorded courses. A draft is seen by admins only. Read by the backend under the service role; written only by the academy functions.';

alter table public.academy_courses enable row level security;
revoke all on table public.academy_courses from public, anon, authenticated, service_role;
grant select on table public.academy_courses to service_role;

-- The cover photo, already stripped of its metadata by the backend. In a
-- table of its own, so a course is read without its bytes.
create table public.academy_course_covers (
  course_id uuid primary key
    references public.academy_courses (id) on delete cascade,
  -- Changes with every new photo.
  version uuid not null default gen_random_uuid(),
  jpeg bytea not null
    constraint academy_course_covers_jpeg_size check (octet_length(jpeg) between 4 and 409600)
    constraint academy_course_covers_jpeg_start check (substring(jpeg from 1 for 2) = '\xffd8'::bytea)
);

comment on table public.academy_course_covers is
  'A course''s cover photo, a JPEG the backend stripped of its metadata. Read by the backend under the service role; written only by the academy functions.';

alter table public.academy_course_covers enable row level security;
revoke all on table public.academy_course_covers from public, anon, authenticated, service_role;
grant select on table public.academy_course_covers to service_role;

create table public.academy_lessons (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null
    references public.academy_courses (id) on delete cascade,
  -- The order inside the course; gaps are allowed, so a lesson's number is
  -- its place among the course's rows, never this value.
  position integer not null
    constraint academy_lessons_position_positive check (position > 0),
  title text not null
    constraint academy_lessons_title_length check (char_length(title) between 1 and 80),
  -- The Google Drive file's id alone: never a link.
  drive_file_id text not null
    constraint academy_lessons_drive_file_id_form check (drive_file_id ~ '^[A-Za-z0-9_-]{10,100}$'),
  video_name text not null
    constraint academy_lessons_video_name_length check (char_length(video_name) between 1 and 255),
  duration_seconds integer not null
    constraint academy_lessons_duration_range check (duration_seconds between 1 and 86400),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Deferrable, so one update may reorder every lesson of a course.
  constraint academy_lessons_position_unique unique (course_id, position) deferrable initially immediate
);

comment on table public.academy_lessons is
  'The lessons of each course, in order, each with one video kept in Google Drive. Read by the backend under the service role; written only by the academy functions.';

alter table public.academy_lessons enable row level security;
revoke all on table public.academy_lessons from public, anon, authenticated, service_role;
grant select on table public.academy_lessons to service_role;

-- One row per account and lesson the account opened. What was played is kept
-- only while the lesson is not completed by watching (privacy: milestones
-- only).
create table public.academy_lesson_progress (
  user_id uuid not null
    references auth.users (id) on delete cascade,
  lesson_id uuid not null
    references public.academy_lessons (id) on delete cascade,
  position_seconds integer not null default 0
    constraint academy_lesson_progress_position_range check (position_seconds between 0 and 86400),
  -- The stretches of the video already played, in tenths of a second.
  stretches nummultirange not null default '{}',
  -- How the lesson was completed; null while it is not. Never in an answer.
  completion text
    constraint academy_lesson_progress_completion_known check (completion in ('watched', 'manual')),
  completed_at timestamptz,
  -- The last report of seconds played, or when the lesson was first opened:
  -- the new seconds of the next report are limited by the time since it.
  counted_at timestamptz not null default now(),
  -- The last report or completion, which «Continue de onde parou» follows;
  -- null for a lesson only opened.
  reported_at timestamptz,
  primary key (user_id, lesson_id),
  constraint academy_lesson_progress_completed_together check ((completion is null) = (completed_at is null)),
  constraint academy_lesson_progress_watched_is_milestone check (
    completion is distinct from 'watched' or isempty(stretches)
  )
);

comment on table public.academy_lesson_progress is
  'Each member''s progress in each lesson opened. Read by the backend under the service role; written only by the academy functions.';

create index academy_lesson_progress_lesson_id_idx on public.academy_lesson_progress (lesson_id);

alter table public.academy_lesson_progress enable row level security;
revoke all on table public.academy_lesson_progress from public, anon, authenticated, service_role;
grant select on table public.academy_lesson_progress to service_role;

-- Members.

create function public.academy_require_view(p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (public.access_decide(p_user, 'academia', 'view') ->> 'allowed')::boolean then
    raise exception 'the account cannot see the Academia OG'
      using errcode = 'OGA01';
  end if;
end;
$$;

-- The lesson of a published course, or OGA02 (not-found). Every caller writes
-- the member's progress in it, so the row is held until they commit: a lesson
-- deleted or given another video at that moment is seen as it ends up, never
-- as a foreign key's failure or progress in the old video.
create function public.academy_find_published_lesson(p_lesson uuid)
returns public.academy_lessons
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_lesson public.academy_lessons;
begin
  select l.* into v_lesson
  from public.academy_lessons l
  join public.academy_courses c on c.id = l.course_id
  where l.id = p_lesson
    and c.status = 'published'
  for share of l;

  if not found then
    raise exception 'no such lesson'
      using errcode = 'OGA02';
  end if;

  return v_lesson;
end;
$$;

-- Each published course with the member's progress: 100 percent only when
-- every lesson is completed, and notStarted while no lesson was opened.
create function public.academy_course_summary_json(p_course public.academy_courses, p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_course.id,
    'title', p_course.title,
    'lessonCount', n.lessons,
    'completedLessonCount', n.completed,
    'progress', jsonb_build_object(
      'status', case
        when n.lessons > 0 and n.completed = n.lessons then 'completed'
        when n.opened = 0 then 'notStarted'
        else 'inProgress'
      end,
      'percent', case
        when n.lessons = 0 then 0
        when n.completed = n.lessons then 100
        else least(99, round(100.0 * n.completed / n.lessons))::integer
      end
    )
  )
  from (
    select count(*) as lessons, count(p.user_id) as opened, count(p.completion) as completed
    from public.academy_lessons l
    left join public.academy_lesson_progress p on p.lesson_id = l.id and p.user_id = p_user
    where l.course_id = p_course.id
  ) n;
$$;

-- What the member continues: the lesson last reported among the published
-- courses or, when it is completed, the next one of its course that is not.
create function public.academy_continue_json(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with latest as (
    select l.course_id, l.position
    from public.academy_lesson_progress p
    join public.academy_lessons l on l.id = p.lesson_id
    join public.academy_courses c on c.id = l.course_id
    where p.user_id = p_user
      and p.reported_at is not null
      and c.status = 'published'
    order by p.reported_at desc, l.position desc, l.id
    limit 1
  ),
  lessons as (
    select
      l.*,
      row_number() over (order by l.position) as number,
      count(*) over () as total
    from public.academy_lessons l
    where l.course_id = (select course_id from latest)
  )
  select jsonb_build_object(
    'courseId', c.id,
    'courseTitle', c.title,
    'lessonId', l.id,
    'lessonTitle', l.title,
    'lessonNumber', l.number,
    'lessonCount', l.total,
    'positionSeconds', coalesce(p.position_seconds, 0),
    'durationSeconds', l.duration_seconds
  )
  from lessons l
  join public.academy_courses c on c.id = l.course_id
  left join public.academy_lesson_progress p on p.lesson_id = l.id and p.user_id = p_user
  where l.position >= (select position from latest)
    and p.completion is null
  order by l.position
  limit 1;
$$;

create function public.academy_list_courses(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.academy_require_view(p_user);

  return jsonb_build_object(
    'courses', (
      select coalesce(
        jsonb_agg(public.academy_course_summary_json(c, p_user) order by c.created_at, c.id),
        '[]'::jsonb
      )
      from public.academy_courses c
      where c.status = 'published'
    ),
    'continue', public.academy_continue_json(p_user)
  );
end;
$$;

-- A draft raises OGA02 (not-found), for admins too.
create function public.academy_get_course(p_user uuid, p_course uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
begin
  perform public.academy_require_view(p_user);

  select * into v_course from public.academy_courses where id = p_course and status = 'published';

  if not found then
    raise exception 'no such course'
      using errcode = 'OGA02';
  end if;

  return public.academy_course_summary_json(v_course, p_user) || jsonb_build_object(
    'description', v_course.description,
    'coverVersion', (select version from public.academy_course_covers where course_id = p_course),
    'lessons', (
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id', l.id,
            'title', l.title,
            'durationSeconds', l.duration_seconds,
            'positionSeconds', coalesce(p.position_seconds, 0),
            'completed', p.completion is not null
          )
          order by l.position
        ),
        '[]'::jsonb
      )
      from public.academy_lessons l
      left join public.academy_lesson_progress p on p.lesson_id = l.id and p.user_id = p_user
      where l.course_id = p_course
    )
  );
end;
$$;

-- encode() breaks the Base64 into lines, which the contract does not allow.
create function public.academy_cover_json(p_course uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cover public.academy_course_covers;
begin
  select * into v_cover from public.academy_course_covers where course_id = p_course;

  if not found then
    raise exception 'no such cover'
      using errcode = 'OGA02';
  end if;

  return jsonb_build_object(
    'version', v_cover.version,
    'jpegBase64', translate(encode(v_cover.jpeg, 'base64'), E'\n', '')
  );
end;
$$;

create function public.academy_get_cover(p_user uuid, p_course uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.academy_require_view(p_user);

  if not exists (select 1 from public.academy_courses where id = p_course and status = 'published') then
    raise exception 'no such course'
      using errcode = 'OGA02';
  end if;

  return public.academy_cover_json(p_course);
end;
$$;

-- POST /academy/lessons/{id}/playback: the member opens the lesson, which
-- marks its course as started and records one view. Opening it again keeps
-- the progress, and the time the next report is measured from.
create function public.academy_open_lesson(p_user uuid, p_lesson uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.academy_require_view(p_user);
  perform public.academy_find_published_lesson(p_lesson);

  insert into public.academy_lesson_progress (user_id, lesson_id)
  values (p_user, p_lesson)
  on conflict (user_id, lesson_id) do nothing;

  perform public.content_view_record(p_user, 'lesson', p_lesson::text, null);

  return 1;
end;
$$;

-- GET /academy/lessons/{id}/video: every check of one piece, in one read,
-- since the request carries no access token. What it answers is the outcome
-- and, only when it is open, the file's id.
create function public.academy_video_access(p_user uuid, p_session uuid, p_lesson uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_context jsonb := public.access_context(p_user, p_session);
  v_file text;
begin
  if not (v_context ->> 'open')::boolean then
    return jsonb_build_object('outcome', 'unauthorized');
  end if;

  if (v_context ->> 'mustChangePassword')::boolean then
    return jsonb_build_object('outcome', 'password-change-required');
  end if;

  if not (public.access_decide(p_user, 'academia', 'view') ->> 'allowed')::boolean then
    return jsonb_build_object('outcome', 'forbidden');
  end if;

  select l.drive_file_id into v_file
  from public.academy_lessons l
  join public.academy_courses c on c.id = l.course_id
  where l.id = p_lesson
    and c.status = 'published';

  if not found then
    return jsonb_build_object('outcome', 'not-found');
  end if;

  return jsonb_build_object('outcome', 'open', 'fileId', v_file);
end;
$$;

create function public.academy_stretches_seconds(p_stretches nummultirange)
returns numeric
language sql
immutable
security definer
set search_path = ''
as $$
  select coalesce(sum(upper(r) - lower(r)), 0) from unnest(p_stretches) as r;
$$;

-- The member's row of a lesson, locked, created when it was never opened.
create function public.academy_lock_progress(p_user uuid, p_lesson uuid)
returns public.academy_lesson_progress
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_progress public.academy_lesson_progress;
begin
  insert into public.academy_lesson_progress (user_id, lesson_id)
  values (p_user, p_lesson)
  on conflict (user_id, lesson_id) do nothing;

  select * into v_progress
  from public.academy_lesson_progress
  where user_id = p_user and lesson_id = p_lesson
  for update;

  return v_progress;
end;
$$;

-- PUT /academy/lessons/{id}/progress. p_stretches is a list of at most 50
-- {from, to}, in seconds. They are cut to the lesson's length and joined to
-- the ones before; the seconds new to the member count only up to twice the
-- time since the last report plus 30, the first ones of the video first; and
-- at most 200 stretches are kept, the longest ones. From 90 percent of the
-- lesson on it is completed as watched, and its stretches are dropped.
create function public.academy_report_progress(p_user uuid, p_lesson uuid, p_position numeric, p_stretches jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_lesson public.academy_lessons;
  v_progress public.academy_lesson_progress;
  v_new nummultirange;
  v_budget numeric;
  v_piece numrange;
  v_position integer;
begin
  perform public.academy_require_view(p_user);

  if p_position is null or p_position not between 0 and 86400
    or p_stretches is null or jsonb_typeof(p_stretches) <> 'array' or jsonb_array_length(p_stretches) > 50 then
    raise exception 'the progress is invalid'
      using errcode = 'OGA06';
  end if;

  v_lesson := public.academy_find_published_lesson(p_lesson);
  v_progress := public.academy_lock_progress(p_user, p_lesson);
  v_position := least(round(p_position)::integer, v_lesson.duration_seconds);

  if v_progress.completion is distinct from 'watched' then
    select coalesce(range_agg(numrange(round(s.start, 1), round(s.finish, 1))), '{}'::nummultirange)
    into v_new
    from (
      select (x ->> 'from')::numeric as start, least((x ->> 'to')::numeric, v_lesson.duration_seconds) as finish
      from jsonb_array_elements(p_stretches) as x
    ) s
    where s.start >= 0 and round(s.start, 1) < round(s.finish, 1);

    v_new := v_new - v_progress.stretches;
    v_budget := round(2 * extract(epoch from clock_timestamp() - v_progress.counted_at) + 30, 1);

    for v_piece in select r from unnest(v_new) as r order by lower(r) loop
      exit when v_budget <= 0;
      v_progress.stretches := v_progress.stretches
        + nummultirange(numrange(lower(v_piece), least(upper(v_piece), lower(v_piece) + v_budget)));
      v_budget := v_budget - (upper(v_piece) - lower(v_piece));
    end loop;

    if public.academy_stretches_seconds(v_progress.stretches) >= 0.9 * v_lesson.duration_seconds then
      v_progress.completion := 'watched';
      v_progress.completed_at := coalesce(v_progress.completed_at, now());
      v_progress.stretches := '{}';

      perform public.content_view_record(p_user, 'lesson', p_lesson::text, 100::smallint);
    else
      select coalesce(range_agg(k.r), '{}'::nummultirange)
      into v_progress.stretches
      from (
        select r from unnest(v_progress.stretches) as r
        order by upper(r) - lower(r) desc, lower(r)
        limit 200
      ) k;
    end if;
  end if;

  update public.academy_lesson_progress
  set position_seconds = v_position,
      stretches = v_progress.stretches,
      completion = v_progress.completion,
      completed_at = v_progress.completed_at,
      counted_at = clock_timestamp(),
      reported_at = clock_timestamp()
  where user_id = p_user and lesson_id = p_lesson;

  return jsonb_build_object('positionSeconds', v_position, 'completed', v_progress.completion is not null);
end;
$$;

-- PUT /academy/lessons/{id}/completion: «Concluir aula», which never turns a
-- watched lesson into a manual one, and undoing it, which forgets what was
-- watched and keeps the position.
create function public.academy_set_completion(p_user uuid, p_lesson uuid, p_completed boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_progress public.academy_lesson_progress;
begin
  perform public.academy_require_view(p_user);
  perform public.academy_find_published_lesson(p_lesson);
  v_progress := public.academy_lock_progress(p_user, p_lesson);

  update public.academy_lesson_progress
  set completion = case when p_completed then coalesce(completion, 'manual') end,
      completed_at = case when p_completed then coalesce(completed_at, now()) end,
      stretches = case when p_completed then stretches else '{}' end,
      reported_at = clock_timestamp()
  where user_id = p_user and lesson_id = p_lesson;

  return jsonb_build_object('positionSeconds', v_progress.position_seconds, 'completed', p_completed);
end;
$$;

-- Management.

create function public.academy_admin_course_json(p_course uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', c.id,
    'title', c.title,
    'description', c.description,
    'status', c.status,
    'coverVersion', (select v.version from public.academy_course_covers v where v.course_id = c.id),
    'lessons', (
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id', l.id,
            'title', l.title,
            'durationSeconds', l.duration_seconds,
            'videoName', l.video_name,
            'fileId', l.drive_file_id
          )
          order by l.position
        ),
        '[]'::jsonb
      )
      from public.academy_lessons l
      where l.course_id = c.id
    )
  )
  from public.academy_courses c
  where c.id = p_course;
$$;

-- The course, its row locked, so no two management writes of it cross; or
-- OGA02 (not-found).
create function public.academy_lock_course(p_course uuid)
returns public.academy_courses
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
begin
  select * into v_course from public.academy_courses where id = p_course for update;

  if not found then
    raise exception 'no such course'
      using errcode = 'OGA02';
  end if;

  return v_course;
end;
$$;

-- The course of a lesson, locked, or OGA02 when the lesson is gone, also
-- when it went while this waited for the lock.
create function public.academy_lock_course_of_lesson(p_lesson uuid)
returns public.academy_courses
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
begin
  v_course := public.academy_lock_course((select course_id from public.academy_lessons where id = p_lesson));

  if not exists (select 1 from public.academy_lessons where id = p_lesson) then
    raise exception 'no such lesson'
      using errcode = 'OGA02';
  end if;

  return v_course;
end;
$$;

-- Stores the course's cover, or removes it when p_jpeg_base64 is null.
create function public.academy_write_cover(p_course uuid, p_jpeg_base64 text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  delete from public.academy_course_covers where course_id = p_course;

  if p_jpeg_base64 is not null then
    insert into public.academy_course_covers (course_id, jpeg) values (p_course, decode(p_jpeg_base64, 'base64'));
  end if;
end;
$$;

create function public.academy_audit(p_actor uuid, p_action text, p_details jsonb)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.access_audit_log (actor_id, action, details) values (p_actor, p_action, p_details);
$$;

create function public.academy_admin_list_courses(p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  return jsonb_build_object(
    'courses', (
      select coalesce(jsonb_agg(public.academy_admin_course_json(c.id) order by c.created_at, c.id), '[]'::jsonb)
      from public.academy_courses c
    )
  );
end;
$$;

create function public.academy_admin_get_cover(p_actor uuid, p_course uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  return public.academy_cover_json(p_course);
end;
$$;

create function public.academy_admin_create_course(
  p_actor uuid,
  p_title text,
  p_description text,
  p_cover_base64 text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course uuid;
begin
  perform public.access_require_admin(p_actor);

  insert into public.academy_courses (title, description, created_at)
  values (p_title, p_description, clock_timestamp())
  returning id into v_course;

  perform public.academy_write_cover(v_course, p_cover_base64);
  perform public.academy_audit(
    p_actor, 'course_created', jsonb_build_object('courseId', v_course, 'title', p_title, 'cover', p_cover_base64 is not null)
  );

  return public.academy_admin_course_json(v_course);
end;
$$;

-- The cover changes only with p_change_cover, to a new photo or to none. The
-- same title and description with the cover left alone change nothing and
-- write no audit row.
create function public.academy_admin_update_course(
  p_actor uuid,
  p_course uuid,
  p_title text,
  p_description text,
  p_change_cover boolean,
  p_cover_base64 text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
begin
  perform public.access_require_admin(p_actor);
  v_course := public.academy_lock_course(p_course);

  if v_course.title <> p_title or v_course.description <> p_description or p_change_cover then
    update public.academy_courses
    set title = p_title, description = p_description, updated_at = now()
    where id = p_course;

    if p_change_cover then
      perform public.academy_write_cover(p_course, p_cover_base64);
    end if;

    perform public.academy_audit(
      p_actor, 'course_edited', jsonb_build_object('courseId', p_course, 'title', p_title, 'coverChanged', p_change_cover)
    );
  end if;

  return public.academy_admin_course_json(p_course);
end;
$$;

-- Its cover, its lessons and everyone's progress in them go with it.
create function public.academy_admin_delete_course(p_actor uuid, p_course uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
begin
  perform public.access_require_admin(p_actor);
  v_course := public.academy_lock_course(p_course);

  delete from public.academy_courses where id = p_course;

  perform public.academy_audit(
    p_actor, 'course_deleted', jsonb_build_object('courseId', p_course, 'title', v_course.title)
  );

  return 1;
end;
$$;

create function public.academy_admin_set_course_status(p_actor uuid, p_course uuid, p_status text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
begin
  perform public.access_require_admin(p_actor);
  v_course := public.academy_lock_course(p_course);

  if p_status = 'published' and not exists (select 1 from public.academy_lessons where course_id = p_course) then
    raise exception 'the course has no lesson'
      using errcode = 'OGC01';
  end if;

  if v_course.status <> p_status then
    update public.academy_courses set status = p_status, updated_at = now() where id = p_course;

    perform public.academy_audit(
      p_actor,
      case p_status when 'published' then 'course_published' else 'course_unpublished' end,
      jsonb_build_object('courseId', p_course, 'title', v_course.title)
    );
  end if;

  return public.academy_admin_course_json(p_course);
end;
$$;

-- After the course's last lesson. A course holds at most 200, what one
-- reordering may name.
create function public.academy_admin_add_lesson(
  p_actor uuid,
  p_course uuid,
  p_title text,
  p_file_id text,
  p_video_name text,
  p_duration_seconds integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_lesson uuid;
begin
  perform public.access_require_admin(p_actor);
  perform public.academy_lock_course(p_course);

  if (select count(*) from public.academy_lessons where course_id = p_course) >= 200 then
    raise exception 'the course is full'
      using errcode = 'OGA06';
  end if;

  insert into public.academy_lessons (course_id, position, title, drive_file_id, video_name, duration_seconds)
  values (
    p_course,
    (select coalesce(max(position), 0) + 1 from public.academy_lessons where course_id = p_course),
    p_title,
    p_file_id,
    p_video_name,
    p_duration_seconds
  )
  returning id into v_lesson;

  perform public.academy_audit(
    p_actor, 'course_lesson_added', jsonb_build_object('courseId', p_course, 'lessonId', v_lesson, 'title', p_title)
  );

  return public.academy_admin_course_json(p_course);
end;
$$;

-- A new file keeps everyone's progress, cut to the new length. The audit row
-- says that the video changed, never which file it is.
create function public.academy_admin_update_lesson(
  p_actor uuid,
  p_lesson uuid,
  p_title text,
  p_file_id text,
  p_video_name text,
  p_duration_seconds integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
  v_lesson public.academy_lessons;
begin
  perform public.access_require_admin(p_actor);
  v_course := public.academy_lock_course_of_lesson(p_lesson);

  select * into v_lesson from public.academy_lessons where id = p_lesson;

  if (v_lesson.title, v_lesson.drive_file_id, v_lesson.video_name, v_lesson.duration_seconds)
    is distinct from (p_title, p_file_id, p_video_name, p_duration_seconds) then
    update public.academy_lessons
    set title = p_title,
        drive_file_id = p_file_id,
        video_name = p_video_name,
        duration_seconds = p_duration_seconds,
        updated_at = now()
    where id = p_lesson;

    if p_duration_seconds < v_lesson.duration_seconds then
      update public.academy_lesson_progress
      set position_seconds = least(position_seconds, p_duration_seconds),
          stretches = stretches * nummultirange(numrange(0, p_duration_seconds))
      where lesson_id = p_lesson;
    end if;

    perform public.academy_audit(
      p_actor,
      'course_lesson_edited',
      jsonb_build_object(
        'courseId', v_course.id,
        'lessonId', p_lesson,
        'title', p_title,
        'videoChanged', v_lesson.drive_file_id <> p_file_id
      )
    );
  end if;

  return public.academy_admin_course_json(v_course.id);
end;
$$;

-- The last lesson of a published course stays (OGC02): the course goes back
-- to draft first.
create function public.academy_admin_delete_lesson(p_actor uuid, p_lesson uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
  v_title text;
begin
  perform public.access_require_admin(p_actor);
  v_course := public.academy_lock_course_of_lesson(p_lesson);

  if v_course.status = 'published'
    and (select count(*) from public.academy_lessons where course_id = v_course.id) = 1 then
    raise exception 'a published course keeps one lesson'
      using errcode = 'OGC02';
  end if;

  delete from public.academy_lessons where id = p_lesson returning title into v_title;

  perform public.academy_audit(
    p_actor,
    'course_lesson_deleted',
    jsonb_build_object('courseId', v_course.id, 'lessonId', p_lesson, 'title', v_title)
  );

  return public.academy_admin_course_json(v_course.id);
end;
$$;

-- p_lessons is the whole course in its new order; anything else raises OGA05
-- (stale). The order it already has changes nothing and writes no audit row.
create function public.academy_admin_reorder_lessons(p_actor uuid, p_course uuid, p_lessons uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
  v_current uuid[];
begin
  perform public.access_require_admin(p_actor);
  v_course := public.academy_lock_course(p_course);

  select coalesce(array_agg(id order by position), '{}') into v_current
  from public.academy_lessons
  where course_id = p_course;

  if array(select x from unnest(v_current) as x order by x)
    is distinct from array(select x from unnest(p_lessons) as x order by x) then
    raise exception 'the lessons changed since they were read'
      using errcode = 'OGA05';
  end if;

  if v_current <> p_lessons then
    update public.academy_lessons l
    set position = o.position, updated_at = now()
    from unnest(p_lessons) with ordinality as o(id, position)
    where l.id = o.id;

    perform public.academy_audit(
      p_actor, 'course_lessons_reordered', jsonb_build_object('courseId', p_course, 'title', v_course.title)
    );
  end if;

  return public.academy_admin_course_json(p_course);
end;
$$;

revoke all on function public.academy_require_view(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_find_published_lesson(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_course_summary_json(public.academy_courses, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_continue_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_cover_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_stretches_seconds(nummultirange) from public, anon, authenticated, service_role;
revoke all on function public.academy_lock_progress(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_course_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_lock_course(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_lock_course_of_lesson(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_write_cover(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_audit(uuid, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_list_courses(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_get_course(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_get_cover(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_open_lesson(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_video_access(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_report_progress(uuid, uuid, numeric, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_set_completion(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_list_courses(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_get_cover(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_create_course(uuid, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_update_course(uuid, uuid, text, text, boolean, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_delete_course(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_set_course_status(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_add_lesson(uuid, uuid, text, text, text, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_update_lesson(uuid, uuid, text, text, text, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_delete_lesson(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_reorder_lessons(uuid, uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.academy_list_courses(uuid) to service_role;
grant execute on function public.academy_get_course(uuid, uuid) to service_role;
grant execute on function public.academy_get_cover(uuid, uuid) to service_role;
grant execute on function public.academy_open_lesson(uuid, uuid) to service_role;
grant execute on function public.academy_video_access(uuid, uuid, uuid) to service_role;
grant execute on function public.academy_report_progress(uuid, uuid, numeric, jsonb) to service_role;
grant execute on function public.academy_set_completion(uuid, uuid, boolean) to service_role;
grant execute on function public.academy_admin_list_courses(uuid) to service_role;
grant execute on function public.academy_admin_get_cover(uuid, uuid) to service_role;
grant execute on function public.academy_admin_create_course(uuid, text, text, text) to service_role;
grant execute on function public.academy_admin_update_course(uuid, uuid, text, text, boolean, text) to service_role;
grant execute on function public.academy_admin_delete_course(uuid, uuid) to service_role;
grant execute on function public.academy_admin_set_course_status(uuid, uuid, text) to service_role;
grant execute on function public.academy_admin_add_lesson(uuid, uuid, text, text, text, integer) to service_role;
grant execute on function public.academy_admin_update_lesson(uuid, uuid, text, text, text, integer) to service_role;
grant execute on function public.academy_admin_delete_lesson(uuid, uuid) to service_role;
grant execute on function public.academy_admin_reorder_lessons(uuid, uuid, uuid[]) to service_role;

notify pgrst, 'reload schema';
