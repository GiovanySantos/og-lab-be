-- The recorded courses of the Academia OG (20261212150000 and
-- 20261212150100): who may manage and who may watch, the courses and their
-- lessons, the cover, opening a lesson, what counts as progress, completing
-- and undoing, the checks of a piece of video and the audit rows.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(74);

-- Only this file's accounts and courses.
delete from auth.users;
delete from public.academy_courses;

create function pg_temp.make_user(p_id uuid, p_active boolean)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_id::text || '@example.com', '{"provider":"email"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, p_active);
$$;

-- An admin, two members and an inactive account.
select pg_temp.make_user('c0000000-0000-4000-8000-000000000001', true);
select pg_temp.make_user('c0000000-0000-4000-8000-000000000002', true);
select pg_temp.make_user('c0000000-0000-4000-8000-000000000003', true);
select pg_temp.make_user('c0000000-0000-4000-8000-000000000004', false);

insert into public.user_roles (user_id, role_id)
values ('c0000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001');

-- Mestre, who created content until 2026-12-12.
insert into public.user_roles (user_id, role_id)
values ('c0000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000301');

create function pg_temp.admin() returns uuid language sql immutable as $$ select 'c0000000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.member() returns uuid language sql immutable as $$ select 'c0000000-0000-4000-8000-000000000002'::uuid $$;

create temporary table made (name text primary key, id uuid not null) on commit drop;

create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from pg_temp.made where name = p_name $$;

-- Adds a lesson to a course and keeps its id under p_name.
create function pg_temp.add_lesson(p_course text, p_name text, p_seconds integer)
returns void
language plpgsql
as $$
declare
  v_course jsonb;
begin
  v_course := public.academy_admin_add_lesson(
    pg_temp.admin(), pg_temp.id(p_course), p_name, 'file_' || rpad(p_name, 12, '0'), p_name || '.mp4', p_seconds
  );
  insert into pg_temp.made values (p_name, (v_course -> 'lessons' -> -1 ->> 'id')::uuid);
end;
$$;

-- Moves a member's last report back in time.
create function pg_temp.age(p_lesson text, p_interval interval)
returns void
language sql
as $$
  update public.academy_lesson_progress
  set counted_at = clock_timestamp() - p_interval
  where user_id = pg_temp.member() and lesson_id = pg_temp.id(p_lesson);
$$;

create function pg_temp.titles(p_course jsonb)
returns text
language sql
as $$
  select string_agg(x ->> 'title', ' ' order by n) from jsonb_array_elements(p_course -> 'lessons') with ordinality as l(x, n);
$$;

-- The rule: nobody creates content in the Academia OG but admins.

select is(
  public.access_decide('c0000000-0000-4000-8000-000000000003', 'academia', 'create-content') ->> 'allowed',
  'false',
  'Mestre no longer creates content in the Academia OG'
);
select is(
  (select count(*)::integer from public.access_rules where target_id = 'academia' and action = 'create-content'),
  0,
  'the rule left allowing no one is gone'
);

-- Management: the gate.

select throws_ok(
  $$ select public.academy_admin_list_courses(pg_temp.member()) $$,
  'OGA01', null, 'a member does not list the courses of the management'
);
select throws_ok(
  $$ select public.academy_admin_create_course('c0000000-0000-4000-8000-000000000003', 'X', '', null) $$,
  'OGA01', null, 'Mestre does not create a course'
);

-- Creating.

select is(
  public.academy_admin_create_course(pg_temp.admin(), 'Fundamentos', 'A base.', '/9j/2Q==') - 'id'::text - 'coverVersion'::text,
  '{"title": "Fundamentos", "description": "A base.", "status": "draft", "lessons": []}'::jsonb,
  'a course is created as a draft with no lesson'
);
insert into pg_temp.made select 'A', id from public.academy_courses where title = 'Fundamentos';

select is(
  public.academy_admin_create_course(pg_temp.admin(), 'Solo vivo', '', null) -> 'coverVersion',
  'null'::jsonb,
  'a course may have no cover and no description'
);
insert into pg_temp.made select 'B', id from public.academy_courses where title = 'Solo vivo';

select is(
  public.academy_admin_get_cover(pg_temp.admin(), pg_temp.id('A')) ->> 'jpegBase64',
  '/9j/2Q==',
  'an admin reads the cover of a draft'
);
select throws_ok(
  $$ select public.academy_admin_get_cover(pg_temp.admin(), pg_temp.id('B')) $$,
  'OGA02', null, 'no cover is not found'
);
select throws_ok(
  $$ select public.academy_admin_create_course(pg_temp.admin(), 'X', '', 'iVBORw0KGgo=') $$,
  '23514', null, 'the database refuses bytes that are not a JPEG'
);

-- Publishing and lessons.

select throws_ok(
  $$ select public.academy_admin_set_course_status(pg_temp.admin(), pg_temp.id('A'), 'published') $$,
  'OGC01', null, 'a course with no lesson is not published'
);
select throws_ok(
  $$ select public.academy_admin_add_lesson(pg_temp.admin(), gen_random_uuid(), 'X', 'file_0000000', 'x.mp4', 10) $$,
  'OGA02', null, 'a lesson needs its course'
);

select pg_temp.add_lesson('A', 'a1', 100);
select pg_temp.add_lesson('A', 'a2', 1000);
select pg_temp.add_lesson('A', 'a3', 600);
select pg_temp.add_lesson('B', 'b1', 100);

select is(
  public.academy_admin_course_json(pg_temp.id('A')) -> 'lessons' -> 0,
  jsonb_build_object(
    'id', pg_temp.id('a1'), 'title', 'a1', 'durationSeconds', 100, 'videoName', 'a1.mp4', 'fileId', 'file_a10000000000'
  ),
  'a lesson keeps its file''s id, name and length'
);
select is(
  pg_temp.titles(public.academy_admin_course_json(pg_temp.id('A'))),
  'a1 a2 a3',
  'a new lesson goes to the end'
);
select throws_ok(
  $$ select public.academy_admin_add_lesson(pg_temp.admin(), pg_temp.id('A'), 'X', 'https://drive', 'x.mp4', 10) $$,
  '23514', null, 'a link is never stored as a file''s id'
);

-- A draft does not exist for members, admins included.

select is(
  public.academy_list_courses(pg_temp.member()),
  '{"courses": [], "continue": null}'::jsonb,
  'members see no draft'
);
select throws_ok(
  $$ select public.academy_get_course(pg_temp.admin(), pg_temp.id('A')) $$,
  'OGA02', null, 'a draft is not found on a member route, for an admin too'
);
select throws_ok(
  $$ select public.academy_get_cover(pg_temp.member(), pg_temp.id('A')) $$,
  'OGA02', null, 'the cover of a draft is not found'
);
select throws_ok(
  $$ select public.academy_open_lesson(pg_temp.member(), pg_temp.id('a1')) $$,
  'OGA02', null, 'a lesson of a draft does not open'
);

select is(
  public.academy_admin_set_course_status(pg_temp.admin(), pg_temp.id('A'), 'published') ->> 'status',
  'published',
  'a course with lessons is published'
);
select lives_ok(
  $$ select public.academy_admin_set_course_status(pg_temp.admin(), pg_temp.id('A'), 'published') $$,
  'publishing a published course again is accepted'
);
select is(
  (select count(*)::integer from public.access_audit_log
    where action = 'course_published' and details ->> 'courseId' = pg_temp.id('A')::text),
  1,
  'and writes no second audit row'
);

-- What a member reads.

select is(
  public.academy_list_courses(pg_temp.member()),
  jsonb_build_object(
    'courses', jsonb_build_array(jsonb_build_object(
      'id', pg_temp.id('A'), 'title', 'Fundamentos', 'lessonCount', 3, 'completedLessonCount', 0,
      'progress', '{"status": "notStarted", "percent": 0}'::jsonb
    )),
    'continue', null
  ),
  'a published course nobody opened is not started'
);
select is(
  public.academy_get_course(pg_temp.member(), pg_temp.id('A')) -> 'lessons' -> 1,
  jsonb_build_object('id', pg_temp.id('a2'), 'title', 'a2', 'durationSeconds', 1000, 'positionSeconds', 0, 'completed', false),
  'a lesson never says which file it is to a member'
);
select is(
  public.academy_get_cover(pg_temp.member(), pg_temp.id('A')) ->> 'jpegBase64',
  '/9j/2Q==',
  'a member reads the cover of a published course'
);
select throws_ok(
  $$ select public.academy_list_courses('c0000000-0000-4000-8000-000000000004') $$,
  'OGA01', null, 'an inactive account sees nothing'
);

insert into public.account_overrides (user_id, target_id, action, effect, reason, created_by)
values ('c0000000-0000-4000-8000-000000000003', 'academia', 'view', 'deny', 'test', pg_temp.admin());

select throws_ok(
  $$ select public.academy_get_course('c0000000-0000-4000-8000-000000000003', pg_temp.id('A')) $$,
  'OGA01', null, 'the rule of the Academia OG decides who sees the courses'
);

-- Opening a lesson.

select is(public.academy_open_lesson(pg_temp.member(), pg_temp.id('a1')), 1, 'a member opens a lesson');
select is(
  public.academy_list_courses(pg_temp.member()) -> 'courses' -> 0 -> 'progress',
  '{"status": "inProgress", "percent": 0}'::jsonb,
  'an opened lesson starts its course'
);
select is(
  public.academy_list_courses(pg_temp.member()) -> 'continue',
  'null'::jsonb,
  'a lesson only opened is not yet one to continue'
);
select is(
  (select count(*)::integer from public.content_views where kind = 'lesson' and item_id = pg_temp.id('a1')::text),
  1,
  'opening records one view'
);

-- Progress: what counts.

select throws_ok(
  $$ select public.academy_report_progress(pg_temp.member(), pg_temp.id('a1'), 86401, '[]') $$,
  'OGA06', null, 'a position past a day is invalid'
);
select throws_ok(
  $$ select public.academy_report_progress(pg_temp.member(), pg_temp.id('a1'), 0, '{}') $$,
  'OGA06', null, 'the stretches are a list'
);
select throws_ok(
  $$ select public.academy_report_progress(pg_temp.member(), pg_temp.id('b1'), 0, '[]') $$,
  'OGA02', null, 'no progress in a draft'
);

select is(
  public.academy_report_progress(pg_temp.member(), pg_temp.id('a2'), 14.6, '[{"from": 0, "to": 14.6}]'),
  '{"positionSeconds": 15, "completed": false}'::jsonb,
  'a report keeps the position, whole, and what was played'
);
select is(
  (select stretches from public.academy_lesson_progress where user_id = pg_temp.member() and lesson_id = pg_temp.id('a2')),
  '{[0.0,14.6)}'::nummultirange,
  'the stretch is stored'
);

select pg_temp.age('a2', interval '10 seconds');
select public.academy_report_progress(pg_temp.member(), pg_temp.id('a2'), 900, '[{"from": 10, "to": 900}]');

select ok(
  (
    select public.academy_stretches_seconds(stretches) between 64.6 and 65.6
    from public.academy_lesson_progress
    where user_id = pg_temp.member() and lesson_id = pg_temp.id('a2')
  ),
  'new seconds count only up to twice the time since the last report plus 30'
);
select is(
  (
    select position_seconds from public.academy_lesson_progress
    where user_id = pg_temp.member() and lesson_id = pg_temp.id('a2')
  ),
  900,
  'the position goes where the member went'
);

select pg_temp.age('a2', interval '1 hour');
select is(
  public.academy_report_progress(pg_temp.member(), pg_temp.id('a2'), 5000, '[{"from": 950, "to": 5000}]'),
  '{"positionSeconds": 1000, "completed": false}'::jsonb,
  'position and stretches are cut to the lesson''s length'
);
select ok(
  (
    select upper(stretches) = 1000 and lower(stretches) = 0
    from public.academy_lesson_progress
    where user_id = pg_temp.member() and lesson_id = pg_temp.id('a2')
  ),
  'nothing is stored past the end'
);

select pg_temp.age('a2', interval '1 hour');
select is(
  public.academy_report_progress(pg_temp.member(), pg_temp.id('a2'), 700, '[{"from": 60, "to": 700}]') -> 'completed',
  'false'::jsonb,
  'what was jumped over does not count'
);
select is(
  public.academy_list_courses(pg_temp.member()) -> 'continue',
  jsonb_build_object(
    'courseId', pg_temp.id('A'), 'courseTitle', 'Fundamentos', 'lessonId', pg_temp.id('a2'), 'lessonTitle', 'a2',
    'lessonNumber', 2, 'lessonCount', 3, 'positionSeconds', 700, 'durationSeconds', 1000
  ),
  'the member continues the lesson last reported'
);

select pg_temp.age('a2', interval '1 hour');
select is(
  public.academy_report_progress(pg_temp.member(), pg_temp.id('a2'), 850, '[{"from": 700, "to": 850}]'),
  '{"positionSeconds": 850, "completed": true}'::jsonb,
  'the lesson completes at 90 percent played'
);
select is(
  (
    select completion || ' ' || stretches::text
    from public.academy_lesson_progress
    where user_id = pg_temp.member() and lesson_id = pg_temp.id('a2')
  ),
  'watched {}',
  'completed as watched, its stretches are dropped'
);
select is(
  (select progress::integer from public.content_views where kind = 'lesson' and item_id = pg_temp.id('a2')::text),
  100,
  'and the day''s view reads the whole lesson'
);
select is(
  public.academy_list_courses(pg_temp.member()) -> 'continue' ->> 'lessonTitle',
  'a3',
  'after a completed lesson the next one is what to continue'
);
select is(
  public.academy_report_progress(pg_temp.member(), pg_temp.id('a2'), 20, '[{"from": 0, "to": 20}]'),
  '{"positionSeconds": 20, "completed": true}'::jsonb,
  'watching again moves the position and keeps the lesson completed'
);

-- At most 200 stretches, the longest ones.

insert into public.academy_lesson_progress (user_id, lesson_id, stretches, counted_at)
select
  pg_temp.member(),
  pg_temp.id('a3'),
  range_agg(numrange(n * 2, n * 2 + case when n = 7 then 0.1 else 1 end)),
  clock_timestamp() - interval '1 hour'
from generate_series(0, 199) as n;

select public.academy_report_progress(pg_temp.member(), pg_temp.id('a3'), 0, '[{"from": 500, "to": 520}]');

select is(
  (
    select (select count(*)::integer from unnest(stretches)) || ' ' || (stretches @> 14.05) || ' ' || (stretches @> 510.0)
    from public.academy_lesson_progress
    where user_id = pg_temp.member() and lesson_id = pg_temp.id('a3')
  ),
  '200 false true',
  'past 200 stretches the shortest one is forgotten'
);

-- «Concluir aula» and undoing it.

select is(
  public.academy_set_completion(pg_temp.member(), pg_temp.id('a3'), true),
  '{"positionSeconds": 0, "completed": true}'::jsonb,
  'a member completes a lesson by hand'
);
select is(
  (
    select completion from public.academy_lesson_progress
    where user_id = pg_temp.member() and lesson_id = pg_temp.id('a3')
  ),
  'manual',
  'which is kept as manual'
);
select public.academy_set_completion(pg_temp.member(), pg_temp.id('a2'), true);
select is(
  (
    select completion from public.academy_lesson_progress
    where user_id = pg_temp.member() and lesson_id = pg_temp.id('a2')
  ),
  'watched',
  'a watched lesson never becomes manual'
);

select pg_temp.age('a3', interval '1 hour');
select public.academy_report_progress(pg_temp.member(), pg_temp.id('a3'), 590, '[{"from": 0, "to": 590}]');
select is(
  (
    select completion from public.academy_lesson_progress
    where user_id = pg_temp.member() and lesson_id = pg_temp.id('a3')
  ),
  'watched',
  'a manual completion becomes watched once 90 percent is played'
);

select is(
  public.academy_list_courses(pg_temp.member()) -> 'courses' -> 0 -> 'progress',
  '{"status": "inProgress", "percent": 67}'::jsonb,
  'the percentage is the completed lessons, rounded'
);
select is(
  public.academy_list_courses(pg_temp.member()) -> 'continue',
  'null'::jsonb,
  'nothing to continue after the last lesson of a course'
);

select public.academy_set_completion(pg_temp.member(), pg_temp.id('a1'), true);
select is(
  public.academy_list_courses(pg_temp.member()) -> 'courses' -> 0 -> 'progress',
  '{"status": "completed", "percent": 100}'::jsonb,
  'every lesson completed is 100 percent'
);

select is(
  public.academy_set_completion(pg_temp.member(), pg_temp.id('a3'), false),
  '{"positionSeconds": 590, "completed": false}'::jsonb,
  'undoing keeps the position'
);
select is(
  (
    select (completion is null) || ' ' || (completed_at is null) || ' ' || stretches::text
    from public.academy_lesson_progress
    where user_id = pg_temp.member() and lesson_id = pg_temp.id('a3')
  ),
  'true true {}',
  'and forgets what was watched'
);

-- One piece of video: every check, in order.

insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
values (
  'c5000000-0000-4000-8000-000000000001', pg_temp.member(), false, now(), now() + interval '7 days'
);

select is(
  public.academy_video_access(pg_temp.member(), 'c5000000-0000-4000-8000-000000000001', pg_temp.id('a1')),
  '{"outcome": "open", "fileId": "file_a10000000000"}'::jsonb,
  'an open session of an account that may see the lesson reads its file'
);
select is(
  public.academy_video_access(pg_temp.member(), gen_random_uuid(), pg_temp.id('a1')),
  '{"outcome": "unauthorized"}'::jsonb,
  'a session that is not open reads nothing'
);
select is(
  public.academy_video_access(pg_temp.member(), 'c5000000-0000-4000-8000-000000000001', pg_temp.id('b1')),
  '{"outcome": "not-found"}'::jsonb,
  'a lesson of a draft reads nothing'
);

insert into public.account_overrides (user_id, target_id, action, effect, reason, created_by)
values (pg_temp.member(), 'academia', 'view', 'deny', 'test', pg_temp.admin());
select is(
  public.academy_video_access(pg_temp.member(), 'c5000000-0000-4000-8000-000000000001', pg_temp.id('a1')),
  '{"outcome": "forbidden"}'::jsonb,
  'an account that lost the Academia OG stops at the next piece'
);
delete from public.account_overrides where user_id = pg_temp.member();

update public.account_status
set must_change_password = true, temporary_password_expires_at = now() + interval '1 hour'
where user_id = pg_temp.member();
select is(
  public.academy_video_access(pg_temp.member(), 'c5000000-0000-4000-8000-000000000001', pg_temp.id('a1')),
  '{"outcome": "password-change-required"}'::jsonb,
  'a pending password change closes the video'
);
update public.account_status
set must_change_password = false, temporary_password_expires_at = null
where user_id = pg_temp.member();

-- Editing.

select is(
  pg_temp.titles(public.academy_admin_reorder_lessons(
    pg_temp.admin(), pg_temp.id('A'), array[pg_temp.id('a3'), pg_temp.id('a1'), pg_temp.id('a2')]
  )),
  'a3 a1 a2',
  'the lessons take their new order'
);
select throws_ok(
  $$ select public.academy_admin_reorder_lessons(pg_temp.admin(), pg_temp.id('A'), array[pg_temp.id('a3'), pg_temp.id('a1')]) $$,
  'OGA05', null, 'an order that misses a lesson is stale'
);
select throws_ok(
  $$ select public.academy_admin_reorder_lessons(
    pg_temp.admin(), pg_temp.id('A'), array[pg_temp.id('a3'), pg_temp.id('a1'), pg_temp.id('b1')]
  ) $$,
  'OGA05', null, 'an order with another course''s lesson is stale'
);

select public.academy_admin_update_lesson(pg_temp.admin(), pg_temp.id('a3'), 'a3', 'file_new_00000', 'novo.mp4', 400);
select is(
  (
    select position_seconds from public.academy_lesson_progress
    where user_id = pg_temp.member() and lesson_id = pg_temp.id('a3')
  ),
  400,
  'a shorter video keeps the progress, cut to the new length'
);
select is(
  (
    select details - 'courseId'::text - 'lessonId'::text from public.access_audit_log
    where action = 'course_lesson_edited'
    order by id desc
    limit 1
  ),
  '{"title": "a3", "videoChanged": true}'::jsonb,
  'the audit says the video changed, never which file it is'
);

select is(
  (
    with before as (select public.academy_admin_course_json(pg_temp.id('A')) ->> 'coverVersion' as version)
    select (
      public.academy_admin_update_course(pg_temp.admin(), pg_temp.id('A'), 'Fundamentos OG', 'A base.', false, null)
        ->> 'coverVersion'
    ) = version
    from before
  ),
  true,
  'renaming a course leaves its cover alone'
);
select is(
  public.academy_admin_update_course(pg_temp.admin(), pg_temp.id('A'), 'Fundamentos OG', 'A base.', true, null) -> 'coverVersion',
  'null'::jsonb,
  'the cover is removed only when asked'
);

-- Deleting.

select public.academy_admin_delete_lesson(pg_temp.admin(), pg_temp.id('a1'));
select public.academy_admin_delete_lesson(pg_temp.admin(), pg_temp.id('a2'));
select throws_ok(
  $$ select public.academy_admin_delete_lesson(pg_temp.admin(), pg_temp.id('a3')) $$,
  'OGC02', null, 'a published course keeps its last lesson'
);
select is(
  public.academy_admin_delete_lesson(pg_temp.admin(), pg_temp.id('b1')) -> 'lessons',
  '[]'::jsonb,
  'a draft may lose its last lesson'
);
select throws_ok(
  $$ select public.academy_admin_delete_lesson(pg_temp.admin(), pg_temp.id('b1')) $$,
  'OGA02', null, 'a deleted lesson is not found'
);
select is(public.academy_admin_delete_course(pg_temp.admin(), pg_temp.id('A')), 1, 'a course is deleted');
select is(
  (select count(*)::integer from public.academy_lesson_progress),
  0,
  'and everyone''s progress in it goes too'
);
select is(
  (select string_agg(distinct action, ' ' order by action) from public.access_audit_log where action like 'course_%'),
  'course_created course_deleted course_edited course_lesson_added course_lesson_deleted course_lesson_edited '
    || 'course_lessons_reordered course_published',
  'every management write is in the audit log'
);

select * from finish();

rollback;
