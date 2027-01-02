-- The recorded courses of the Academia OG (20270101150600 to
-- 20270101150800; build spec, sections 1 and 2): tracks, courses, modules
-- and lessons managed by the admins with their versions; the Mestre's video
-- request, its approval, the upload and its checks; the limits and the
-- space; what a member sees (audience, track lock by level, modules in
-- order, ready videos only); progress, 90 % and «Concluir aula», the XP
-- given once; the cron listings; the covers; the export. Ported in part from
-- PR #46's academy-courses.test.sql. Everything rolls back. Runs with
-- `supabase test db`.

begin;

select plan(192);

create function pg_temp.make_user(p_id uuid, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_id::text || '@example.com', '{"provider":"email"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

-- Ana: admin. Mestre Leo (role Mestre). Bia: a Novato member. Caio: a
-- Grower member on advanced. Duda: Mestre too, but teaches no course.
select pg_temp.make_user('ac000000-0000-4000-8000-000000000001', 'ana_ac');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000002', 'mestre_leo');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000003', 'bia_ac');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000004', 'caio_ac');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000005', 'duda_ac');

insert into public.user_roles (user_id, role_id) values
  ('ac000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('ac000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000301'),
  ('ac000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000301');

insert into public.account_access (user_id, level_id, plan_id, xp) values
  ('ac000000-0000-4000-8000-000000000003', 'novato', 'basic', 40),
  ('ac000000-0000-4000-8000-000000000004', 'grower', 'advanced', 350);

create function pg_temp.ana() returns uuid language sql immutable as $$ select 'ac000000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.leo() returns uuid language sql immutable as $$ select 'ac000000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.bia() returns uuid language sql immutable as $$ select 'ac000000-0000-4000-8000-000000000003'::uuid $$;
create function pg_temp.caio() returns uuid language sql immutable as $$ select 'ac000000-0000-4000-8000-000000000004'::uuid $$;
create function pg_temp.duda() returns uuid language sql immutable as $$ select 'ac000000-0000-4000-8000-000000000005'::uuid $$;
create function pg_temp.ceiling() returns bigint language sql immutable as $$ select 6000000000::bigint $$;

create temporary table made (name text primary key, id uuid not null) on commit drop;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from pg_temp.made where name = p_name $$;
create function pg_temp.keep(p_name text, p_id uuid) returns void language sql as $$ insert into pg_temp.made values (p_name, p_id) $$;

create function pg_temp.version(p_table text, p_id uuid)
returns integer
language plpgsql
as $$
declare
  v integer;
begin
  execute format('select version from public.%I where id = $1', p_table) into v using p_id;
  return v;
end;
$$;

-- Sends a ready video of p_seconds to a lesson as Ana, through every step.
create function pg_temp.give_video(p_lesson text, p_seconds integer)
returns uuid
language plpgsql
as $$
declare
  v_upload jsonb;
  v_video uuid;
begin
  v_upload := public.academy_admin_reserve_upload(pg_temp.ana(), pg_temp.id(p_lesson), 6000000, p_seconds, 1280, 720, 5242880, pg_temp.ceiling());
  v_video := (v_upload ->> 'videoId')::uuid;
  perform public.academy_upload_started(pg_temp.ana(), v_video, 'up-' || v_video::text);
  perform public.academy_upload_first_part_done(pg_temp.ana(), v_video, 'etag-1', '{"mediaAt": 2000, "zero": []}'::jsonb);
  perform public.academy_upload_part_done(pg_temp.ana(), v_video, 2, 'etag-2');
  perform public.academy_complete_upload(pg_temp.ana(), v_video);
  perform public.academy_video_ready(pg_temp.ana(), v_video, 6000000, p_seconds, 1280, 720);
  return v_video;
end;
$$;

create function pg_temp.add_lesson(p_module text, p_name text)
returns void
language plpgsql
as $$
declare
  v_course jsonb := public.academy_admin_create_lesson(pg_temp.ana(), pg_temp.id(p_module), jsonb_build_object('title', p_name)) -> 'course';
begin
  perform pg_temp.keep(p_name, (
    select (l ->> 'id')::uuid
    from jsonb_array_elements(v_course -> 'modules') m, jsonb_array_elements(m -> 'lessons') l
    where m ->> 'id' = pg_temp.id(p_module)::text and l ->> 'title' = p_name
  ));
end;
$$;

-- Moves the member's progress in a lesson back in time.
create function pg_temp.age(p_user uuid, p_lesson text, p_interval interval)
returns void
language sql
as $$
  update public.academy_lesson_progress
  set started_at = started_at - p_interval, reported_at = reported_at - p_interval
  where user_id = p_user and lesson_id = pg_temp.id(p_lesson);
$$;

create function pg_temp.lesson_states(p_user uuid, p_course text)
returns text
language sql
as $$
  select string_agg(
    (l ->> 'number') || case when (l ->> 'locked')::boolean then 'L' else '' end || case when (l ->> 'completed')::boolean then 'C' else '' end,
    ' ' order by mn, ln
  )
  from jsonb_array_elements(public.academy_course(p_user, pg_temp.id(p_course)) -> 'course' -> 'modules') with ordinality as m(x, mn),
       jsonb_array_elements(m.x -> 'lessons') with ordinality as l(l, ln);
$$;

-- Catalogue, XP and audit -------------------------------------------------------------

select ok(
  exists (
    select 1 from pg_constraint
    where conname = 'xp_events_source_known'
      and pg_get_constraintdef(oid) like '%admin_adjustment%'
      and pg_get_constraintdef(oid) like '%academy_lesson%'
      and pg_get_constraintdef(oid) like '%academy_course%'
  ),
  'xp_events keeps admin_adjustment and takes the academy sources'
);
select ok(
  exists (
    select 1 from pg_constraint
    where conname = 'access_audit_log_action_known'
      and pg_get_constraintdef(oid) like '%account_erased%'
      and pg_get_constraintdef(oid) like '%academy.video_ready%'
  ),
  'the audit actions keep the earlier ones and take the academy''s'
);
select ok(
  exists (
    select 1 from pg_constraint
    where conname = 'media_images_use_known'
      and pg_get_constraintdef(oid) like '%library%'
      and pg_get_constraintdef(oid) like '%academy-cover%'
  ),
  'media_images keeps its uses and takes academy-cover'
);
select is(
  public.academy_limits_json() - 'updatedAt',
  '{"maxDurationSeconds": 3600, "maxSizeBytes": 734003200, "maxVideosPerModule": 10}'::jsonb,
  'the limits start at 1 hour, 700 MB and 10 videos per module'
);

-- Admin gate ---------------------------------------------------------------------------

select throws_ok(
  $$ select public.academy_admin_overview(pg_temp.leo(), pg_temp.ceiling()) $$,
  'OGA01', null, 'a Mestre does not open the management'
);
select throws_ok(
  $$ select public.academy_admin_create_track(pg_temp.bia(), '{"title": "X"}') $$,
  'OGA01', null, 'a member does not create a track'
);

-- Tracks -------------------------------------------------------------------------------

select pg_temp.keep('T1', (public.academy_admin_create_track(pg_temp.ana(), '{"title": "Guia do Cultivador", "levelId": "novato"}') -> 'track' ->> 'id')::uuid);
select pg_temp.keep('T2', (public.academy_admin_create_track(pg_temp.ana(), '{"title": "Genética e seleção", "levelId": "grower"}') -> 'track' ->> 'id')::uuid);
select pg_temp.keep('T3', (public.academy_admin_create_track(pg_temp.ana(), '{"title": "Cursos avulsos"}') -> 'track' ->> 'id')::uuid);

select is(
  (select array_agg(title order by position) from public.academy_tracks),
  array['Guia do Cultivador', 'Genética e seleção', 'Cursos avulsos'],
  'tracks are created last, in order'
);
select is(
  public.academy_admin_track_json((select t from public.academy_tracks t where id = pg_temp.id('T2'))) - 'id',
  '{"title": "Genética e seleção", "description": "", "levelId": "grower", "levelName": "Grower",
    "status": "draft", "version": 1, "publishedAt": null, "courses": []}'::jsonb,
  'a track is created as a draft'
);
select throws_ok(
  $$ select public.academy_admin_create_track(pg_temp.ana(), '{"title": "X", "levelId": "nobody"}') $$,
  'OGA06', null, 'a track names a level that exists'
);
select throws_ok(
  $$ select public.academy_admin_create_track(pg_temp.ana(), '{"title": ""}') $$,
  'OGA06', null, 'a track has a title'
);
select throws_ok(
  $$ select public.academy_admin_create_track(pg_temp.ana(), '{"title": "X", "colour": "red"}') $$,
  'OGA06', null, 'a field the track does not have is refused'
);
select throws_ok(
  $$ select public.academy_admin_create_track(pg_temp.ana(), '{"title": 3}') $$,
  'OGA06', null, 'a title is a string'
);
select throws_ok(
  $$ select public.academy_admin_update_track(pg_temp.ana(), pg_temp.id('T3'), 7, '{"title": "Y"}') $$,
  'OGA05', null, 'an edit against an old version is stale'
);
select is(
  public.academy_admin_update_track(pg_temp.ana(), pg_temp.id('T3'), 1, '{"title": "Livre", "position": 1}') -> 'track' ->> 'version',
  '2',
  'an edit bumps the version'
);
select is(
  (select array_agg(title order by position) from public.academy_tracks),
  array['Livre', 'Guia do Cultivador', 'Genética e seleção'],
  'a track moves to the position asked, the others shift'
);
select throws_ok(
  $$ select public.academy_admin_set_track_status(pg_temp.ana(), pg_temp.id('T1'), 'archived') $$,
  'OGA06', null, 'a track is draft or published'
);
select is(
  public.academy_admin_set_track_status(pg_temp.ana(), pg_temp.id('T1'), 'published') -> 'track' ->> 'status',
  'published',
  'a track is published'
);
select public.academy_admin_set_track_status(pg_temp.ana(), pg_temp.id('T2'), 'published');
select public.academy_admin_set_track_status(pg_temp.ana(), pg_temp.id('T3'), 'published');

-- Courses, modules and lessons -----------------------------------------------------------

select pg_temp.keep('A', (public.academy_admin_create_course(pg_temp.ana(), jsonb_build_object(
  'title', 'Fundamentos', 'description', 'A base.', 'trackId', pg_temp.id('T1'), 'teacherId', pg_temp.leo()
)) -> 'course' ->> 'id')::uuid);
select pg_temp.keep('B', (public.academy_admin_create_course(pg_temp.ana(), jsonb_build_object(
  'title', 'Seleção', 'trackId', pg_temp.id('T2'), 'progression', 'free'
)) -> 'course' ->> 'id')::uuid);
select pg_temp.keep('C', (public.academy_admin_create_course(pg_temp.ana(), jsonb_build_object(
  'title', 'Só para Grower', 'trackId', pg_temp.id('T3'), 'progression', 'free',
  'audience', jsonb_build_object('levelAndPlan', jsonb_build_object('minLevelId', 'grower', 'minPlanId', 'basic'), 'roleIds', '[]'::jsonb)
)) -> 'course' ->> 'id')::uuid);

select is(
  (public.academy_admin_course(pg_temp.ana(), pg_temp.id('A')) -> 'course') - 'id' - 'updatedAt' - 'trackId',
  jsonb_build_object(
    'position', 1, 'title', 'Fundamentos', 'description', 'A base.',
    'teacher', jsonb_build_object('id', pg_temp.leo(), 'nickname', 'mestre_leo'), 'progression', 'modulesInOrder',
    'supportText', null, 'audience', null, 'coverUrl', null, 'status', 'draft', 'version', 1, 'publishedAt', null,
    'modules', '[]'::jsonb
  ),
  'a course is created as a draft, in order, with its teacher'
);
select is(
  public.academy_admin_course(pg_temp.ana(), pg_temp.id('C')) -> 'course' -> 'audience',
  '{"levelAndPlan": {"minLevelId": "grower", "minPlanId": "basic"}, "roleIds": []}'::jsonb,
  'a course keeps its audience as the Biblioteca writes it'
);
select throws_ok(
  $$ select public.academy_admin_create_course(pg_temp.ana(), '{"title": "X", "progression": "random"}') $$,
  'OGA06', null, 'the progression is modules_in_order or free'
);
select throws_ok(
  format($$ select public.academy_admin_create_course(pg_temp.ana(), '{"title": "X", "teacherId": "%s"}') $$, gen_random_uuid()),
  'OGA06', null, 'the teacher is an account'
);
select throws_ok(
  $$ select public.academy_admin_create_course(pg_temp.ana(), '{"title": "X", "trackId": "nope"}') $$,
  'OGA06', null, 'an id is a UUID'
);
select throws_ok(
  $$ select public.academy_admin_create_course(pg_temp.ana(), '{"title": "X", "audience": {"roleIds": ["00000000-0000-4000-8000-000000000001"]}}') $$,
  'OGA06', null, 'an audience never names a system role'
);
select throws_ok(
  $$ select public.academy_admin_course(pg_temp.ana(), gen_random_uuid()) $$,
  'OGA02', null, 'a course that does not exist is not found'
);

select pg_temp.keep('A1', (public.academy_admin_create_module(pg_temp.ana(), pg_temp.id('A'), '{"title": "Germinação"}') -> 'course' -> 'modules' -> 0 ->> 'id')::uuid);
select pg_temp.keep('A2', (public.academy_admin_create_module(pg_temp.ana(), pg_temp.id('A'), '{"title": "Vegetativo"}') -> 'course' -> 'modules' -> 1 ->> 'id')::uuid);
select pg_temp.keep('B1', (public.academy_admin_create_module(pg_temp.ana(), pg_temp.id('B'), '{"title": "Base"}') -> 'course' -> 'modules' -> 0 ->> 'id')::uuid);
select pg_temp.keep('C1', (public.academy_admin_create_module(pg_temp.ana(), pg_temp.id('C'), '{"title": "Base"}') -> 'course' -> 'modules' -> 0 ->> 'id')::uuid);

select pg_temp.add_lesson('A1', 'a11');
select pg_temp.add_lesson('A1', 'a12');
select pg_temp.add_lesson('A2', 'a21');
select pg_temp.add_lesson('A2', 'a22');
select pg_temp.add_lesson('B1', 'b11');
select pg_temp.add_lesson('C1', 'c11');

select is(
  (select string_agg(l ->> 'number' || ' ' || (l ->> 'title'), ', ' order by n1, n2)
   from jsonb_array_elements(public.academy_admin_course(pg_temp.ana(), pg_temp.id('A')) -> 'course' -> 'modules') with ordinality m(x, n1),
        jsonb_array_elements(m.x -> 'lessons') with ordinality l(l, n2)),
  '1.1 a11, 1.2 a12, 1.3 a21, 1.4 a22',
  'lessons are numbered by the course''s place in its track, then their place in the course'
);
select throws_ok(
  format($$ select public.academy_admin_update_module(pg_temp.ana(), %L, 9, '{"title": "X"}') $$, pg_temp.id('A1')),
  'OGA05', null, 'a module edit checks its version'
);
select is(
  (select string_agg(m ->> 'title', ',' order by n)
   from jsonb_array_elements(public.academy_admin_update_module(pg_temp.ana(), pg_temp.id('A2'), 1, '{"position": 1}') -> 'course' -> 'modules') with ordinality x(m, n)),
  'Vegetativo,Germinação',
  'a module moves first'
);
select public.academy_admin_update_module(pg_temp.ana(), pg_temp.id('A2'), 2, '{"position": 2}');
select is(
  (select position from public.academy_lessons where id = pg_temp.id('a12')),
  2,
  'a lesson is placed last in its module'
);
select public.academy_admin_update_lesson(pg_temp.ana(), pg_temp.id('a12'), 1, '{"position": 1, "summary": "Sementes."}');
select is(
  (select array_agg(title order by position) from public.academy_lessons where module_id = pg_temp.id('A1')),
  array['a12', 'a11'],
  'a lesson moves inside its module'
);
select public.academy_admin_update_lesson(pg_temp.ana(), pg_temp.id('a12'), 2, '{"position": 2}');
select throws_ok(
  format($$ select public.academy_admin_update_lesson(pg_temp.ana(), %L, 3, jsonb_build_object('moduleId', %L)) $$, pg_temp.id('a12'), pg_temp.id('B1')),
  'OGA06', null, 'a lesson moves only to a module of its course'
);
select throws_ok(
  format($$ select public.academy_admin_update_lesson(pg_temp.ana(), %L, 3, '{"title": ""}') $$, pg_temp.id('a12')),
  'OGA06', null, 'a lesson keeps a title'
);

-- The members see nothing yet: no course is published, no video is ready.

select is(
  public.academy_tracks(pg_temp.bia()) - 'level',
  '{"continue": null, "tracks": []}'::jsonb,
  'a member sees no track while no course is visible'
);
select is(
  public.academy_tracks(pg_temp.bia()) -> 'level',
  '{"id": "novato", "name": "Novato", "xp": 40}'::jsonb,
  'the answer carries the reader''s level and XP'
);
select throws_ok(
  $$ select public.academy_tracks('ac000000-0000-4000-8000-0000000000ff') $$,
  'OGA01', null, 'an account that may not view the Academia sees nothing'
);

-- The Mestre's video request ------------------------------------------------------------

select is(
  public.academy_teaching(pg_temp.leo(), pg_temp.ceiling()) - 'limits',
  jsonb_build_object(
    'courses', jsonb_build_array(jsonb_build_object('id', pg_temp.id('A'), 'title', 'Fundamentos', 'modules', jsonb_build_array(
      jsonb_build_object('id', pg_temp.id('A1'), 'title', 'Germinação', 'lessons', 2, 'limit', 10),
      jsonb_build_object('id', pg_temp.id('A2'), 'title', 'Vegetativo', 'lessons', 2, 'limit', 10)
    ))),
    'requests', '[]'::jsonb,
    'space', jsonb_build_object('usedBytes', 0, 'ceilingBytes', 6000000000, 'paused', false),
    'termAccepted', false
  ),
  'a Mestre sees the courses they teach, the space and the term'
);
select throws_ok(
  $$ select public.academy_teaching(pg_temp.bia(), 1) $$,
  'OGA01', null, 'a member does not teach'
);
select throws_ok(
  format($$ select public.academy_request_video(pg_temp.leo(), %L, %L, 'Rega', '', 600, 100000000, false, pg_temp.ceiling()) $$, pg_temp.id('A'), pg_temp.id('A2')),
  'OGK04', null, 'the first request needs the term'
);
select throws_ok(
  format($$ select public.academy_request_video(pg_temp.duda(), %L, %L, 'Rega', '', 600, 100000000, true, pg_temp.ceiling()) $$, pg_temp.id('A'), pg_temp.id('A2')),
  'OGA02', null, 'a Mestre requests only for the courses they teach'
);
select throws_ok(
  format($$ select public.academy_request_video(pg_temp.leo(), %L, %L, 'Rega', '', 600, 100000000, true, pg_temp.ceiling()) $$, pg_temp.id('A'), pg_temp.id('B1')),
  'OGA02', null, 'the module is one of the course'
);
select throws_ok(
  format($$ select public.academy_request_video(pg_temp.leo(), %L, %L, 'Rega', '', 4000, 100000000, true, pg_temp.ceiling()) $$, pg_temp.id('A'), pg_temp.id('A2')),
  'OGK08', null, 'a video longer than the limit is refused'
);
select throws_ok(
  format($$ select public.academy_request_video(pg_temp.leo(), %L, %L, 'Rega', '', 600, 800000000, true, pg_temp.ceiling()) $$, pg_temp.id('A'), pg_temp.id('A2')),
  'OGK08', null, 'a video larger than the limit is refused'
);
select throws_ok(
  format($$ select public.academy_request_video(pg_temp.leo(), %L, %L, '', '', 600, 100000000, true, pg_temp.ceiling()) $$, pg_temp.id('A'), pg_temp.id('A2')),
  'OGA06', null, 'a request has a title'
);
select throws_ok(
  format($$ select public.academy_request_video(pg_temp.leo(), %L, %L, 'Rega', '', 600, 100000000, true, 0) $$, pg_temp.id('A'), pg_temp.id('A2')),
  'OGA06', null, 'the ceiling is a positive number of bytes'
);
select is(
  public.academy_teaching(pg_temp.leo(), null) -> 'space',
  '{"usedBytes": 0, "ceilingBytes": 6442450944, "paused": false}'::jsonb,
  'the stored ceiling holds when the environment sets no cap'
);
select is(
  public.academy_teaching(pg_temp.leo(), pg_temp.ceiling()) -> 'space' -> 'ceilingBytes',
  '6000000000'::jsonb,
  'a lower environment cap lowers it'
);
update public.academy_video_limits set ceiling_bytes = 1000;
select is(
  public.academy_admin_space(pg_temp.ana(), pg_temp.ceiling()) - 'storedSeconds',
  '{"usedBytes": 0, "ceilingBytes": 1000, "paused": false}'::jsonb,
  'a lower stored ceiling wins over the environment cap'
);
update public.academy_video_limits set ceiling_bytes = 6442450944;
select public.academy_admin_set_limits(pg_temp.ana(), 3600, 734003200, 10);
select is(
  (select ceiling_bytes from public.academy_video_limits),
  6442450944::bigint,
  'the admins'' limits never change the ceiling'
);

select pg_temp.keep('R1', (public.academy_request_video(pg_temp.leo(), pg_temp.id('A'), pg_temp.id('A2'), 'Rega', 'Quanto regar.', 600, 100000000, true, pg_temp.ceiling()) -> 'request' ->> 'id')::uuid);

select is(
  public.academy_request_json((select r from public.academy_video_requests r where id = pg_temp.id('R1'))) - 'id' - 'createdAt',
  jsonb_build_object(
    'teacher', jsonb_build_object('id', pg_temp.leo(), 'nickname', 'mestre_leo'),
    'courseId', pg_temp.id('A'), 'courseTitle', 'Fundamentos', 'moduleId', pg_temp.id('A2'), 'moduleTitle', 'Vegetativo',
    'lessonNumber', '1.5', 'title', 'Rega', 'summary', 'Quanto regar.', 'durationSeconds', 600, 'sizeBytes', 100000000,
    'status', 'pending', 'reason', null, 'expiresAt', null, 'lessonId', null, 'videoId', null, 'videoState', null,
    'decidedAt', null
  ),
  'a request is pending, numbered as a lesson added at the end of its module'
);
select ok(
  exists (select 1 from public.academy_teacher_terms where user_id = pg_temp.leo() and version = '2026-12-31'),
  'the first request records the term'
);
select is(
  (select array_agg(action order by id) from public.access_audit_log where actor_id = pg_temp.leo()),
  array['academy.term_accepted', 'academy.video_requested'],
  'the term and the request are audited'
);
-- Module full: 2 lessons with a limit of 2.
select is(
  public.academy_admin_set_limits(pg_temp.ana(), 3600, 734003200, 2),
  '{"limits": {"maxDurationSeconds": 3600, "maxSizeBytes": 734003200, "maxVideosPerModule": 2}}'::jsonb,
  'an admin sets the three limits at once'
);
select throws_ok(
  format($$ select public.academy_request_video(pg_temp.leo(), %L, %L, 'Poda', '', 600, 100000000, false, pg_temp.ceiling()) $$, pg_temp.id('A'), pg_temp.id('A2')),
  'OGK03', null, 'a full module takes no request'
);
select throws_ok(
  format($$ select public.academy_admin_create_lesson(pg_temp.ana(), %L, '{"title": "x"}') $$, pg_temp.id('A2')),
  'OGK03', null, 'nor a lesson'
);
select throws_ok(
  format($$ select public.academy_admin_approve_request(pg_temp.ana(), %L, pg_temp.ceiling()) $$, pg_temp.id('R1')),
  'OGK03', null, 'nor an approval'
);
select throws_ok(
  $$ select public.academy_admin_set_limits(pg_temp.ana(), 3600, 734003200, 31) $$,
  'OGA06', null, 'at most 30 videos per module'
);
select throws_ok(
  $$ select public.academy_admin_set_limits(pg_temp.ana(), 3600, 2000000000, 10) $$,
  'OGA06', null, 'at most 1.5 GiB per video'
);
select throws_ok(
  $$ select public.academy_admin_set_limits(pg_temp.ana(), 3600, 1048576, 10) $$,
  'OGA06', null, 'at least 10 MiB per video'
);
select throws_ok(
  $$ select public.academy_admin_set_limits(pg_temp.ana(), 59, 734003200, 10) $$,
  'OGA06', null, 'at least a minute'
);
select public.academy_admin_set_limits(pg_temp.ana(), 3600, 734003200, 10);

-- Approval.
select throws_ok(
  format($$ select public.academy_admin_approve_request(pg_temp.ana(), %L, 50000000) $$, pg_temp.id('R1')),
  'OGK02', null, 'an approval that would pass the ceiling is refused'
);
select is(
  public.academy_admin_approve_request(pg_temp.ana(), pg_temp.id('R1'), pg_temp.ceiling()) -> 'request' ->> 'status',
  'approved',
  'an admin approves the request'
);
select pg_temp.keep('r1lesson', (select lesson_id from public.academy_video_requests where id = pg_temp.id('R1')));
select is(
  (select row(l.title, l.summary, l.teacher_id, l.position, l.video_id is null)::text from public.academy_lessons l where id = pg_temp.id('r1lesson')),
  row('Rega', 'Quanto regar.', pg_temp.leo(), 3, true)::text,
  'the approval creates the draft lesson, last in its module, taught by the requester'
);
select ok(
  (select expires_at between now() + interval '7 days' - interval '1 second' and now() + interval '7 days' from public.academy_video_requests where id = pg_temp.id('R1')),
  'the approval gives 7 days'
);
select throws_ok(
  format($$ select public.academy_admin_approve_request(pg_temp.ana(), %L, pg_temp.ceiling()) $$, pg_temp.id('R1')),
  'OGK06', null, 'a request is approved once'
);
select throws_ok(
  format($$ select public.academy_admin_refuse_request(pg_temp.ana(), %L, null) $$, pg_temp.id('R1')),
  'OGK06', null, 'an approved request is not refused'
);

-- Refusing and cancelling.
select pg_temp.keep('R2', (public.academy_request_video(pg_temp.leo(), pg_temp.id('A'), pg_temp.id('A1'), 'Poda', '', 600, 100000000, false, pg_temp.ceiling()) -> 'request' ->> 'id')::uuid);
select pg_temp.keep('R3', (public.academy_request_video(pg_temp.leo(), pg_temp.id('A'), pg_temp.id('A1'), 'Clones', '', 600, 100000000, false, pg_temp.ceiling()) -> 'request' ->> 'id')::uuid);
select throws_ok(
  format($$ select public.academy_admin_refuse_request(pg_temp.ana(), %L, repeat('x', 241)) $$, pg_temp.id('R2')),
  'OGA06', null, 'a reason has at most 240 characters'
);
select is(
  (public.academy_admin_refuse_request(pg_temp.ana(), pg_temp.id('R2'), '  Tema já coberto.  ') -> 'request')
    - 'id' - 'createdAt' - 'decidedAt' - 'courseId' - 'moduleId' - 'teacher',
  jsonb_build_object(
    'courseTitle', 'Fundamentos', 'moduleTitle', 'Germinação', 'lessonNumber', '1.3', 'title', 'Poda', 'summary', '',
    'durationSeconds', 600, 'sizeBytes', 100000000, 'status', 'refused', 'reason', 'Tema já coberto.', 'expiresAt', null,
    'lessonId', null, 'videoId', null, 'videoState', null
  ),
  'an admin refuses with a reason'
);
select throws_ok(
  format($$ select public.academy_cancel_request(pg_temp.duda(), %L) $$, pg_temp.id('R3')),
  'OGA02', null, 'only the requester cancels'
);
select is(
  public.academy_cancel_request(pg_temp.leo(), pg_temp.id('R3')) -> 'request' ->> 'status',
  'cancelled',
  'the requester cancels a pending request'
);
select throws_ok(
  format($$ select public.academy_cancel_request(pg_temp.leo(), %L) $$, pg_temp.id('R3')),
  'OGK06', null, 'a cancelled request stays cancelled'
);

-- The upload ---------------------------------------------------------------------------

select throws_ok(
  format($$ select public.academy_reserve_upload(pg_temp.leo(), %L, 100000000, 600, 1280, 720, 5242880, pg_temp.ceiling()) $$, pg_temp.id('R2')),
  'OGK06', null, 'a refused request takes no upload'
);
select throws_ok(
  format($$ select public.academy_reserve_upload(pg_temp.leo(), %L, 100000000, 661, 1280, 720, 5242880, pg_temp.ceiling()) $$, pg_temp.id('R1')),
  'OGK07', null, 'the duration stays within 60 s of the approved one'
);
select throws_ok(
  format($$ select public.academy_reserve_upload(pg_temp.leo(), %L, 100000000, 600, 1920, 1080, 5242880, pg_temp.ceiling()) $$, pg_temp.id('R1')),
  'OGA06', null, 'a video is at most 1280×720'
);
select throws_ok(
  format($$ select public.academy_reserve_upload(pg_temp.leo(), %L, 100000000, 600, 1280, 720, 1000, pg_temp.ceiling()) $$, pg_temp.id('R1')),
  'OGA06', null, 'a part has at least 5 MiB'
);
select throws_ok(
  format($$ select public.academy_reserve_upload(pg_temp.leo(), %L, 100000000, 600, 1280, 720, 5242880, 90000000) $$, pg_temp.id('R1')),
  'OGK02', null, 'a reservation that would pass the ceiling is refused'
);

select pg_temp.keep('V0', (public.academy_reserve_upload(pg_temp.leo(), pg_temp.id('R1'), 12000000, 640, 720, 1280, 5242880, pg_temp.ceiling()) ->> 'videoId')::uuid);
select public.academy_upload_started(pg_temp.leo(), pg_temp.id('V0'), 'up-0');
select pg_temp.keep('V1', (public.academy_reserve_upload(pg_temp.leo(), pg_temp.id('R1'), 12000000, 640, 720, 1280, 5242880, pg_temp.ceiling()) ->> 'videoId')::uuid);

select is(
  (select row(state, failure_reason)::text from public.academy_videos where id = pg_temp.id('V0')),
  row('failed', 'replaced')::text,
  'a second reservation gives up the first upload'
);
select is(
  public.academy_upload_json((select v from public.academy_videos v where id = pg_temp.id('V1'))) - 'videoId',
  jsonb_build_object(
    'objectKey', 'vid/' || pg_temp.id('V1'), 'sizeBytes', 12000000, 'durationSeconds', 640, 'partSize', 5242880,
    'partCount', 3, 'uploadId', null, 'uploadedParts', '[]'::jsonb
  ),
  'the new reservation has its own object and parts'
);
select throws_ok(
  format($$ select public.academy_request_video(pg_temp.leo(), %L, %L, 'Poda', '', 600, 100000000, false, 12000000) $$, pg_temp.id('A'), pg_temp.id('A1')),
  'OGK02', null, 'requests pause while the space is full'
);
select is(
  (public.academy_teaching(pg_temp.leo(), pg_temp.ceiling()) -> 'space' ->> 'usedBytes')::bigint,
  12000000::bigint,
  'the reservation takes its space at once'
);
select throws_ok(
  format($$ select public.academy_upload_part(pg_temp.leo(), %L, 1) $$, pg_temp.id('V1')),
  'OGK09', null, 'no part goes before the multipart upload exists'
);
select throws_ok(
  format($$ select public.academy_upload_started(pg_temp.duda(), %L, 'up-1') $$, pg_temp.id('V1')),
  'OGA01', null, 'only the uploader or an admin drives the upload'
);
select is(
  public.academy_upload_started(pg_temp.leo(), pg_temp.id('V1'), 'up-1') ->> 'uploadId',
  'up-1',
  'the multipart upload''s id is kept'
);
select throws_ok(
  format($$ select public.academy_upload_started(pg_temp.leo(), %L, 'up-2') $$, pg_temp.id('V1')),
  'OGK09', null, 'the multipart upload starts once'
);
select is(
  public.academy_upload_part(pg_temp.leo(), pg_temp.id('V1'), 3) - 'objectKey',
  '{"uploadId": "up-1", "partNumber": 3, "sizeBytes": 1514240}'::jsonb,
  'the last part carries the rest of the bytes'
);
select throws_ok(
  format($$ select public.academy_upload_part(pg_temp.leo(), %L, 4) $$, pg_temp.id('V1')),
  'OGA06', null, 'a part beyond the count is refused'
);
select public.academy_upload_first_part_done(pg_temp.leo(), pg_temp.id('V1'), 'e1', '{"mediaAt": 2000, "zero": []}'::jsonb);
select public.academy_upload_part_done(pg_temp.leo(), pg_temp.id('V1'), 3, 'e3');
select throws_ok(
  format($$ select public.academy_complete_upload(pg_temp.leo(), %L) $$, pg_temp.id('V1')),
  'OGK10', null, 'an upload completes with every part'
);
select is(
  public.academy_upload_part_done(pg_temp.leo(), pg_temp.id('V1'), 2, 'e2') -> 'uploadedParts',
  '[1, 2, 3]'::jsonb,
  'the parts sent are listed, for resuming'
);
select is(
  public.academy_complete_upload(pg_temp.leo(), pg_temp.id('V1')) -> 'parts',
  '[{"partNumber": 1, "etag": "e1"}, {"partNumber": 2, "etag": "e2"}, {"partNumber": 3, "etag": "e3"}]'::jsonb,
  'completing answers the ETags in order and checks the file'
);
select throws_ok(
  format($$ select public.academy_video_ready(pg_temp.leo(), %L, 12000001, 640, 720, 1280) $$, pg_temp.id('V1')),
  'OGA06', null, 'the file has the reserved size'
);
select throws_ok(
  format($$ select public.academy_video_ready(pg_temp.leo(), %L, 12000000, 670, 720, 1280) $$, pg_temp.id('V1')),
  'OGA06', null, 'a length 30 s off the reservation is refused: the Worker records the reservation''s then (recordedDuration)'
);
select is(
  public.academy_video_ready(pg_temp.leo(), pg_temp.id('V1'), 12000000, 641, 720, 1280),
  '{"state": "ready"}'::jsonb,
  'a checked video is ready'
);
select is(
  (select row(l.video_id, l.duration_seconds, l.published_at is null)::text from public.academy_lessons l where id = pg_temp.id('r1lesson')),
  row(pg_temp.id('V1'), 641, true)::text,
  'the lesson takes the video and its duration, still unpublished in a draft course'
);
select is(
  (select status from public.academy_video_requests where id = pg_temp.id('R1')),
  'uploaded',
  'the request is uploaded'
);
select throws_ok(
  format($$ select public.academy_video_ready(pg_temp.leo(), %L, 12000000, 641, 720, 1280) $$, pg_temp.id('V1')),
  'OGK09', null, 'a video is ready once'
);

-- An upload refused by the check, and one aborted.
select pg_temp.keep('V2', (public.academy_admin_reserve_upload(pg_temp.ana(), pg_temp.id('a11'), 6000000, 300, 1280, 720, 5242880, pg_temp.ceiling()) ->> 'videoId')::uuid);
select is(
  public.academy_video_fail(pg_temp.ana(), pg_temp.id('V2'), 'not-faststart'),
  jsonb_build_object('videoId', pg_temp.id('V2'), 'state', 'failed'),
  'a video the check refuses fails'
);
select pg_temp.keep('V3', (public.academy_admin_reserve_upload(pg_temp.ana(), pg_temp.id('a11'), 6000000, 300, 1280, 720, 5242880, pg_temp.ceiling()) ->> 'videoId')::uuid);
select is(
  public.academy_abort_upload(pg_temp.ana(), pg_temp.id('V3')) ->> 'state',
  'failed',
  'an upload is aborted'
);
select throws_ok(
  format($$ select public.academy_abort_upload(pg_temp.ana(), %L) $$, pg_temp.id('V3')),
  'OGK09', null, 'an aborted upload is not aborted again'
);

-- Videos for the other lessons.
select pg_temp.keep('va11', pg_temp.give_video('a11', 100));
select pg_temp.keep('va12', pg_temp.give_video('a12', 100));
select pg_temp.keep('va21', pg_temp.give_video('a21', 200));
select pg_temp.keep('vb11', pg_temp.give_video('b11', 100));
select pg_temp.keep('vc11', pg_temp.give_video('c11', 100));

-- A replaced video is deleted.
select pg_temp.keep('va11b', pg_temp.give_video('a11', 100));
select is(
  (select state from public.academy_videos where id = pg_temp.id('va11')),
  'deleted',
  'a replaced video is deleted'
);

-- What the members see ---------------------------------------------------------------------

select is(
  jsonb_array_length(public.academy_tracks(pg_temp.bia()) -> 'tracks'),
  0,
  'a draft course is not seen'
);
select pg_temp.keep('D', (public.academy_admin_create_course(pg_temp.ana(), '{"title": "Vazio"}') -> 'course' ->> 'id')::uuid);
select throws_ok(
  format($$ select public.academy_admin_set_course_status(pg_temp.ana(), %L, 'published') $$, pg_temp.id('D')),
  'OGK11', null, 'a course with no ready video is not published'
);
select public.academy_admin_set_course_status(pg_temp.ana(), pg_temp.id('A'), 'published');
select public.academy_admin_set_course_status(pg_temp.ana(), pg_temp.id('B'), 'published');
select is(
  public.academy_admin_set_course_status(pg_temp.ana(), pg_temp.id('C'), 'published') -> 'course' ->> 'status',
  'published',
  'a course with a ready video is published'
);

select ok(
  (select bool_and(published_at is not null) from public.academy_lessons where video_id is not null),
  'publishing stamps the lessons that have a ready video'
);
select ok(
  (select published_at is null from public.academy_lessons where id = pg_temp.id('a22')),
  'a lesson without video stays unpublished'
);
select is(
  public.academy_tracks(pg_temp.bia()) - 'level',
  jsonb_build_object(
    'continue', null,
    'tracks', jsonb_build_array(
      jsonb_build_object(
        'id', pg_temp.id('T1'), 'title', 'Guia do Cultivador', 'levelId', 'novato', 'levelName', 'Novato',
        'locked', false, 'xpMissing', null,
        'courses', jsonb_build_array(jsonb_build_object(
          'id', pg_temp.id('A'), 'title', 'Fundamentos', 'coverUrl', null, 'lessons', 4, 'completedLessons', 0,
          'durationSeconds', 1041, 'status', 'notStarted'
        ))
      ),
      jsonb_build_object(
        'id', pg_temp.id('T2'), 'title', 'Genética e seleção', 'levelId', 'grower', 'levelName', 'Grower',
        'locked', true, 'xpMissing', 260,
        'courses', jsonb_build_array(jsonb_build_object(
          'id', pg_temp.id('B'), 'title', 'Seleção', 'coverUrl', null, 'lessons', 1, 'completedLessons', 0,
          'durationSeconds', 100, 'status', 'notStarted'
        ))
      )
    )
  ),
  'a Novato sees the open track, the Grower one locked with the XP missing, not the course its audience excludes'
);
select is(
  (select array_agg(t ->> 'title' order by n) from jsonb_array_elements(public.academy_tracks(pg_temp.caio()) -> 'tracks') with ordinality x(t, n)),
  array['Livre', 'Guia do Cultivador', 'Genética e seleção'],
  'a Grower on advanced sees every track, the limited course too'
);
select throws_ok(
  format($$ select public.academy_course(pg_temp.bia(), %L) $$, pg_temp.id('C')),
  'OGA02', null, 'a course the audience excludes is not found'
);
select throws_ok(
  format($$ select public.academy_course(pg_temp.ana(), %L) $$, pg_temp.id('C')),
  'OGA02', null, 'an admin sees the member routes as a member does'
);

select is(
  pg_temp.lesson_states(pg_temp.bia(), 'A'),
  '1.1 1.2 1.3L 1.4L',
  'modules in order: module 2 is locked; the lesson without video is not listed'
);
select is(
  (public.academy_course(pg_temp.bia(), pg_temp.id('A')) -> 'course') - 'modules',
  jsonb_build_object(
    'id', pg_temp.id('A'), 'title', 'Fundamentos', 'description', 'A base.', 'teacher', jsonb_build_object('nickname', 'mestre_leo'),
    'track', jsonb_build_object('id', pg_temp.id('T1'), 'title', 'Guia do Cultivador', 'levelName', 'Novato'),
    'positionInTrack', jsonb_build_object('position', 1, 'courses', 1), 'audience', null, 'progression', 'modulesInOrder',
    'coverUrl', null, 'supportText', null,
    'progress', jsonb_build_object('completedLessons', 0, 'lessons', 4, 'percent', 0),
    'durationSeconds', 1041, 'nextLessonId', pg_temp.id('a11')
  ),
  'the course page'
);
select is(
  (public.academy_course(pg_temp.bia(), pg_temp.id('A')) -> 'course' -> 'modules' -> 1) - 'lessons' - 'id',
  '{"title": "Vegetativo", "locked": true, "lockedReason": "previousModule", "completed": false}'::jsonb,
  'a module locked by the one before says so'
);
select is(
  pg_temp.lesson_states(pg_temp.bia(), 'B'),
  '1.1L',
  'a locked track locks every lesson'
);
select is(
  public.academy_course(pg_temp.bia(), pg_temp.id('B')) -> 'course' -> 'modules' -> 0 ->> 'lockedReason',
  'level',
  'by level'
);
select throws_ok(
  format($$ select public.academy_save_progress(pg_temp.bia(), %L, 10) $$, pg_temp.id('b11')),
  'OGK01', null, 'a lesson of a locked track takes no progress'
);
select throws_ok(
  format($$ select public.academy_complete_lesson(pg_temp.bia(), %L) $$, pg_temp.id('a21')),
  'OGK01', null, 'a lesson of a locked module is not completed'
);
select throws_ok(
  format($$ select public.academy_lesson(pg_temp.bia(), %L) $$, pg_temp.id('a21')),
  'OGK01', null, 'a locked lesson''s page is locked'
);
select throws_ok(
  format($$ select public.academy_lesson(pg_temp.bia(), %L) $$, pg_temp.id('a22')),
  'OGA02', null, 'a lesson without video is not found'
);
select is(
  public.academy_video_access(pg_temp.bia(), gen_random_uuid(), pg_temp.id('va11b')),
  '{"outcome": "unauthorized"}'::jsonb,
  'the video needs an open session'
);

insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
values ('ac000000-0000-4000-8000-0000000000a1', pg_temp.bia(), false, now(), now() + interval '7 days');

select is(
  public.academy_video_access(pg_temp.bia(), 'ac000000-0000-4000-8000-0000000000a1', pg_temp.id('va21')) ->> 'outcome',
  'locked',
  'the video of a locked lesson is locked'
);
select is(
  public.academy_video_access(pg_temp.bia(), 'ac000000-0000-4000-8000-0000000000a1', pg_temp.id('va11')) ->> 'outcome',
  'not-found',
  'a replaced video is never served'
);
select is(
  public.academy_video_access(pg_temp.bia(), 'ac000000-0000-4000-8000-0000000000a1', pg_temp.id('va11b')) - 'lessonId',
  jsonb_build_object('outcome', 'open', 'objectKey', 'vid/' || pg_temp.id('va11b'), 'sizeBytes', 6000000),
  'the lesson''s ready video is open'
);

-- Progress.
select is(
  public.academy_lesson(pg_temp.bia(), pg_temp.id('a11')) -> 'lesson',
  jsonb_build_object(
    'id', pg_temp.id('a11'), 'number', '1.1', 'title', 'a11', 'summary', '',
    'teacher', jsonb_build_object('nickname', 'mestre_leo'),
    'module', jsonb_build_object('id', pg_temp.id('A1'), 'number', 1, 'title', 'Germinação'),
    'course', jsonb_build_object('id', pg_temp.id('A'), 'title', 'Fundamentos',
      'progress', jsonb_build_object('completedLessons', 0, 'lessons', 4, 'percent', 0)),
    'durationSeconds', 100, 'positionSeconds', 0, 'completed', false, 'supportText', null,
    'siblings', jsonb_build_array(
      jsonb_build_object('id', pg_temp.id('a11'), 'number', '1.1', 'title', 'a11', 'durationSeconds', 100, 'positionSeconds', 0, 'completed', false, 'locked', false),
      jsonb_build_object('id', pg_temp.id('a12'), 'number', '1.2', 'title', 'a12', 'durationSeconds', 100, 'positionSeconds', 0, 'completed', false, 'locked', false)
    ),
    'nextModule', jsonb_build_object('id', pg_temp.id('A2'), 'number', 2, 'title', 'Vegetativo', 'locked', true, 'lessons', jsonb_build_array(
      jsonb_build_object('id', pg_temp.id('a21'), 'number', '1.3', 'title', 'a21', 'durationSeconds', 200, 'positionSeconds', 0, 'completed', false, 'locked', true),
      jsonb_build_object('id', pg_temp.id('r1lesson'), 'number', '1.4', 'title', 'Rega', 'durationSeconds', 641, 'positionSeconds', 0, 'completed', false, 'locked', true)
    )),
    'next', jsonb_build_object('id', pg_temp.id('a12'), 'number', '1.2', 'title', 'a12', 'locked', false),
    'videoUrl', '/academy/videos/' || pg_temp.id('va11b')
  ),
  'an open lesson answers its page and its video'
);
select ok(
  exists (select 1 from public.academy_lesson_progress where user_id = pg_temp.bia() and lesson_id = pg_temp.id('a11')),
  'opening a lesson marks it started'
);
select is(
  public.academy_tracks(pg_temp.bia()) -> 'continue',
  'null'::jsonb,
  'a lesson only opened is not continued'
);
select throws_ok(
  format($$ select public.academy_save_progress(pg_temp.bia(), %L, -1) $$, pg_temp.id('a11')),
  'OGA06', null, 'a position is not negative'
);
select is(
  public.academy_save_progress(pg_temp.bia(), pg_temp.id('a11'), 50),
  '{"positionSeconds": 50, "furthestSeconds": 30, "completed": false, "xpGained": 0, "courseCompleted": false}'::jsonb,
  'a jump ahead moves the furthest point by at most twice the time passed plus 30 seconds'
);
select pg_temp.age(pg_temp.bia(), 'a11', interval '1 minute');
select is(
  public.academy_save_progress(pg_temp.bia(), pg_temp.id('a11'), 50),
  '{"positionSeconds": 50, "furthestSeconds": 50, "completed": false, "xpGained": 0, "courseCompleted": false}'::jsonb,
  'a report keeps the place'
);
select is(
  public.academy_save_progress(pg_temp.bia(), pg_temp.id('a11'), 20),
  '{"positionSeconds": 20, "furthestSeconds": 50, "completed": false, "xpGained": 0, "courseCompleted": false}'::jsonb,
  'going back never lowers the furthest point'
);
select is(
  public.academy_tracks(pg_temp.bia()) -> 'continue',
  jsonb_build_object(
    'courseId', pg_temp.id('A'), 'courseTitle', 'Fundamentos', 'lessonId', pg_temp.id('a11'), 'lessonNumber', '1.1',
    'lessonTitle', 'a11', 'moduleNumber', 1, 'moduleTitle', 'Germinação', 'teacher', jsonb_build_object('nickname', 'mestre_leo'),
    'positionSeconds', 20, 'durationSeconds', 100
  ),
  'the member continues where it stopped'
);
select is(
  public.academy_save_progress(pg_temp.bia(), pg_temp.id('a11'), 500) ->> 'completed',
  'false',
  'a jump to the end is not watched'
);
select pg_temp.age(pg_temp.bia(), 'a11', interval '1 minute');
select is(
  public.academy_save_progress(pg_temp.bia(), pg_temp.id('a11'), 500),
  '{"positionSeconds": 100, "furthestSeconds": 100, "completed": true, "xpGained": 2, "courseCompleted": false}'::jsonb,
  'from 90 % the lesson is watched and gives 2 XP'
);
select is(
  public.academy_save_progress(pg_temp.bia(), pg_temp.id('a11'), 10),
  '{"positionSeconds": 10, "furthestSeconds": 100, "completed": true, "xpGained": 0, "courseCompleted": false}'::jsonb,
  'a completed lesson only moves its resume point, and gives no XP again'
);
select is(
  (public.academy_tracks(pg_temp.bia()) -> 'continue' ->> 'lessonTitle'),
  'a12',
  'after a completed lesson the member continues with the next one'
);
select is(
  public.academy_course(pg_temp.bia(), pg_temp.id('A')) -> 'course' ->> 'nextLessonId',
  pg_temp.id('a12')::text,
  '«Continuar» opens the continued lesson'
);
select is(
  public.academy_complete_lesson(pg_temp.bia(), pg_temp.id('a12')) ->> 'xpGained',
  '2',
  '«Concluir aula» completes the lesson'
);
select is(
  public.academy_complete_lesson(pg_temp.bia(), pg_temp.id('a12')) ->> 'xpGained',
  '0',
  'completing twice gives nothing'
);
select is(
  pg_temp.lesson_states(pg_temp.bia(), 'A'),
  '1.1C 1.2C 1.3 1.4',
  'module 1 completed opens module 2'
);
select is(
  public.academy_complete_lesson(pg_temp.bia(), pg_temp.id('a21')) - 'positionSeconds' - 'furthestSeconds',
  '{"completed": true, "xpGained": 2, "courseCompleted": false}'::jsonb,
  'the course is not completed while a lesson is left'
);
select is(
  public.academy_complete_lesson(pg_temp.bia(), pg_temp.id('r1lesson')) - 'positionSeconds' - 'furthestSeconds',
  '{"completed": true, "xpGained": 17, "courseCompleted": true}'::jsonb,
  'the last lesson completes the course: 2 + 15 XP'
);
select is(
  (select xp from public.account_access where user_id = pg_temp.bia()),
  40 + 2 + 2 + 2 + 17,
  'the XP is added to the account in the same transaction'
);
select is(
  (select level_id from public.account_access where user_id = pg_temp.bia()),
  'novato',
  'below 100 XP the level stays'
);
select is(
  (select array_agg(source || ':' || delta order by id) from public.xp_events where user_id = pg_temp.bia()),
  array['academy_lesson:2', 'academy_lesson:2', 'academy_lesson:2', 'academy_lesson:2', 'academy_course:15'],
  'one XP event per lesson and per course'
);
select throws_ok(
  format($$ insert into public.xp_events (user_id, source, delta, ref) values (%L, 'academy_course', 15, %L) $$, pg_temp.bia(), pg_temp.id('A')::text),
  '23505', null, 'the database refuses a second reward of the same course'
);
select is(
  public.academy_course(pg_temp.bia(), pg_temp.id('A')) -> 'course' -> 'progress',
  '{"completedLessons": 4, "lessons": 4, "percent": 100}'::jsonb,
  'the course is at 100 %'
);

-- A new lesson after the course was completed gives its own 2 XP, never the course's again.
select pg_temp.add_lesson('A2', 'a23');
select pg_temp.keep('va23', pg_temp.give_video('a23', 100));
select is(
  public.academy_course(pg_temp.bia(), pg_temp.id('A')) -> 'course' -> 'progress',
  '{"completedLessons": 4, "lessons": 5, "percent": 80}'::jsonb,
  'a new lesson shows as not completed'
);
select is(
  public.academy_complete_lesson(pg_temp.bia(), pg_temp.id('a23')) ->> 'xpGained',
  '2',
  'the course''s 15 XP are given once'
);

-- Level promotion follows access_promote.
update public.account_access set xp = 90 where user_id = pg_temp.caio();
update public.account_access set level_id = 'aluno' where user_id = pg_temp.caio();
select public.academy_admin_update_track(pg_temp.ana(), pg_temp.id('T2'), pg_temp.version('academy_tracks', pg_temp.id('T2')), '{"levelId": "aluno"}');
select public.academy_complete_lesson(pg_temp.caio(), pg_temp.id('b11'));
select is(
  (select row(xp, level_id)::text from public.account_access where user_id = pg_temp.caio()),
  row(107, 'aluno')::text,
  'a lesson and a course of one lesson give 17 XP; the level follows the XP as access does'
);
select throws_ok(
  format($$ select public.academy_complete_lesson(pg_temp.bia(), %L) $$, pg_temp.id('a22')),
  'OGA02', null, 'a lesson with no video is not completed'
);

-- Free progression («Tudo livre»).
select public.academy_admin_update_course(pg_temp.ana(), pg_temp.id('A'), pg_temp.version('academy_courses', pg_temp.id('A')), '{"progression": "free"}');
select is(
  pg_temp.lesson_states(pg_temp.caio(), 'A'),
  '1.1 1.2 1.3 1.4 1.5',
  'a free course opens every module'
);
select throws_ok(
  format($$ select public.academy_admin_update_course(pg_temp.ana(), %L, %s, '{"progression": "modules_in_order"}') $$,
         pg_temp.id('A'), pg_temp.version('academy_courses', pg_temp.id('A'))),
  'OGA06', null, 'the progression is written as the contract writes it'
);

-- The admin's overview --------------------------------------------------------------------

select pg_temp.keep('R5', (public.academy_request_video(pg_temp.leo(), pg_temp.id('A'), pg_temp.id('A1'), 'Clima', '', 600, 100000000, false, pg_temp.ceiling()) -> 'request' ->> 'id')::uuid);
select pg_temp.keep('R6', (public.academy_request_video(pg_temp.leo(), pg_temp.id('A'), pg_temp.id('A1'), 'Vento', '', 600, 100000000, false, pg_temp.ceiling()) -> 'request' ->> 'id')::uuid);
select public.academy_admin_approve_request(pg_temp.ana(), pg_temp.id('R6'), pg_temp.ceiling());

select is(
  public.academy_admin_overview(pg_temp.ana(), pg_temp.ceiling()) -> 'space',
  jsonb_build_object('usedBytes', 12000000 + 6000000 * 6, 'ceilingBytes', 6000000000, 'paused', false, 'storedSeconds', 641 + 100 * 5 + 200),
  'the space counts the ready videos, never the failed or deleted ones'
);
select is(
  (select array_agg(r ->> 'title' order by n) from jsonb_array_elements(public.academy_admin_overview(pg_temp.ana(), pg_temp.ceiling()) -> 'requests') with ordinality x(r, n)),
  array['Clima', 'Vento'],
  'the management lists the pending requests, then the approved ones'
);
select is(
  public.academy_admin_overview(pg_temp.ana(), pg_temp.ceiling()) -> 'tracks' -> 1 -> 'courses' -> 0,
  jsonb_build_object(
    'id', pg_temp.id('A'), 'title', 'Fundamentos', 'status', 'published', 'teacher', jsonb_build_object('nickname', 'mestre_leo'),
    'lessons', 7, 'lessonsWithVideo', 5
  ),
  'each course counts its lessons, drafts included, and those with video'
);
select is(
  public.academy_admin_overview(pg_temp.ana(), pg_temp.ceiling()) -> 'looseCourses',
  jsonb_build_array(jsonb_build_object('id', pg_temp.id('D'), 'title', 'Vazio', 'status', 'draft', 'teacher', null, 'lessons', 0, 'lessonsWithVideo', 0)),
  'the courses outside a track'
);
select ok(
  (public.academy_admin_overview(pg_temp.ana(), pg_temp.ceiling()) -> 'teachers') @> jsonb_build_array(
    jsonb_build_object('id', pg_temp.leo(), 'nickname', 'mestre_leo'),
    jsonb_build_object('id', pg_temp.duda(), 'nickname', 'duda_ac'),
    jsonb_build_object('id', pg_temp.ana(), 'nickname', 'ana_ac')
  )
  and not ((public.academy_admin_overview(pg_temp.ana(), pg_temp.ceiling()) -> 'teachers') @> jsonb_build_array(jsonb_build_object('id', pg_temp.bia(), 'nickname', 'bia_ac'))),
  'the teachers are the Mestres and the admins, never a member'
);
select pg_temp.make_user('ac000000-0000-4000-8000-000000000006', null);
insert into public.user_roles (user_id, role_id) values
  ('ac000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000001');
select ok(
  not exists (
    select 1 from jsonb_array_elements(public.academy_admin_overview(pg_temp.ana(), pg_temp.ceiling()) -> 'teachers') t
    where t ->> 'nickname' is null or t ->> 'id' = 'ac000000-0000-4000-8000-000000000006'
  ),
  'an admin with no nickname is left out of the teachers, whose nicknames are always text (20270101180000)'
);
select is(
  jsonb_typeof(public.academy_admin_overview(pg_temp.ana(), pg_temp.ceiling()) -> 'supportTexts'),
  'array',
  'the management lists the Biblioteca texts a course may name'
);
select is(
  (select array_agg(l ->> 'number' || ':' || (l ->> 'visible') order by n1, n2)
   from jsonb_array_elements(public.academy_admin_course(pg_temp.ana(), pg_temp.id('A')) -> 'course' -> 'modules') with ordinality m(x, n1),
        jsonb_array_elements(m.x -> 'lessons') with ordinality l(l, n2)),
  array['1.1:true', '1.2:true', '1.3:false', '1.4:true', '1.5:false', '1.6:true', '1.7:true'],
  'the admin sees every lesson, and whether members see it'
);

-- Expiry.
update public.academy_video_requests set expires_at = now() - interval '1 minute' where id = pg_temp.id('R6');
select is(
  public.academy_request_json((select r from public.academy_video_requests r where id = pg_temp.id('R6'))) ->> 'status',
  'expired',
  'an approved request past its expiry with no reservation reads as expired'
);
select throws_ok(
  format($$ select public.academy_reserve_upload(pg_temp.leo(), %L, 12000000, 600, 1280, 720, 5242880, pg_temp.ceiling()) $$, pg_temp.id('R6')),
  'OGK05', null, 'an expired approval takes no reservation'
);
select throws_ok(
  format($$ select public.academy_cancel_request(pg_temp.leo(), %L) $$, pg_temp.id('R6')),
  'OGK06', null, 'an expired request is closed'
);
select is(public.academy_expire_requests(), 1, 'the hourly job records the expiry');
select is(
  (select row(r.status, l.id is null)::text from public.academy_video_requests r left join public.academy_lessons l on l.id = r.lesson_id where r.id = pg_temp.id('R6')),
  row('expired', true)::text,
  'and removes the empty draft lesson'
);

-- Deleting --------------------------------------------------------------------------------

select throws_ok(
  format($$ select public.academy_admin_delete_lesson(pg_temp.ana(), %L, 99) $$, pg_temp.id('a23')),
  'OGA05', null, 'a lesson is deleted against its version'
);
select public.academy_admin_delete_lesson(pg_temp.ana(), pg_temp.id('a23'), pg_temp.version('academy_lessons', pg_temp.id('a23')));
select is(
  (select state from public.academy_videos where id = pg_temp.id('va23')),
  'deleted',
  'a deleted lesson''s video is deleted'
);
select throws_ok(
  format($$ select public.academy_admin_delete_video(pg_temp.ana(), %L) $$, pg_temp.id('vc11')),
  'OGK12', null, 'the last lesson members see of a published course keeps its video'
);
select throws_ok(
  format($$ select public.academy_admin_delete_lesson(pg_temp.ana(), %L, %s) $$, pg_temp.id('c11'), pg_temp.version('academy_lessons', pg_temp.id('c11'))),
  'OGK12', null, 'and is not deleted'
);
select throws_ok(
  format($$ select public.academy_admin_delete_module(pg_temp.ana(), %L, 1) $$, pg_temp.id('C1')),
  'OGK12', null, 'nor is its module'
);
select throws_ok(
  format($$ select public.academy_admin_delete_module(pg_temp.ana(), %L, null) $$, pg_temp.id('C1')),
  'OGK12', null, 'a module delete with no version skips the version and still keeps the last lesson'
);
select public.academy_admin_set_course_status(pg_temp.ana(), pg_temp.id('C'), 'draft');
select is(
  public.academy_admin_delete_video(pg_temp.ana(), pg_temp.id('vc11')),
  jsonb_build_object('videoId', pg_temp.id('vc11'), 'state', 'deleted'),
  'a draft course''s video is taken off'
);
select is(
  (select video_id from public.academy_lessons where id = pg_temp.id('c11')),
  null,
  'leaving the lesson without video'
);
select throws_ok(
  format($$ select public.academy_admin_delete_track(pg_temp.ana(), %L, 99) $$, pg_temp.id('T3')),
  'OGA05', null, 'a track delete with a version still checks it'
);
-- academy v1's deletes carry no body, so the Worker passes no version (20270101150900).
select public.academy_admin_delete_track(pg_temp.ana(), pg_temp.id('T3'), null);
select is(
  (select track_id from public.academy_courses where id = pg_temp.id('C')),
  null,
  'a deleted track leaves its courses loose'
);
select throws_ok(
  format($$ select public.academy_admin_delete_course(pg_temp.ana(), %L, 99) $$, pg_temp.id('B')),
  'OGA05', null, 'a course delete with a version still checks it'
);
select public.academy_admin_delete_course(pg_temp.ana(), pg_temp.id('B'), null);
select is(
  (select state from public.academy_videos where id = pg_temp.id('vb11')),
  'deleted',
  'a deleted course''s videos are deleted'
);
select ok(
  exists (select 1 from public.xp_events where user_id = pg_temp.caio() and source = 'academy_course' and ref = pg_temp.id('B')::text),
  'the XP stays when the course goes'
);

-- Cron --------------------------------------------------------------------------------------

select is(
  (select array_agg(x ->> 'id' order by x ->> 'id') from jsonb_array_elements(public.academy_videos_due(100) -> 'remove') x),
  (select array_agg(id::text order by id::text) from public.academy_videos where state in ('deleted', 'failed')),
  'the deleted and failed videos are due for removal'
);
select is(
  public.academy_video_forget(array[pg_temp.id('V2'), pg_temp.id('va11b')]),
  1,
  'only a deleted or failed video is marked removed'
);
update public.academy_videos set created_at = now() - interval '25 hours' where id = pg_temp.id('V1');
select pg_temp.keep('V4', (public.academy_admin_reserve_upload(pg_temp.ana(), pg_temp.id('c11'), 6000000, 100, 1280, 720, 5242880, pg_temp.ceiling()) ->> 'videoId')::uuid);
update public.academy_videos set created_at = now() - interval '25 hours' where id = pg_temp.id('V4');
select is(
  public.academy_videos_due(100) -> 'stale',
  jsonb_build_array(jsonb_build_object('id', pg_temp.id('V4'), 'objectKey', 'vid/' || pg_temp.id('V4'), 'uploadId', null)),
  'an upload older than 24 hours is stale'
);
select is(public.academy_expire_upload(pg_temp.id('V4')), 1, 'a stale upload is given up');
select is(public.academy_expire_upload(pg_temp.id('V1')), 0, 'a ready video is never given up');

-- Covers ----------------------------------------------------------------------------------

select throws_ok(
  $$ select public.media_image_create(pg_temp.leo(), 'ac000000-0000-4000-8000-0000000000c1', 'academy-cover', 'image/jpeg', 100, 10, 10) $$,
  'OGA01', null, 'only an admin sends a cover'
);
select is(public.media_academy_cover_allowed(pg_temp.ana()), true, 'an admin may send one');
select public.media_image_create(pg_temp.ana(), 'ac000000-0000-4000-8000-0000000000c1', 'academy-cover', 'image/jpeg', 100, 10, 10);
select throws_ok(
  format($$ select public.academy_admin_set_course_cover(pg_temp.ana(), %L, gen_random_uuid()) $$, pg_temp.id('A')),
  'OGD02', null, 'a cover is the admin''s own pending cover image'
);
select is(
  public.academy_admin_set_course_cover(pg_temp.ana(), pg_temp.id('A'), 'ac000000-0000-4000-8000-0000000000c1') -> 'course' ->> 'coverUrl',
  '/media/images/ac000000-0000-4000-8000-0000000000c1',
  'an admin sets the cover'
);
select is(
  public.media_image_readable(pg_temp.bia(), 'ac000000-0000-4000-8000-0000000000c1'),
  'image/jpeg',
  'a member who sees the course reads its cover'
);
select public.academy_admin_set_course_cover(pg_temp.ana(), pg_temp.id('A'), null);
select is(
  (select state from public.media_images where id = 'ac000000-0000-4000-8000-0000000000c1'),
  'deleted',
  'a removed cover is deleted'
);

-- Export and audit --------------------------------------------------------------------------

select is(
  jsonb_array_length(public.account_export(pg_temp.bia()) -> 'academyProgress'),
  4,
  'the export carries the progress of the lessons that remain'
);
select is(
  public.account_export(pg_temp.bia()) -> 'academyCourseCompletions' -> 0 ->> 'course',
  pg_temp.id('A')::text,
  'and the completed courses'
);
select is(
  (select jsonb_agg(x ->> 'status' order by x ->> 'title') from jsonb_array_elements(public.account_export(pg_temp.leo()) -> 'academyVideoRequests') x),
  '["pending", "cancelled", "refused", "uploaded", "expired"]'::jsonb,
  'a Mestre''s export carries the requests'
);
select ok(
  public.account_export(pg_temp.bia()) ? 'academyLive',
  'the export keeps the live classes beside the courses'
);
select fk_ok(
  'public', 'academy_live_classes', 'course_id',
  'public', 'academy_courses', 'id',
  'a live class names its course by key'
);
select ok(
  (select count(*) from public.access_audit_log where action like 'academy.%' and actor_id = pg_temp.ana()) > 20,
  'every admin act is audited'
);

-- Erasure: the course stays without its teacher.
select public.account_erase(pg_temp.leo());
select is(
  (select teacher_id from public.academy_courses where id = pg_temp.id('A')),
  null,
  'an erased teacher leaves the course'
);

select * from finish();

rollback;
