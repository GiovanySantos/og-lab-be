-- The Academia's recorded courses in «Dados» (academy metrics, 2026-12-31;
-- docs/decisions/2027-01-01-academy-live-metrics.md), read from the tables
-- of 20270101150600:
--
-- - health_academy_video(p_ceiling_bytes): the lesson videos' space against
--   the ceiling in force, for «Saúde» and «Gestão › Academia»'s meter.
-- - insights_academy_courses(p_days): courses, lessons, tracks and teachers
--   in the period, for «Insights». Aggregates only: nobody's progress is
--   listed, and teachers are named by @apelido alone.
--
-- Additive: two new functions, called by the service role only.

create function public.health_academy_video(p_ceiling_bytes bigint)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'usedBytes', public.academy_space_used(),
    'ceilingBytes', public.academy_ceiling(p_ceiling_bytes),
    'storedHours', (
      select coalesce(round((sum(v.duration_seconds) / 3600.0)::numeric, 1), 0)
      from public.academy_videos v
      where v.state = 'ready'
    ),
    'readyVideos', (select count(*) from public.academy_videos v where v.state = 'ready')
  );
$$;

comment on function public.health_academy_video(bigint) is
  'The lesson videos'' space: bytes taken, the ceiling in force under the Worker''s environment cap p_ceiling_bytes, the ready videos'' hours and count. «Saúde», data v1.';

create function public.insights_academy_courses(p_days integer)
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

  return (
    with courses as (
      select c.id, c.title, c.track_id, c.position, t.title as track_title, t.position as track_position
      from public.academy_courses c
      left join public.academy_tracks t on t.id = c.track_id
      where c.status = 'published'
    ),
    lessons as (
      select l.id, l.course_id, l.title,
        coalesce(l.duration_seconds, (select v.duration_seconds from public.academy_videos v where v.id = l.video_id)) as seconds
      from public.academy_lessons l
      join courses c on c.id = l.course_id
      where l.published_at is not null
    ),
    progress as (
      select p.user_id, p.lesson_id, l.course_id, p.started_at, p.furthest_seconds, p.completed_at, l.seconds
      from public.academy_lesson_progress p
      join lessons l on l.id = p.lesson_id
    ),
    course_starts as (
      select course_id, user_id
      from progress
      group by course_id, user_id
      having min(started_at) >= v_since
    ),
    course_rows as (
      select c.id, c.title, c.track_title, c.track_position, c.position,
        (select count(*) from course_starts s where s.course_id = c.id) as started,
        (
          select count(*)
          from course_starts s
          join public.academy_course_completions k on k.course_id = s.course_id and k.user_id = s.user_id
          where s.course_id = c.id
        ) as completed
      from courses c
    ),
    lesson_rows as (
      select l.title, c.title as course,
        count(*) as viewers,
        count(*) filter (where p.completed_at is not null) as completed,
        count(*) filter (where p.completed_at is null and (l.seconds is null or p.furthest_seconds < 0.25 * l.seconds)) as q1,
        count(*) filter (where p.completed_at is null and p.furthest_seconds >= 0.25 * l.seconds and p.furthest_seconds < 0.5 * l.seconds) as q2,
        count(*) filter (where p.completed_at is null and p.furthest_seconds >= 0.5 * l.seconds and p.furthest_seconds < 0.75 * l.seconds) as q3,
        count(*) filter (where p.completed_at is null and p.furthest_seconds >= 0.75 * l.seconds) as q4
      from public.academy_lesson_progress p
      join lessons l on l.id = p.lesson_id
      join courses c on c.id = l.course_id
      where p.started_at >= v_since
      group by l.id, l.title, c.title
    ),
    tracks as (
      select t.id, t.title, t.position, a.name as level
      from public.academy_tracks t
      left join public.access_levels a on a.id = t.level_id
      where t.status = 'published'
    ),
    track_starts as (
      select distinct c.track_id, p.user_id
      from progress p
      join courses c on c.id = p.course_id
      where c.track_id is not null and p.started_at >= v_since
    )
    select jsonb_build_object(
      'courses', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'title', r.title,
          'track', r.track_title,
          'started', r.started,
          'completed', r.completed,
          'completionRate', case when r.started = 0 then null else round(100.0 * r.completed / r.started)::integer end
        ) order by r.track_position nulls last, r.position, r.title), '[]'::jsonb)
        from course_rows r
      ),
      'lessons', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'title', r.title,
          'course', r.course,
          'viewers', r.viewers,
          'completedPercent', round(100.0 * r.completed / r.viewers)::integer,
          'stops', jsonb_build_array(r.q1, r.q2, r.q3, r.q4)
        ) order by r.viewers desc, r.course, r.title), '[]'::jsonb)
        from (select * from lesson_rows order by viewers desc, course, title limit 50) r
      ),
      'tracks', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'title', t.title,
          'level', t.level,
          'started', (select count(*) from track_starts s where s.track_id = t.id),
          'finished', (
            select count(*)
            from track_starts s
            where s.track_id = t.id
              and exists (select 1 from courses c where c.track_id = t.id)
              and not exists (
                select 1
                from courses c
                where c.track_id = t.id
                  and not exists (
                    select 1 from public.academy_course_completions k where k.course_id = c.id and k.user_id = s.user_id
                  )
              )
          )
        ) order by t.position, t.title), '[]'::jsonb)
        from tracks t
      ),
      'teachers', (
        select coalesce(jsonb_agg(jsonb_build_object('nickname', r.nickname, 'lessons', r.lessons)
          order by r.lessons desc, r.nickname nulls last), '[]'::jsonb)
        from (
          select p.nickname, count(*) as lessons
          from public.academy_lessons l
          left join public.profiles p on p.user_id = l.teacher_id
          where l.published_at >= v_since and l.published_at <= now()
          group by l.teacher_id, p.nickname
        ) r
      )
    )
  );
end;
$$;

comment on function public.insights_academy_courses(integer) is
  'The Academia''s recorded courses in the last p_days (7, 30 or 90): each published course''s starts and completions, the lessons opened with where people stopped, each published track''s starts and finishes, and the lessons each teacher published, by @apelido. «Insights», data v1.';

revoke all on function public.health_academy_video(bigint) from public, anon, authenticated, service_role;
revoke all on function public.insights_academy_courses(integer) from public, anon, authenticated, service_role;
grant execute on function public.health_academy_video(bigint) to service_role;
grant execute on function public.insights_academy_courses(integer) to service_role;

notify pgrst, 'reload schema';
