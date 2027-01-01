-- The deletes of academy v1 carry no body, so no `expectedVersion`
-- (contracts/academy/v1, «Requests»: «every other write (DELETE, …) none»),
-- while the delete functions of 20261231130000 compared `p_version` always,
-- so a delete without one answered OGA05. Replaced with their signatures: a
-- null `p_version` now skips the comparison, and a given one keeps it.
-- The Worker passes null (docs/decisions/2027-01-01-academy-courses-backend.md).
--
-- Additive: four functions replaced with their signatures, their grants kept.

-- Its courses stay, with no track.
create or replace function public.academy_admin_delete_track(p_actor uuid, p_track uuid, p_version integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_track public.academy_tracks;
begin
  perform public.access_require_admin(p_actor);
  perform pg_advisory_xact_lock(hashtext('academy_tracks'));

  select * into v_track from public.academy_tracks where id = p_track for update;

  if not found then
    raise exception 'no such track'
      using errcode = 'OGA02';
  end if;

  if p_version is not null and v_track.version is distinct from p_version then
    raise exception 'the track changed since it was read'
      using errcode = 'OGA05';
  end if;

  delete from public.academy_tracks where id = p_track;

  perform public.academy_audit(p_actor, 'academy.track_deleted', jsonb_build_object('trackId', p_track, 'title', v_track.title));

  return jsonb_build_object('id', p_track);
end;
$$;

-- Its modules, lessons, requests and everyone's progress go with it; its
-- videos and cover are deleted, and the hourly job removes their files.
create or replace function public.academy_admin_delete_course(p_actor uuid, p_course uuid, p_version integer)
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
  v_course := public.academy_lock_course(p_course, p_version is not null, p_version);

  delete from public.academy_courses where id = p_course;

  update public.media_images
  set state = 'deleted', deleted_at = now()
  where id = v_course.cover_image_id and state <> 'deleted';

  perform public.academy_audit(p_actor, 'academy.course_deleted', jsonb_build_object('courseId', p_course, 'title', v_course.title));

  return jsonb_build_object('id', p_course);
end;
$$;

create or replace function public.academy_admin_delete_module(p_actor uuid, p_module uuid, p_version integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_module public.academy_modules;
begin
  perform public.access_require_admin(p_actor);
  v_module := public.academy_lock_module(p_module, p_version is not null, p_version);
  perform public.academy_require_not_last(
    v_module.course_id, array(select id from public.academy_lessons where module_id = p_module)
  );

  delete from public.academy_modules where id = p_module;

  perform public.academy_audit(
    p_actor, 'academy.module_deleted', jsonb_build_object('courseId', v_module.course_id, 'moduleId', p_module, 'title', v_module.title)
  );

  return jsonb_build_object('course', public.academy_admin_course_json(v_module.course_id));
end;
$$;

create or replace function public.academy_admin_delete_lesson(p_actor uuid, p_lesson uuid, p_version integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_lesson public.academy_lessons;
begin
  perform public.access_require_admin(p_actor);
  v_lesson := public.academy_lock_lesson(p_lesson, p_version is not null, p_version);
  perform public.academy_require_not_last(v_lesson.course_id, array[p_lesson]);

  delete from public.academy_lessons where id = p_lesson;

  perform public.academy_audit(
    p_actor, 'academy.lesson_deleted', jsonb_build_object('courseId', v_lesson.course_id, 'lessonId', p_lesson, 'title', v_lesson.title)
  );

  return jsonb_build_object('course', public.academy_admin_course_json(v_lesson.course_id));
end;
$$;
