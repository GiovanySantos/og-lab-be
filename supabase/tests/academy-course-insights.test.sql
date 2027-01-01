-- The Academia's recorded courses in «Dados» (20270101160000): the video
-- space for «Saúde», and the courses, lessons, tracks and teachers for
-- «Insights», with the period check. Everything rolls back. Runs with
-- `supabase test db`.

begin;

select plan(8);

delete from public.academy_videos;
delete from public.academy_courses;
delete from public.academy_tracks;

create function pg_temp.make_user(p_id uuid, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_id::text || '@example.com', '{"provider":"email"}'::jsonb, now(), now(), now());
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

create function pg_temp.progress(p_user uuid, p_lesson uuid, p_days_ago integer, p_furthest integer, p_completed boolean)
returns void
language sql
as $$
  insert into public.academy_lesson_progress (user_id, lesson_id, started_at, furthest_seconds, completed_at, completion)
  values (p_user, p_lesson, now() - make_interval(days => p_days_ago), p_furthest,
    case when p_completed then now() - make_interval(days => p_days_ago) + interval '1 hour' end,
    case when p_completed then 'watched' end);
$$;

-- Ana and Leo teach; five people study.
select pg_temp.make_user('ac000000-0000-4000-8000-000000000001', 'prof_ana');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000002', 'mestre_leo');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000011', 'aluna_um');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000012', 'aluna_dois');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000013', 'aluna_tres');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000014', 'aluna_quatro');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000015', 'aluna_cinco');

-- One published track from Aluno, and a draft one left out.
insert into public.academy_tracks (id, title, level_id, position, status, published_at) values
  ('ac100000-0000-4000-8000-000000000001', 'Fundamentos', 'aluno', 1, 'published', now() - interval '60 days'),
  ('ac100000-0000-4000-8000-000000000002', 'Em preparo', null, 2, 'draft', null);

-- «Solo vivo» (published, in the track), «Rascunho» (draft, in the track) and
-- «Avulso» (published, no track, no lesson published yet).
insert into public.academy_courses (id, track_id, position, title, status, published_at) values
  ('ac200000-0000-4000-8000-000000000001', 'ac100000-0000-4000-8000-000000000001', 1, 'Solo vivo', 'published', now() - interval '60 days'),
  ('ac200000-0000-4000-8000-000000000002', 'ac100000-0000-4000-8000-000000000001', 2, 'Rascunho', 'draft', null),
  ('ac200000-0000-4000-8000-000000000003', null, 1, 'Avulso', 'published', now() - interval '60 days');
insert into public.academy_modules (id, course_id, position, title) values
  ('ac300000-0000-4000-8000-000000000001', 'ac200000-0000-4000-8000-000000000001', 1, 'Base'),
  ('ac300000-0000-4000-8000-000000000003', 'ac200000-0000-4000-8000-000000000003', 1, 'Base');
-- «Preparo» published three days ago by Ana, «Rega» forty days ago by Leo,
-- «Clima» not published.
insert into public.academy_lessons (id, module_id, course_id, position, title, duration_seconds, teacher_id, published_at) values
  ('ac400000-0000-4000-8000-000000000001', 'ac300000-0000-4000-8000-000000000001', 'ac200000-0000-4000-8000-000000000001', 1, 'Preparo', 100,
    'ac000000-0000-4000-8000-000000000001', now() - interval '3 days'),
  ('ac400000-0000-4000-8000-000000000002', 'ac300000-0000-4000-8000-000000000001', 'ac200000-0000-4000-8000-000000000001', 2, 'Rega', 100,
    'ac000000-0000-4000-8000-000000000002', now() - interval '40 days'),
  ('ac400000-0000-4000-8000-000000000003', 'ac300000-0000-4000-8000-000000000003', 'ac200000-0000-4000-8000-000000000003', 1, 'Clima', null,
    'ac000000-0000-4000-8000-000000000001', null);

-- Two days ago: the first person finished both lessons and the course; the
-- others stopped in the first, second and last quarter of «Preparo». Fifty
-- days ago the fifth stopped in its third quarter.
select pg_temp.progress('ac000000-0000-4000-8000-000000000011', 'ac400000-0000-4000-8000-000000000001', 2, 95, true);
select pg_temp.progress('ac000000-0000-4000-8000-000000000011', 'ac400000-0000-4000-8000-000000000002', 2, 92, true);
insert into public.academy_course_completions (user_id, course_id)
  values ('ac000000-0000-4000-8000-000000000011', 'ac200000-0000-4000-8000-000000000001');
select pg_temp.progress('ac000000-0000-4000-8000-000000000012', 'ac400000-0000-4000-8000-000000000001', 2, 10, false);
select pg_temp.progress('ac000000-0000-4000-8000-000000000013', 'ac400000-0000-4000-8000-000000000001', 2, 30, false);
select pg_temp.progress('ac000000-0000-4000-8000-000000000014', 'ac400000-0000-4000-8000-000000000001', 2, 80, false);
select pg_temp.progress('ac000000-0000-4000-8000-000000000015', 'ac400000-0000-4000-8000-000000000001', 50, 60, false);

select is(
  public.insights_academy_courses(30),
  jsonb_build_object(
    'courses', jsonb_build_array(
      jsonb_build_object('title', 'Solo vivo', 'track', 'Fundamentos', 'started', 4, 'completed', 1, 'completionRate', 25),
      jsonb_build_object('title', 'Avulso', 'track', null, 'started', 0, 'completed', 0, 'completionRate', null)
    ),
    'lessons', jsonb_build_array(
      jsonb_build_object('title', 'Preparo', 'course', 'Solo vivo', 'viewers', 4, 'completedPercent', 25, 'stops', jsonb_build_array(1, 1, 0, 1)),
      jsonb_build_object('title', 'Rega', 'course', 'Solo vivo', 'viewers', 1, 'completedPercent', 100, 'stops', jsonb_build_array(0, 0, 0, 0))
    ),
    'tracks', jsonb_build_array(
      jsonb_build_object('title', 'Fundamentos', 'level', 'Aluno', 'started', 4, 'finished', 1)
    ),
    'teachers', jsonb_build_array(jsonb_build_object('nickname', 'prof_ana', 'lessons', 1))
  ),
  'counts in 30 days the published courses'' starts and completions, the lessons'' stops by quarter, the track and the teachers'
);

select is(
  public.insights_academy_courses(90) -> 'courses' -> 0,
  jsonb_build_object('title', 'Solo vivo', 'track', 'Fundamentos', 'started', 5, 'completed', 1, 'completionRate', 20),
  'over 90 days it adds the older start'
);

select is(
  public.insights_academy_courses(90) -> 'lessons' -> 0 -> 'stops',
  jsonb_build_array(1, 1, 1, 1),
  'over 90 days the older stop falls in the third quarter'
);

select is(
  public.insights_academy_courses(90) -> 'teachers',
  jsonb_build_array(
    jsonb_build_object('nickname', 'mestre_leo', 'lessons', 1),
    jsonb_build_object('nickname', 'prof_ana', 'lessons', 1)
  ),
  'over 90 days it names each teacher by @apelido'
);

delete from public.academy_lesson_progress;
delete from public.academy_course_completions;
select is(
  public.insights_academy_courses(7) -> 'lessons',
  '[]'::jsonb,
  'lists no lesson nobody opened'
);

select throws_ok(
  $$ select public.insights_academy_courses(14) $$,
  '22023', null,
  'refuses a period off the list'
);

-- A ready video of 90 minutes and one still uploading hold the space; a
-- removed one does not.
insert into public.academy_videos (id, object_key, size_bytes, reserved_bytes, duration_seconds, width, height, state, part_size, part_count, ready_at, deleted_at) values
  ('ac500000-0000-4000-8000-000000000001', 'vid/ac500000-0000-4000-8000-000000000001', 1000, 1200, 5400, 1280, 720, 'ready', 5242880, 1, now(), null),
  ('ac500000-0000-4000-8000-000000000002', 'vid/ac500000-0000-4000-8000-000000000002', null, 500, 600, 1280, 720, 'uploading', 5242880, 1, null, null),
  ('ac500000-0000-4000-8000-000000000003', 'vid/ac500000-0000-4000-8000-000000000003', 700, 700, 600, 1280, 720, 'deleted', 5242880, 1, now(), now());

select is(
  public.health_academy_video(314572800),
  jsonb_build_object('usedBytes', 1500, 'ceilingBytes', 314572800, 'storedHours', 1.5, 'readyVideos', 1),
  'reads the space taken, the environment cap under the ceiling, and the ready videos'' hours'
);

select is(
  public.health_academy_video(null) -> 'ceilingBytes',
  '6442450944'::jsonb,
  'without an environment cap the ceiling is the table''s'
);

select * from finish();
rollback;
