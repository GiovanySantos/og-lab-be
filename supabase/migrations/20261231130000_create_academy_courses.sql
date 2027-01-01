-- The recorded courses of the Academia OG (build spec of the thread
-- «Construir cursos gravados da Academia», 2026-12-31, sections 1 and 2;
-- docs/decisions/2026-12-31-academy-recorded-courses.md): tracks, courses,
-- modules and lessons, the lesson videos kept in R2 under vid/<id>, the
-- Mestres' video requests and the term they accept, the video limits, and
-- each member's progress and completed courses. Ported from PR #46
-- (20261212150100) without Google Drive, Zoom or bytea covers.
--
-- The backend reads and writes these tables only through the SECURITY
-- DEFINER functions below, under the service role; nobody else reaches them.
-- Every function decides the access again on each call: access_decide on the
-- area academia (view for members, create-content for the Mestres) or the
-- admin role (access_require_admin). Nothing is cached.
--
-- Errors: the codes the backend already maps, OGA01 forbidden, OGA02
-- not-found, OGA05 stale, OGA06 invalid-input and OGD02 image-unusable, and
-- the academy's own, OGK01 lesson-locked, OGK02 space-full, OGK03
-- module-full, OGK04 term-required, OGK05 request-expired, OGK06
-- request-state, OGK07 duration-mismatch, OGK08 over-limits, OGK09
-- video-state, OGK10 parts-missing, OGK11 course-empty and OGK12
-- last-lesson.
--
-- The space ceiling for videos is academy_video_limits.ceiling_bytes (6 GiB to
-- start; raising it is the owner's decision, by a migration or SQL, never by
-- the admins' limits route). The Worker passes its environment's cap to each
-- function that needs it (p_ceiling_bytes, 300 MB in beta, or null for none),
-- and the ceiling in force is the lower of the two (academy_ceiling).
--
-- XP goes only through academy_award_xp (20261231120000_academy_xp.sql):
-- +2 for a lesson and +15 for a course, once each per account, with the
-- lesson or course id as the reference. This migration never touches
-- the XP ledger or its source check.
--
-- Additive (expand): new tables and functions, and the audit action check
-- widened to the union of what it already allows and the academy's values,
-- so the Worker before this one, and a migration of another thread that
-- widens the same check, keep working.

-- Audit ------------------------------------------------------------------------

-- The audit actions: whatever the check allows now, plus the academy's.
do $$
declare
  v_values text[];
begin
  select array_agg(distinct s.value order by s.value) into v_values
  from (
    select (regexp_matches(pg_get_constraintdef(c.oid), '''([^'']*)''', 'g'))[1] as value
    from pg_constraint c
    where c.conrelid = 'public.access_audit_log'::regclass and c.conname = 'access_audit_log_action_known'
    union
    select unnest(array[
      'academy.track_created',
      'academy.track_edited',
      'academy.track_deleted',
      'academy.track_published',
      'academy.track_unpublished',
      'academy.course_created',
      'academy.course_edited',
      'academy.course_deleted',
      'academy.course_published',
      'academy.course_unpublished',
      'academy.course_cover_changed',
      'academy.module_created',
      'academy.module_edited',
      'academy.module_deleted',
      'academy.lesson_created',
      'academy.lesson_edited',
      'academy.lesson_deleted',
      'academy.term_accepted',
      'academy.video_requested',
      'academy.request_cancelled',
      'academy.request_approved',
      'academy.request_refused',
      'academy.video_reserved',
      'academy.video_ready',
      'academy.video_failed',
      'academy.video_aborted',
      'academy.video_deleted',
      'academy.limits_changed'
    ])
  ) s;

  alter table public.access_audit_log drop constraint access_audit_log_action_known;
  execute format(
    'alter table public.access_audit_log add constraint access_audit_log_action_known check (action = any (%L::text[]))',
    v_values
  );
end;
$$;

-- Tables -----------------------------------------------------------------------

-- A track: courses in order, open from a level (null: «Livre»).
create table public.academy_tracks (
  id uuid primary key default gen_random_uuid(),
  title text not null
    constraint academy_tracks_title_length check (char_length(title) between 1 and 80),
  description text not null default ''
    constraint academy_tracks_description_length check (char_length(description) <= 240),
  level_id text
    references public.access_levels (id),
  position integer not null
    constraint academy_tracks_position_positive check (position >= 1),
  status text not null default 'draft'
    constraint academy_tracks_status_known check (status in ('draft', 'published')),
  published_at timestamptz,
  version integer not null default 1
    constraint academy_tracks_version_positive check (version >= 1),
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  updated_at timestamptz not null default date_trunc('milliseconds', now())
);

comment on table public.academy_tracks is
  'The Academia''s tracks, each open from a level or to everyone. Read by the backend under the service role; written only by the academy functions.';

alter table public.academy_tracks enable row level security;
revoke all on table public.academy_tracks from public, anon, authenticated, service_role;
grant select on table public.academy_tracks to service_role;

-- A course. audience_* as the Biblioteca's texts (20261228150000): false is
-- every member who may view the Academia; true a rule of access v1's shape.
create table public.academy_courses (
  id uuid primary key default gen_random_uuid(),
  track_id uuid
    references public.academy_tracks (id) on delete set null,
  position integer not null
    constraint academy_courses_position_positive check (position >= 1),
  title text not null
    constraint academy_courses_title_length check (char_length(title) between 1 and 80),
  description text not null default ''
    constraint academy_courses_description_length check (char_length(description) <= 600),
  -- The course stays when its teacher's account goes (video design, decision 5).
  teacher_id uuid
    references auth.users (id) on delete set null,
  progression text not null default 'modules_in_order'
    constraint academy_courses_progression_known check (progression in ('modules_in_order', 'free')),
  support_text_id uuid
    references public.library_texts (id) on delete set null,
  audience_limited boolean not null default false,
  audience_min_level_id text
    references public.access_levels (id),
  audience_min_plan_id text
    references public.access_plans (id),
  -- An image of use academy-cover (20261231130200), in R2 under img/<id>.
  cover_image_id uuid
    references public.media_images (id) on delete set null,
  status text not null default 'draft'
    constraint academy_courses_status_known check (status in ('draft', 'published')),
  published_at timestamptz,
  version integer not null default 1
    constraint academy_courses_version_positive check (version >= 1),
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  updated_at timestamptz not null default date_trunc('milliseconds', now()),
  constraint academy_courses_level_and_plan check ((audience_min_level_id is null) = (audience_min_plan_id is null)),
  constraint academy_courses_open_audience check (audience_limited or audience_min_level_id is null)
);

comment on table public.academy_courses is
  'The Academia''s recorded courses. Read by the backend under the service role; written only by the academy functions.';

create index academy_courses_track_idx on public.academy_courses (track_id, position);
create index academy_courses_teacher_idx on public.academy_courses (teacher_id);

alter table public.academy_courses enable row level security;
revoke all on table public.academy_courses from public, anon, authenticated, service_role;
grant select on table public.academy_courses to service_role;

-- The functions of a limited audience (its roleIds).
create table public.academy_course_audience_roles (
  course_id uuid not null
    references public.academy_courses (id) on delete cascade,
  role_id uuid not null
    references public.roles (id) on delete cascade,
  primary key (course_id, role_id)
);

comment on table public.academy_course_audience_roles is
  'The functions that may see each course with a limited audience. Written only by the academy functions.';

create index academy_course_audience_roles_role_idx on public.academy_course_audience_roles (role_id);

alter table public.academy_course_audience_roles enable row level security;
revoke all on table public.academy_course_audience_roles from public, anon, authenticated, service_role;
grant select on table public.academy_course_audience_roles to service_role;

create table public.academy_modules (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null
    references public.academy_courses (id) on delete cascade,
  position integer not null
    constraint academy_modules_position_positive check (position >= 1),
  title text not null
    constraint academy_modules_title_length check (char_length(title) between 1 and 80),
  version integer not null default 1
    constraint academy_modules_version_positive check (version >= 1),
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  updated_at timestamptz not null default date_trunc('milliseconds', now()),
  -- Deferrable, so one statement may reorder every module of a course.
  constraint academy_modules_position_unique unique (course_id, position) deferrable initially immediate,
  -- The lessons' denormalised course_id follows their module.
  constraint academy_modules_id_course_unique unique (id, course_id)
);

comment on table public.academy_modules is
  'The modules of each course, in order. Written only by the academy functions.';

alter table public.academy_modules enable row level security;
revoke all on table public.academy_modules from public, anon, authenticated, service_role;
grant select on table public.academy_modules to service_role;

-- A lesson: seen by members only once its video is ready in a published
-- course. published_at is when that first happened.
create table public.academy_lessons (
  id uuid primary key default gen_random_uuid(),
  module_id uuid not null,
  course_id uuid not null
    references public.academy_courses (id) on delete cascade,
  position integer not null
    constraint academy_lessons_position_positive check (position >= 1),
  title text not null
    constraint academy_lessons_title_length check (char_length(title) between 1 and 80),
  summary text not null default ''
    constraint academy_lessons_summary_length check (char_length(summary) <= 600),
  -- The ready video's, set with it.
  duration_seconds integer
    constraint academy_lessons_duration_range check (duration_seconds between 1 and 7200),
  video_id uuid,
  support_text_id uuid
    references public.library_texts (id) on delete set null,
  teacher_id uuid
    references auth.users (id) on delete set null,
  published_at timestamptz,
  version integer not null default 1
    constraint academy_lessons_version_positive check (version >= 1),
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  updated_at timestamptz not null default date_trunc('milliseconds', now()),
  constraint academy_lessons_module_fk foreign key (module_id, course_id)
    references public.academy_modules (id, course_id) on delete cascade on update cascade,
  constraint academy_lessons_position_unique unique (module_id, position) deferrable initially immediate
);

comment on table public.academy_lessons is
  'The lessons of each module, in order, each with at most one ready video. Written only by the academy functions.';

create index academy_lessons_course_idx on public.academy_lessons (course_id);

alter table public.academy_lessons enable row level security;
revoke all on table public.academy_lessons from public, anon, authenticated, service_role;
grant select on table public.academy_lessons to service_role;

-- A Mestre's request to send one video, which an admin approves before any
-- byte goes up. The first one records the term (academy_teacher_terms).
create table public.academy_video_requests (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null
    references public.academy_courses (id) on delete cascade,
  module_id uuid not null
    references public.academy_modules (id) on delete cascade,
  requested_by uuid not null
    references auth.users (id) on delete cascade,
  title text not null
    constraint academy_video_requests_title_length check (char_length(title) between 1 and 80),
  summary text not null default ''
    constraint academy_video_requests_summary_length check (char_length(summary) <= 600),
  duration_seconds integer not null
    constraint academy_video_requests_duration_range check (duration_seconds between 1 and 7200),
  -- The estimate from the file the app read.
  size_bytes bigint not null
    constraint academy_video_requests_size_range check (size_bytes between 1 and 1610612736),
  -- expired is also read from an approved request past expires_at.
  status text not null default 'pending'
    constraint academy_video_requests_status_known check (
      status in ('pending', 'approved', 'refused', 'expired', 'uploaded', 'cancelled')
    ),
  reason text
    constraint academy_video_requests_reason_length check (char_length(reason) between 1 and 240),
  decided_by uuid
    references auth.users (id) on delete set null,
  decided_at timestamptz,
  expires_at timestamptz,
  -- The draft lesson created on approval.
  lesson_id uuid
    references public.academy_lessons (id) on delete set null,
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  constraint academy_video_requests_approval_whole check (status <> 'approved' or expires_at is not null)
);

comment on table public.academy_video_requests is
  'Each Mestre''s request to send a lesson video, and the admin''s decision. Written only by the academy functions.';

create index academy_video_requests_requester_idx on public.academy_video_requests (requested_by, created_at desc);
create index academy_video_requests_module_idx on public.academy_video_requests (module_id, status);
create index academy_video_requests_status_idx on public.academy_video_requests (status, created_at);

alter table public.academy_video_requests enable row level security;
revoke all on table public.academy_video_requests from public, anon, authenticated, service_role;
grant select on table public.academy_video_requests to service_role;

-- A lesson video. Kept after it is removed from R2 (removed_at), for the
-- metrics of the space and the hours stored.
create table public.academy_videos (
  id uuid primary key default gen_random_uuid(),
  lesson_id uuid
    references public.academy_lessons (id) on delete set null,
  request_id uuid
    references public.academy_video_requests (id) on delete set null,
  uploaded_by uuid
    references auth.users (id) on delete set null,
  object_key text not null,
  -- The stored file's size, once ready; reserved_bytes until then.
  size_bytes bigint
    constraint academy_videos_size_range check (size_bytes between 1 and 1610612736),
  reserved_bytes bigint not null
    constraint academy_videos_reserved_range check (reserved_bytes between 1 and 1610612736),
  duration_seconds integer not null
    constraint academy_videos_duration_range check (duration_seconds between 1 and 7200),
  width integer not null,
  height integer not null,
  state text not null default 'uploading'
    constraint academy_videos_state_known check (state in ('uploading', 'checking', 'ready', 'failed', 'deleted')),
  r2_upload_id text
    constraint academy_videos_upload_id_length check (char_length(r2_upload_id) between 1 and 1024),
  part_size integer not null
    constraint academy_videos_part_size_range check (part_size between 5242880 and 104857600),
  part_count integer not null
    constraint academy_videos_part_count_range check (part_count between 1 and 10000),
  failure_reason text
    constraint academy_videos_failure_reason_length check (char_length(failure_reason) between 1 and 200),
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  ready_at timestamptz,
  deleted_at timestamptz,
  removed_at timestamptz,
  constraint academy_videos_object_key_form check (object_key = 'vid/' || id::text),
  constraint academy_videos_frame check (
    width >= 1 and height >= 1 and greatest(width, height) <= 1280 and least(width, height) <= 720
  ),
  constraint academy_videos_ready_whole check (state not in ('ready') or (size_bytes is not null and ready_at is not null)),
  constraint academy_videos_deleted_whole check ((state = 'deleted') = (deleted_at is not null))
);

comment on table public.academy_videos is
  'Each lesson video sent to R2 (vid/<id>), its state and size. Written only by the academy functions.';

create index academy_videos_lesson_idx on public.academy_videos (lesson_id);
create index academy_videos_request_idx on public.academy_videos (request_id);
create index academy_videos_state_idx on public.academy_videos (state, created_at);
create index academy_videos_uploader_idx on public.academy_videos (uploaded_by);

alter table public.academy_videos enable row level security;
revoke all on table public.academy_videos from public, anon, authenticated, service_role;
grant select on table public.academy_videos to service_role;

alter table public.academy_lessons
  add constraint academy_lessons_video_fk foreign key (video_id)
    references public.academy_videos (id) on delete set null;

-- The parts of a multipart upload R2 already accepted, with the ETags its
-- completion needs.
create table public.academy_video_parts (
  video_id uuid not null
    references public.academy_videos (id) on delete cascade,
  part_number integer not null
    constraint academy_video_parts_number_range check (part_number between 1 and 10000),
  etag text not null
    constraint academy_video_parts_etag_length check (char_length(etag) between 1 and 200),
  uploaded_at timestamptz not null default now(),
  primary key (video_id, part_number)
);

comment on table public.academy_video_parts is
  'The parts of each lesson video R2 accepted, for resuming and completing the upload. Written only by the academy functions.';

alter table public.academy_video_parts enable row level security;
revoke all on table public.academy_video_parts from public, anon, authenticated, service_role;
grant select on table public.academy_video_parts to service_role;

-- Each Mestre's acceptance of the assignment term, by version.
create table public.academy_teacher_terms (
  user_id uuid not null
    references auth.users (id) on delete cascade,
  version text not null
    constraint academy_teacher_terms_version_length check (char_length(version) between 1 and 40),
  accepted_at timestamptz not null default date_trunc('milliseconds', now()),
  primary key (user_id, version)
);

comment on table public.academy_teacher_terms is
  'When each Mestre accepted each version of the term of the lesson videos. Written only by the academy functions.';

alter table public.academy_teacher_terms enable row level security;
revoke all on table public.academy_teacher_terms from public, anon, authenticated, service_role;
grant select on table public.academy_teacher_terms to service_role;

-- The video limits: one row.
create table public.academy_video_limits (
  id boolean primary key default true
    constraint academy_video_limits_one_row check (id),
  max_duration_seconds integer not null default 3600
    constraint academy_video_limits_duration_range check (max_duration_seconds between 60 and 7200),
  max_size_bytes bigint not null default 734003200
    constraint academy_video_limits_size_range check (max_size_bytes between 10485760 and 1610612736),
  max_videos_per_module integer not null default 10
    constraint academy_video_limits_per_module_range check (max_videos_per_module between 1 and 30),
  ceiling_bytes bigint not null default 6442450944
    constraint academy_video_limits_ceiling_positive check (ceiling_bytes >= 1),
  version integer not null default 1
    constraint academy_video_limits_version_positive check (version >= 1),
  updated_by uuid
    references auth.users (id) on delete set null,
  updated_at timestamptz not null default date_trunc('milliseconds', now())
);

comment on table public.academy_video_limits is
  'The limits of the lesson videos (one row) and the space ceiling for them. The admins change the three limits; ceiling_bytes only the owner, by a migration or SQL.';

comment on column public.academy_video_limits.ceiling_bytes is
  'The space ceiling for lesson videos, in bytes. The Worker''s environment cap may lower it (academy_ceiling); the metrics read it.';

insert into public.academy_video_limits (id) values (true);

alter table public.academy_video_limits enable row level security;
revoke all on table public.academy_video_limits from public, anon, authenticated, service_role;
grant select on table public.academy_video_limits to service_role;

-- Each member's progress in each lesson opened. furthest_seconds never
-- decreases; completed at 90 % of the lesson (watched) or on «Concluir
-- aula» (manual).
create table public.academy_lesson_progress (
  user_id uuid not null
    references auth.users (id) on delete cascade,
  lesson_id uuid not null
    references public.academy_lessons (id) on delete cascade,
  started_at timestamptz not null default date_trunc('milliseconds', now()),
  position_seconds integer not null default 0
    constraint academy_lesson_progress_position_range check (position_seconds between 0 and 7200),
  furthest_seconds integer not null default 0
    constraint academy_lesson_progress_furthest_range check (furthest_seconds between 0 and 7200),
  completed_at timestamptz,
  completion text
    constraint academy_lesson_progress_completion_known check (completion in ('watched', 'manual')),
  reported_at timestamptz,
  primary key (user_id, lesson_id),
  constraint academy_lesson_progress_completed_together check ((completion is null) = (completed_at is null))
);

comment on table public.academy_lesson_progress is
  'Each member''s progress in each lesson opened. Written only by the academy functions.';

create index academy_lesson_progress_lesson_idx on public.academy_lesson_progress (lesson_id);
create index academy_lesson_progress_recent_idx on public.academy_lesson_progress (user_id, reported_at desc);

alter table public.academy_lesson_progress enable row level security;
revoke all on table public.academy_lesson_progress from public, anon, authenticated, service_role;
grant select on table public.academy_lesson_progress to service_role;

-- Each course a member completed: the row gives the +15 XP once.
create table public.academy_course_completions (
  user_id uuid not null
    references auth.users (id) on delete cascade,
  course_id uuid not null
    references public.academy_courses (id) on delete cascade,
  completed_at timestamptz not null default date_trunc('milliseconds', now()),
  primary key (user_id, course_id)
);

comment on table public.academy_course_completions is
  'When each member completed each course. Written only by the academy functions.';

create index academy_course_completions_course_idx on public.academy_course_completions (course_id);

alter table public.academy_course_completions enable row level security;
revoke all on table public.academy_course_completions from public, anon, authenticated, service_role;
grant select on table public.academy_course_completions to service_role;

-- Helpers ----------------------------------------------------------------------

-- Whether the account may take this action on the area academia now.
create function public.academy_allows(p_user uuid, p_action text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((public.access_decide(p_user, 'academia', p_action) ->> 'allowed')::boolean, false);
$$;

create function public.academy_require_view(p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.academy_allows(p_user, 'view') then
    raise exception 'the account cannot see the Academia OG'
      using errcode = 'OGA01';
  end if;
end;
$$;

-- A Mestre (academia create-content) or an admin, or OGA01.
create function public.academy_require_teacher(p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (public.access_holds_admin(p_user) or public.academy_allows(p_user, 'create-content')) then
    raise exception 'the account does not teach in the Academia OG'
      using errcode = 'OGA01';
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

-- The version of the term a Mestre accepts with the first request. Its text
-- is a placeholder pending legal review.
create function public.academy_term_version()
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select '2026-12-31'::text;
$$;

-- Whether the course's audience lets the account in, as
-- library_audience_allows (20261228150000). Admins see the member routes as
-- members do.
create function public.academy_audience_allows(p_user uuid, p_course public.academy_courses)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row public.account_access;
begin
  if not p_course.audience_limited then
    return true;
  end if;

  if exists (
    select 1
    from public.academy_course_audience_roles x
    join public.user_roles u on u.role_id = x.role_id and u.user_id = p_user
    where x.course_id = p_course.id
  ) then
    return true;
  end if;

  if p_course.audience_min_level_id is null then
    return false;
  end if;

  v_row := public.access_account_row(p_user);

  return (select rank from public.access_levels where id = v_row.level_id)
      >= (select rank from public.access_levels where id = p_course.audience_min_level_id)
    and (select rank from public.access_plans where id = v_row.plan_id)
      >= (select rank from public.access_plans where id = p_course.audience_min_plan_id);
end;
$$;

-- The XP the account still lacks for the track's level, or null when the
-- track is open to it: a «Livre» track, or a level at or below the
-- account's (admins included).
create function public.academy_xp_missing(p_user uuid, p_level text)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row public.account_access;
  v_level public.access_levels;
begin
  if p_level is null then
    return null;
  end if;

  v_row := public.access_account_row(p_user);
  select * into v_level from public.access_levels where id = p_level;

  if (select rank from public.access_levels where id = v_row.level_id) >= v_level.rank then
    return null;
  end if;

  return greatest(v_level.min_xp - v_row.xp, 0);
end;
$$;

-- Each lesson of the course the account sees (a ready video), numbered among
-- them, with the account's progress, and whether its module is locked by
-- modules_in_order: module N is locked until every lesson of module N-1 is
-- completed. The track's lock is the caller's.
create function public.academy_member_lessons(p_user uuid, p_course public.academy_courses)
returns table (
  module_id uuid,
  module_title text,
  module_number integer,
  lesson_id uuid,
  lesson_title text,
  lesson_summary text,
  ordinal integer,
  duration_seconds integer,
  video_id uuid,
  support_text_id uuid,
  teacher_id uuid,
  position_seconds integer,
  furthest_seconds integer,
  started boolean,
  completed boolean,
  module_completed boolean,
  module_locked boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with visible as (
    select
      l.id, l.module_id, m.title as module_title, m.position as module_position, l.position as lesson_position,
      l.title, l.summary, l.duration_seconds, l.video_id, l.support_text_id, l.teacher_id,
      coalesce(p.position_seconds, 0) as position_seconds,
      coalesce(p.furthest_seconds, 0) as furthest_seconds,
      p.user_id is not null as started,
      p.completed_at is not null as completed
    from public.academy_lessons l
    join public.academy_modules m on m.id = l.module_id
    join public.academy_videos v on v.id = l.video_id and v.state = 'ready'
    left join public.academy_lesson_progress p on p.lesson_id = l.id and p.user_id = p_user
    where l.course_id = p_course.id
  ),
  numbered as (
    select
      x.*,
      dense_rank() over (order by x.module_position, x.module_id)::integer as module_number,
      row_number() over (order by x.module_position, x.module_id, x.lesson_position, x.id)::integer as ordinal,
      bool_and(x.completed) over (partition by x.module_id) as module_completed
    from visible x
  ),
  modules as (
    select distinct n.module_number, n.module_completed from numbered n
  )
  select
    n.module_id, n.module_title, n.module_number, n.id, n.title, n.summary, n.ordinal,
    n.duration_seconds, n.video_id, n.support_text_id, n.teacher_id, n.position_seconds, n.furthest_seconds, n.started,
    n.completed, n.module_completed,
    p_course.progression = 'modules_in_order'
      and coalesce((select not pm.module_completed from modules pm where pm.module_number = n.module_number - 1), false)
  from numbered n
  order by n.ordinal;
$$;

-- An image's address in media v1, or null.
create function public.academy_cover_url(p_image uuid)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select case when p_image is null then null else '/media/images/' || p_image::text end;
$$;

-- The progression as the contract writes it.
create function public.academy_progression_json(p_progression text)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select case p_progression when 'modules_in_order' then 'modulesInOrder' else p_progression end;
$$;

-- Whether the account sees the course: academia view, the course and its
-- track published, its audience, and at least one lesson with a ready video.
create function public.academy_course_visible(p_user uuid, p_course public.academy_courses)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_course.status = 'published'
    and (
      p_course.track_id is null
      or exists (select 1 from public.academy_tracks t where t.id = p_course.track_id and t.status = 'published')
    )
    and public.academy_allows(p_user, 'view')
    and public.academy_audience_allows(p_user, p_course)
    and exists (
      select 1
      from public.academy_lessons l
      join public.academy_videos v on v.id = l.video_id and v.state = 'ready'
      where l.course_id = p_course.id
    );
$$;


-- The course's place in its track among the courses the account sees, the
-- first part of its lessons' numbers; 1 outside a track.
create function public.academy_course_number(p_user uuid, p_course public.academy_courses)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_course.track_id is null then 1 else (
    select count(*)::integer
    from public.academy_courses c
    where c.track_id = p_course.track_id
      and (c.position, c.created_at, c.id) <= (p_course.position, p_course.created_at, p_course.id)
      and public.academy_course_visible(p_user, c)
  ) end;
$$;

-- The course if the account sees it, or OGA02.
create function public.academy_find_member_course(p_user uuid, p_course uuid)
returns public.academy_courses
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
begin
  select * into v_course from public.academy_courses where id = p_course;

  if not found or not public.academy_course_visible(p_user, v_course) then
    raise exception 'no such course'
      using errcode = 'OGA02';
  end if;

  return v_course;
end;
$$;

-- The XP missing for the course's track, or null when it is open.
create function public.academy_course_xp_missing(p_user uuid, p_course public.academy_courses)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select public.academy_xp_missing(p_user, (select t.level_id from public.academy_tracks t where t.id = p_course.track_id));
$$;

-- A Biblioteca text as {id, title}, or null; p_user given, only when that
-- account reads it.
create function public.academy_text_json(p_text uuid, p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', t.id, 'title', t.title)
  from public.library_texts t
  where t.id = p_text
    and (p_user is null or public.library_readable(p_user, t));
$$;

-- An account as {id, nickname}, or null.
create function public.academy_person_json(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_user is null then null
    else jsonb_build_object('id', p_user, 'nickname', public.discussion_nickname(p_user)) end;
$$;

-- An account as {nickname}, or null.
create function public.academy_nickname_json(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_user is null then null
    else jsonb_build_object('nickname', public.discussion_nickname(p_user)) end;
$$;

-- A course card for the member (GET /academy/tracks).
create function public.academy_course_card(p_user uuid, p_course public.academy_courses)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_course.id,
    'title', p_course.title,
    'coverUrl', public.academy_cover_url(p_course.cover_image_id),
    'lessons', count(*),
    'completedLessons', count(*) filter (where x.completed),
    'durationSeconds', coalesce(sum(x.duration_seconds), 0),
    'status', case
      when count(*) > 0 and bool_and(x.completed) then 'completed'
      when bool_or(x.started) then 'inProgress'
      else 'notStarted'
    end
  )
  from public.academy_member_lessons(p_user, p_course) x;
$$;


-- A lesson row of a course or a module: the course's number, then the
-- lesson's place in the course.
create function public.academy_lesson_row_json(p_lesson record, p_number integer, p_level_locked boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return jsonb_build_object(
    'id', p_lesson.lesson_id,
    'number', p_number || '.' || p_lesson.ordinal,
    'title', p_lesson.lesson_title,
    'durationSeconds', p_lesson.duration_seconds,
    'positionSeconds', p_lesson.position_seconds,
    'completed', p_lesson.completed,
    'locked', p_level_locked or p_lesson.module_locked
  );
end;
$$;
-- What the member continues: the lesson last reported in a course it still
-- sees and may open or, when that one is completed, the next one of its
-- course that is neither completed nor locked.
create function public.academy_continue_json(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_recent record;
  v_course public.academy_courses;
  v_found jsonb;
begin
  for v_recent in
    select p.lesson_id, l.course_id
    from public.academy_lesson_progress p
    join public.academy_lessons l on l.id = p.lesson_id
    where p.user_id = p_user and p.reported_at is not null
    order by p.reported_at desc, p.lesson_id
    limit 20
  loop
    select * into v_course from public.academy_courses where id = v_recent.course_id;

    if not public.academy_course_visible(p_user, v_course)
      or public.academy_course_xp_missing(p_user, v_course) is not null then
      continue;
    end if;

    select jsonb_build_object(
      'courseId', v_course.id,
      'courseTitle', v_course.title,
      'lessonId', x.lesson_id,
      'lessonNumber', public.academy_course_number(p_user, v_course) || '.' || x.ordinal,
      'lessonTitle', x.lesson_title,
      'moduleNumber', x.module_number,
      'moduleTitle', x.module_title,
      'teacher', public.academy_nickname_json(coalesce(x.teacher_id, v_course.teacher_id)),
      'positionSeconds', x.position_seconds,
      'durationSeconds', x.duration_seconds
    )
    into v_found
    from public.academy_member_lessons(p_user, v_course) x
    where x.ordinal >= (
        select y.ordinal from public.academy_member_lessons(p_user, v_course) y where y.lesson_id = v_recent.lesson_id
      )
      and not x.completed
      and not x.module_locked
    order by x.ordinal
    limit 1;

    if v_found is not null then
      return v_found;
    end if;
  end loop;

  return null;
end;
$$;

-- The audience as access v1 writes it, or null when it is open.
create function public.academy_audience_json(p_course public.academy_courses)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_course.audience_limited then
    jsonb_build_object(
      'levelAndPlan',
      case when p_course.audience_min_level_id is null then null else
        jsonb_build_object('minLevelId', p_course.audience_min_level_id, 'minPlanId', p_course.audience_min_plan_id)
      end,
      'roleIds',
      coalesce(
        (select jsonb_agg(x.role_id order by x.role_id::text)
         from public.academy_course_audience_roles x
         where x.course_id = p_course.id),
        '[]'::jsonb
      )
    )
  end;
$$;

-- The audience with its names, for the member's label, or null when open.
create function public.academy_audience_view_json(p_course public.academy_courses)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_course.audience_limited then
    jsonb_build_object(
      'levelAndPlan',
      case when p_course.audience_min_level_id is null then null else
        jsonb_build_object(
          'minLevelId', p_course.audience_min_level_id,
          'minLevelName', (select l.name from public.access_levels l where l.id = p_course.audience_min_level_id),
          'minPlanId', p_course.audience_min_plan_id,
          'minPlanName', (select p.name from public.access_plans p where p.id = p_course.audience_min_plan_id)
        )
      end,
      'roles',
      coalesce(
        (select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name) order by r.name collate "C", r.id)
         from public.academy_course_audience_roles x
         join public.roles r on r.id = x.role_id
         where x.course_id = p_course.id),
        '[]'::jsonb
      )
    )
  end;
$$;

-- Writes a course's audience, as library_write_audience: null opens it; a
-- rule names a level and a plan that exist, or at least one function, and
-- never a system role (OGA06).
create function public.academy_write_audience(p_course uuid, p_audience jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_level text;
  v_plan text;
  v_roles uuid[];
begin
  delete from public.academy_course_audience_roles where course_id = p_course;

  if p_audience is null or jsonb_typeof(p_audience) = 'null' then
    update public.academy_courses
    set audience_limited = false, audience_min_level_id = null, audience_min_plan_id = null
    where id = p_course;
    return;
  end if;

  if jsonb_typeof(p_audience) <> 'object'
    or jsonb_typeof(p_audience -> 'roleIds') is distinct from 'array'
    or coalesce(jsonb_typeof(p_audience -> 'levelAndPlan'), 'missing') not in ('null', 'object')
    or exists (select 1 from jsonb_array_elements(p_audience -> 'roleIds') e where jsonb_typeof(e) <> 'string') then
    raise exception 'the audience is invalid'
      using errcode = 'OGA06';
  end if;

  if jsonb_typeof(p_audience -> 'levelAndPlan') = 'object' then
    v_level := p_audience -> 'levelAndPlan' ->> 'minLevelId';
    v_plan := p_audience -> 'levelAndPlan' ->> 'minPlanId';

    if not exists (select 1 from public.access_levels where id = v_level)
      or not exists (select 1 from public.access_plans where id = v_plan) then
      raise exception 'the audience names no such level or plan'
        using errcode = 'OGA06';
    end if;
  end if;

  begin
    select coalesce(array_agg(distinct value::uuid), '{}') into v_roles
    from jsonb_array_elements_text(p_audience -> 'roleIds');
  exception
    when invalid_text_representation then
      raise exception 'the audience is invalid'
        using errcode = 'OGA06';
  end;

  if cardinality(v_roles) > 50
    or cardinality(v_roles) <> jsonb_array_length(p_audience -> 'roleIds')
    or (v_level is null and cardinality(v_roles) = 0)
    or exists (select 1 from public.roles where id = any (v_roles) and is_system)
    or (select count(*) from public.roles where id = any (v_roles)) <> cardinality(v_roles) then
    raise exception 'the audience is invalid'
      using errcode = 'OGA06';
  end if;

  update public.academy_courses
  set audience_limited = true, audience_min_level_id = v_level, audience_min_plan_id = v_plan
  where id = p_course;

  insert into public.academy_course_audience_roles (course_id, role_id)
  select p_course, r from unnest(v_roles) as r;
end;
$$;

-- Fields of a write: an object naming only p_allowed keys (OGA06).
create function public.academy_check_fields(p_fields jsonb, p_allowed text[])
returns void
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if p_fields is null or jsonb_typeof(p_fields) <> 'object'
    or exists (select 1 from jsonb_object_keys(p_fields) k where k <> all (p_allowed)) then
    raise exception 'the fields are invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

-- A string or null field (OGA06 for any other type).
create function public.academy_text_field(p_fields jsonb, p_key text)
returns text
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if jsonb_typeof(p_fields -> p_key) = 'string' then
    return p_fields ->> p_key;
  end if;

  if p_fields -> p_key is null or jsonb_typeof(p_fields -> p_key) = 'null' then
    return null;
  end if;

  raise exception 'the field % is invalid', p_key
    using errcode = 'OGA06';
end;
$$;

-- A UUID or null field (OGA06 for any other value).
create function public.academy_uuid_field(p_fields jsonb, p_key text)
returns uuid
language plpgsql
immutable
security definer
set search_path = ''
as $$
declare
  v_text text := public.academy_text_field(p_fields, p_key);
begin
  if v_text is not null and v_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'the field % is invalid', p_key
      using errcode = 'OGA06';
  end if;

  return v_text::uuid;
end;
$$;

-- A whole number or null field (OGA06 for any other value).
create function public.academy_int_field(p_fields jsonb, p_key text)
returns bigint
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if p_fields -> p_key is null or jsonb_typeof(p_fields -> p_key) = 'null' then
    return null;
  end if;

  if jsonb_typeof(p_fields -> p_key) <> 'number'
    or (p_fields ->> p_key)::numeric <> trunc((p_fields ->> p_key)::numeric)
    or abs((p_fields ->> p_key)::numeric) > 9000000000000 then
    raise exception 'the field % is invalid', p_key
      using errcode = 'OGA06';
  end if;

  return (p_fields ->> p_key)::bigint;
end;
$$;


-- The progression field as the contract writes it (modulesInOrder, free),
-- stored as modules_in_order or free; anything else stays for the check.
create function public.academy_progression_field(p_fields jsonb)
returns text
language sql
immutable
security definer
set search_path = ''
as $$
  select case public.academy_text_field(p_fields, 'progression')
    when 'modulesInOrder' then 'modules_in_order'
    when 'modules_in_order' then 'invalid'
    else public.academy_text_field(p_fields, 'progression')
  end;
$$;
-- The checks of the references an admin names (OGA06 when one is missing).
create function public.academy_check_references(p_teacher uuid, p_text uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (p_teacher is not null and not exists (select 1 from auth.users where id = p_teacher))
    or (p_text is not null and not exists (select 1 from public.library_texts where id = p_text)) then
    raise exception 'a reference names nothing'
      using errcode = 'OGA06';
  end if;
end;
$$;

-- The limits, as the contract writes them.
create function public.academy_limits_json()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'maxDurationSeconds', l.max_duration_seconds,
    'maxSizeBytes', l.max_size_bytes,
    'maxVideosPerModule', l.max_videos_per_module
  )
  from public.academy_video_limits l;
$$;

-- The space the videos take: the size, or what was reserved, of every video
-- uploading, being checked or ready.
create function public.academy_space_used()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(coalesce(v.size_bytes, v.reserved_bytes)), 0)::bigint
  from public.academy_videos v
  where v.state in ('uploading', 'checking', 'ready');
$$;

-- OGA06 for an environment cap that is not a positive number of bytes; null
-- is no cap.
create function public.academy_check_ceiling(p_ceiling_bytes bigint)
returns void
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if p_ceiling_bytes < 1 then
    raise exception 'the ceiling is invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

-- The ceiling in force: the stored ceiling_bytes, lowered by the Worker's
-- environment cap p_ceiling_bytes when it is lower.
create function public.academy_ceiling(p_ceiling_bytes bigint)
returns bigint
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.academy_check_ceiling(p_ceiling_bytes);

  return (select least(l.ceiling_bytes, p_ceiling_bytes) from public.academy_video_limits l);
end;
$$;

create function public.academy_space_json(p_ceiling_bytes bigint, p_admin boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'usedBytes', public.academy_space_used(),
    'ceilingBytes', public.academy_ceiling(p_ceiling_bytes),
    'paused', public.academy_space_used() >= public.academy_ceiling(p_ceiling_bytes)
  )
  || case when p_admin then jsonb_build_object(
    'storedSeconds',
    (select coalesce(sum(v.duration_seconds), 0)::bigint from public.academy_videos v where v.state = 'ready')
  ) else '{}'::jsonb end;
$$;

-- OGK02 when p_extra more bytes would pass the ceiling.
create function public.academy_require_space(p_ceiling_bytes bigint, p_extra bigint)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if public.academy_space_used() + p_extra > public.academy_ceiling(p_ceiling_bytes)
    or public.academy_space_used() >= public.academy_ceiling(p_ceiling_bytes) then
    raise exception 'the space for videos is full'
      using errcode = 'OGK02';
  end if;
end;
$$;

-- OGK03 when the module holds as many lessons as the limit allows.
create function public.academy_require_module_room(p_module uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.academy_lessons where module_id = p_module)
    >= (select max_videos_per_module from public.academy_video_limits) then
    raise exception 'the module is full'
      using errcode = 'OGK03';
  end if;
end;
$$;

-- OGK08 when the duration or the size passes the limits; OGA06 when either
-- is not positive.
create function public.academy_require_within_limits(p_duration_seconds integer, p_size_bytes bigint)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limits public.academy_video_limits;
begin
  if p_duration_seconds is null or p_duration_seconds < 1 or p_size_bytes is null or p_size_bytes < 1 then
    raise exception 'the video is invalid'
      using errcode = 'OGA06';
  end if;

  select * into v_limits from public.academy_video_limits;

  if p_duration_seconds > v_limits.max_duration_seconds or p_size_bytes > v_limits.max_size_bytes then
    raise exception 'the video passes the limits'
      using errcode = 'OGK08';
  end if;
end;
$$;

-- A request's status as it reads now: approved past its expiry with no
-- video reserved is expired (the hourly job also records it).
create function public.academy_request_status(p_request public.academy_video_requests)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_request.status = 'approved' and p_request.expires_at <= now()
      and not exists (
        select 1 from public.academy_videos v
        where v.request_id = p_request.id and v.state in ('uploading', 'checking', 'ready')
      ) then 'expired'
    else p_request.status
  end;
$$;

-- An upload as the app resumes it.
create function public.academy_upload_json(p_video public.academy_videos)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'videoId', p_video.id,
    'objectKey', p_video.object_key,
    'sizeBytes', p_video.reserved_bytes,
    'durationSeconds', p_video.duration_seconds,
    'partSize', p_video.part_size,
    'partCount', p_video.part_count,
    'uploadId', p_video.r2_upload_id,
    'uploadedParts', coalesce(
      (select jsonb_agg(x.part_number order by x.part_number) from public.academy_video_parts x where x.video_id = p_video.id),
      '[]'::jsonb
    )
  );
$$;

-- A request as the contract writes it. lessonNumber is the draft lesson's
-- number, or the one a lesson added at the end of the module would have.
create function public.academy_request_json(p_request public.academy_video_requests)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with latest as (
    select v.* from public.academy_videos v
    where v.request_id = p_request.id
    order by v.created_at desc, v.id
    limit 1
  ),
  ordered as (
    select l.id, row_number() over (order by m.position, m.id, l.position, l.id) as ordinal
    from public.academy_lessons l
    join public.academy_modules m on m.id = l.module_id
    where l.course_id = p_request.course_id
  )
  select jsonb_build_object(
    'id', p_request.id,
    'teacher', public.academy_person_json(p_request.requested_by),
    'courseId', p_request.course_id,
    'courseTitle', c.title,
    'moduleId', p_request.module_id,
    'moduleTitle', m.title,
    'lessonNumber', (case when c.track_id is null then 1 else c.position end) || '.' || coalesce(
      (select o.ordinal from ordered o where o.id = p_request.lesson_id),
      (select count(*) + 1
       from public.academy_lessons l
       join public.academy_modules m2 on m2.id = l.module_id
       where l.course_id = p_request.course_id and (m2.position, m2.id) <= (m.position, m.id))
    ),
    'title', p_request.title,
    'summary', p_request.summary,
    'durationSeconds', p_request.duration_seconds,
    'sizeBytes', p_request.size_bytes,
    'status', public.academy_request_status(p_request),
    'reason', p_request.reason,
    'expiresAt', case when public.academy_request_status(p_request) = 'approved'
      then public.access_instant(p_request.expires_at) end,
    'lessonId', p_request.lesson_id,
    'videoId', (select latest.id from latest),
    'videoState', (select latest.state from latest),
    'createdAt', public.access_instant(p_request.created_at),
    'decidedAt', case when p_request.decided_at is null then null else public.access_instant(p_request.decided_at) end
  )
  from public.academy_courses c, public.academy_modules m
  where c.id = p_request.course_id and m.id = p_request.module_id;
$$;

-- Gives up the uploads still sending of a lesson (a new reservation, or its
-- request cancelled) and answers them, for the Worker to abort in R2.
create function public.academy_abort_lesson_uploads(p_lesson uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_aborted jsonb;
begin
  if exists (select 1 from public.academy_videos where lesson_id = p_lesson and state = 'checking') then
    raise exception 'a video of the lesson is being checked'
      using errcode = 'OGK09';
  end if;

  with aborted as (
    update public.academy_videos
    set state = 'failed', failure_reason = p_reason
    where lesson_id = p_lesson and state = 'uploading'
    returning id, object_key, r2_upload_id
  )
  select coalesce(
    jsonb_agg(jsonb_build_object('videoId', id, 'objectKey', object_key, 'uploadId', r2_upload_id) order by id),
    '[]'::jsonb
  )
  into v_aborted
  from aborted;

  return v_aborted;
end;
$$;

-- A course in the management's lists.
create function public.academy_admin_course_card(p_course public.academy_courses)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_course.id,
    'title', p_course.title,
    'status', p_course.status,
    'teacher', public.academy_nickname_json(p_course.teacher_id),
    'lessons', (select count(*) from public.academy_lessons l where l.course_id = p_course.id),
    'lessonsWithVideo', (
      select count(*)
      from public.academy_lessons l
      join public.academy_videos v on v.id = l.video_id and v.state = 'ready'
      where l.course_id = p_course.id
    )
  );
$$;

-- A track for the admins, with its courses.
create function public.academy_admin_track_json(p_track public.academy_tracks)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_track.id,
    'title', p_track.title,
    'description', p_track.description,
    'levelId', p_track.level_id,
    'levelName', (select l.name from public.access_levels l where l.id = p_track.level_id),
    'status', p_track.status,
    'version', p_track.version,
    'publishedAt', case when p_track.published_at is null then null else public.access_instant(p_track.published_at) end,
    'courses', coalesce(
      (select jsonb_agg(public.academy_admin_course_card(c) order by c.position, c.created_at, c.id)
       from public.academy_courses c
       where c.track_id = p_track.id),
      '[]'::jsonb
    )
  );
$$;

-- A course with its modules and lessons, for the admins. A lesson's number
-- is the course's place in its track (1 outside one), then its place in the
-- course; visible says whether members see it.
create function public.academy_admin_course_json(p_course uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with course as (
    select c.*,
      (c.status = 'published'
        and (c.track_id is null
             or exists (select 1 from public.academy_tracks t where t.id = c.track_id and t.status = 'published'))) as open,
      case when c.track_id is null then 1 else c.position end as number
    from public.academy_courses c
    where c.id = p_course
  ),
  lessons as (
    select l.*, v.state as video_state,
      row_number() over (order by m.position, m.id, l.position, l.id) as ordinal
    from public.academy_lessons l
    join public.academy_modules m on m.id = l.module_id
    left join public.academy_videos v on v.id = l.video_id
    where l.course_id = p_course
  )
  select jsonb_build_object(
    'id', c.id,
    'trackId', c.track_id,
    'position', case when c.track_id is null then null else c.position end,
    'title', c.title,
    'description', c.description,
    'teacher', public.academy_person_json(c.teacher_id),
    'progression', public.academy_progression_json(c.progression),
    'supportText', public.academy_text_json(c.support_text_id, null),
    'audience', public.academy_audience_json((select c0 from public.academy_courses c0 where c0.id = c.id)),
    'coverUrl', public.academy_cover_url(c.cover_image_id),
    'status', c.status,
    'version', c.version,
    'publishedAt', case when c.published_at is null then null else public.access_instant(c.published_at) end,
    'updatedAt', public.access_instant(c.updated_at),
    'modules', coalesce(
      (select jsonb_agg(
         jsonb_build_object(
           'id', m.id,
           'title', m.title,
           'version', m.version,
           'lessons', coalesce(
             (select jsonb_agg(
                jsonb_build_object(
                  'id', l.id,
                  'number', c.number || '.' || l.ordinal,
                  'title', l.title,
                  'summary', l.summary,
                  'durationSeconds', l.duration_seconds,
                  'teacher', public.academy_person_json(l.teacher_id),
                  'supportText', public.academy_text_json(l.support_text_id, null),
                  'videoState', l.video_state,
                  'visible', c.open and l.video_state is not distinct from 'ready',
                  'version', l.version
                )
                order by l.ordinal
              )
              from lessons l
              where l.module_id = m.id),
             '[]'::jsonb
           )
         )
         order by m.position, m.id
       )
       from public.academy_modules m
       where m.course_id = c.id),
      '[]'::jsonb
    )
  )
  from course c;
$$;

-- The accounts that may teach (academia create-content, admins included),
-- by nickname.
create function public.academy_teachers_json()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(public.academy_person_json(t.user_id) order by public.discussion_nickname(t.user_id) collate "C" nulls last, t.user_id),
    '[]'::jsonb
  )
  from (
    select distinct u.user_id
    from public.user_roles u
    join public.account_status s on s.user_id = u.user_id and s.is_active
  ) t
  where public.access_holds_admin(t.user_id) or public.academy_allows(t.user_id, 'create-content');
$$;

-- OGK12 when the published course would be left without a lesson members
-- see, once p_lessons go.
create function public.academy_require_not_last(p_course uuid, p_lessons uuid[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.academy_courses where id = p_course and status = 'published')
    and exists (
      select 1 from public.academy_lessons l
      join public.academy_videos v on v.id = l.video_id and v.state = 'ready'
      where l.course_id = p_course and l.id = any (p_lessons)
    )
    and not exists (
      select 1 from public.academy_lessons l
      join public.academy_videos v on v.id = l.video_id and v.state = 'ready'
      where l.course_id = p_course and l.id <> all (p_lessons)
    ) then
    raise exception 'the course would be left without a lesson'
      using errcode = 'OGK12';
  end if;
end;
$$;

-- Locks a row and checks its version: OGA02 when it is gone, OGA05 when the
-- version differs.
create function public.academy_lock_track(p_track uuid, p_version integer)
returns public.academy_tracks
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_track public.academy_tracks;
begin
  select * into v_track from public.academy_tracks where id = p_track for update;

  if not found then
    raise exception 'no such track'
      using errcode = 'OGA02';
  end if;

  if v_track.version is distinct from p_version then
    raise exception 'the track changed since it was read'
      using errcode = 'OGA05';
  end if;

  return v_track;
end;
$$;

-- The course, locked, or OGA02; with p_check, OGA05 when the version differs.
create function public.academy_lock_course(p_course uuid, p_check boolean, p_version integer)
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

  if p_check and v_course.version is distinct from p_version then
    raise exception 'the course changed since it was read'
      using errcode = 'OGA05';
  end if;

  return v_course;
end;
$$;

-- The module, its course locked first, or OGA02; with p_check, OGA05 when
-- the version differs.
create function public.academy_lock_module(p_module uuid, p_check boolean, p_version integer)
returns public.academy_modules
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_module public.academy_modules;
begin
  perform public.academy_lock_course((select course_id from public.academy_modules where id = p_module), false, null);

  select * into v_module from public.academy_modules where id = p_module for update;

  if not found then
    raise exception 'no such module'
      using errcode = 'OGA02';
  end if;

  if p_check and v_module.version is distinct from p_version then
    raise exception 'the module changed since it was read'
      using errcode = 'OGA05';
  end if;

  return v_module;
end;
$$;

-- The lesson, its course locked first, or OGA02; with p_check, OGA05 when
-- the version differs.
create function public.academy_lock_lesson(p_lesson uuid, p_check boolean, p_version integer)
returns public.academy_lessons
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_lesson public.academy_lessons;
begin
  perform public.academy_lock_course((select course_id from public.academy_lessons where id = p_lesson), false, null);

  select * into v_lesson from public.academy_lessons where id = p_lesson for update;

  if not found then
    raise exception 'no such lesson'
      using errcode = 'OGA02';
  end if;

  if p_check and v_lesson.version is distinct from p_version then
    raise exception 'the lesson changed since it was read'
      using errcode = 'OGA05';
  end if;

  return v_lesson;
end;
$$;

-- Moves a row to p_position (1-based, clamped) among its siblings,
-- renumbering them 1..n.
create function public.academy_place_track(p_track uuid, p_position bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer := (select count(*) from public.academy_tracks);
  v_position integer := least(greatest(coalesce(p_position, v_count), 1), v_count);
begin
  update public.academy_tracks t
  set position = n.position
  from (
    select o.id, (o.r + (o.r >= v_position)::integer)::integer as position
    from (select id, row_number() over (order by position, created_at, id) as r from public.academy_tracks where id <> p_track) o
    union all
    select p_track, v_position
  ) n
  where t.id = n.id and t.position <> n.position;
end;
$$;

create function public.academy_place_course(p_course uuid, p_position bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_track uuid := (select track_id from public.academy_courses where id = p_course);
  v_count integer := (select count(*) from public.academy_courses where track_id is not distinct from v_track);
  v_position integer := least(greatest(coalesce(p_position, v_count), 1), v_count);
begin
  update public.academy_courses c
  set position = n.position
  from (
    select o.id, (o.r + (o.r >= v_position)::integer)::integer as position
    from (
      select id, row_number() over (order by position, created_at, id) as r
      from public.academy_courses
      where track_id is not distinct from v_track and id <> p_course
    ) o
    union all
    select p_course, v_position
  ) n
  where c.id = n.id and c.position <> n.position;
end;
$$;

create function public.academy_place_module(p_module uuid, p_position bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course uuid := (select course_id from public.academy_modules where id = p_module);
  v_count integer := (select count(*) from public.academy_modules where course_id = v_course);
  v_position integer := least(greatest(coalesce(p_position, v_count), 1), v_count);
begin
  set constraints public.academy_modules_position_unique deferred;

  update public.academy_modules m
  set position = n.position
  from (
    select o.id, (o.r + (o.r >= v_position)::integer)::integer as position
    from (
      select id, row_number() over (order by position, id) as r
      from public.academy_modules
      where course_id = v_course and id <> p_module
    ) o
    union all
    select p_module, v_position
  ) n
  where m.id = n.id and m.position <> n.position;

  set constraints public.academy_modules_position_unique immediate;
end;
$$;

create function public.academy_place_lesson(p_lesson uuid, p_position bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_module uuid := (select module_id from public.academy_lessons where id = p_lesson);
  v_count integer := (select count(*) from public.academy_lessons where module_id = v_module);
  v_position integer := least(greatest(coalesce(p_position, v_count), 1), v_count);
begin
  set constraints public.academy_lessons_position_unique deferred;

  update public.academy_lessons l
  set position = n.position
  from (
    select o.id, (o.r + (o.r >= v_position)::integer)::integer as position
    from (
      select id, row_number() over (order by position, id) as r
      from public.academy_lessons
      where module_id = v_module and id <> p_lesson
    ) o
    union all
    select p_lesson, v_position
  ) n
  where l.id = n.id and l.position <> n.position;

  set constraints public.academy_lessons_position_unique immediate;
end;
$$;

-- Stamps published_at on the course's lessons that just became visible:
-- the course published and their video ready.
create function public.academy_stamp_lessons(p_course uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.academy_lessons l
  set published_at = date_trunc('milliseconds', now())
  from public.academy_courses c, public.academy_videos v
  where l.course_id = p_course
    and c.id = l.course_id
    and c.status = 'published'
    and v.id = l.video_id
    and v.state = 'ready'
    and l.published_at is null;
$$;

-- A lesson that goes takes its ready video with it: the hourly job removes
-- the file. An upload still running stays, without its lesson: one being
-- checked is deleted when the check ends, one still sending goes stale.
create function public.academy_lessons_forget_video()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.academy_videos
  set state = 'deleted', deleted_at = now()
  where lesson_id = old.id and state = 'ready';

  return old;
end;
$$;

create trigger academy_lessons_forget_video_on_delete
  before delete on public.academy_lessons
  for each row
  execute function public.academy_lessons_forget_video();

-- The member's lesson, or OGA02 when it does not see it; OGK01 when it is
-- locked. Answers the course and the lesson's row of academy_member_lessons.
create function public.academy_find_open_lesson(p_user uuid, p_lesson uuid)
returns public.academy_courses
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
  v_locked boolean;
begin
  perform public.academy_require_view(p_user);

  select c.* into v_course
  from public.academy_lessons l
  join public.academy_courses c on c.id = l.course_id
  where l.id = p_lesson;

  if not found or not public.academy_course_visible(p_user, v_course) then
    raise exception 'no such lesson'
      using errcode = 'OGA02';
  end if;

  select x.module_locked into v_locked
  from public.academy_member_lessons(p_user, v_course) x
  where x.lesson_id = p_lesson;

  if not found then
    raise exception 'no such lesson'
      using errcode = 'OGA02';
  end if;

  if v_locked or public.academy_course_xp_missing(p_user, v_course) is not null then
    raise exception 'the lesson is locked'
      using errcode = 'OGK01';
  end if;

  return v_course;
end;
$$;

-- Saves the member's place in a lesson. The furthest point moves up by at
-- most twice the time since the previous report (or the opening) plus 30
-- seconds, so a jump ahead is not watched; a completed lesson only moves its
-- resume point. The lesson completes from 90 % or when p_manual; completed
-- now it gives 2 XP once, and the course it completes 15 XP once. Under the
-- account's access row lock, so two completions of the same account never
-- miss the course's.
create function public.academy_record_progress(p_user uuid, p_lesson uuid, p_position integer, p_manual boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses := public.academy_find_open_lesson(p_user, p_lesson);
  v_duration integer := (select duration_seconds from public.academy_lessons where id = p_lesson);
  v_progress public.academy_lesson_progress;
  v_xp_before integer;
  v_xp integer := 0;
  v_completion text;
  v_reach numeric;
begin
  -- Serialises the account's completions.
  v_xp_before := (public.access_lock_account_row(p_user)).xp;

  insert into public.academy_lesson_progress (user_id, lesson_id)
  values (p_user, p_lesson)
  on conflict (user_id, lesson_id) do nothing;

  select * into v_progress
  from public.academy_lesson_progress
  where user_id = p_user and lesson_id = p_lesson
  for update;

  if p_position is not null then
    v_progress.position_seconds := least(greatest(p_position, 0), v_duration);

    if v_progress.completion is null then
      v_reach := v_progress.furthest_seconds
        + 2 * extract(epoch from now() - coalesce(v_progress.reported_at, v_progress.started_at)) + 30;
      v_progress.furthest_seconds := greatest(
        v_progress.furthest_seconds,
        least(v_progress.position_seconds, floor(v_reach))::integer
      );
    end if;
  end if;

  v_completion := v_progress.completion;

  if v_completion is null then
    if p_manual then
      v_completion := 'manual';
    elsif v_progress.furthest_seconds * 10 >= v_duration * 9 then
      v_completion := 'watched';
    end if;
  end if;

  update public.academy_lesson_progress
  set position_seconds = v_progress.position_seconds,
      furthest_seconds = v_progress.furthest_seconds,
      completion = v_completion,
      completed_at = case when v_completion is null then null else coalesce(completed_at, date_trunc('milliseconds', now())) end,
      reported_at = date_trunc('milliseconds', now())
  where user_id = p_user and lesson_id = p_lesson;

  if v_progress.completion is null and v_completion is not null then
    v_xp := public.academy_award_xp(p_user, 'academy_lesson', p_lesson::text) - v_xp_before;
    perform public.content_view_record(p_user, 'lesson', p_lesson::text, 100::smallint);

    if not exists (select 1 from public.academy_member_lessons(p_user, v_course) x where not x.completed) then
      insert into public.academy_course_completions (user_id, course_id)
      values (p_user, v_course.id)
      on conflict (user_id, course_id) do nothing;

      if found then
        v_xp := public.academy_award_xp(p_user, 'academy_course', v_course.id::text) - v_xp_before;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'positionSeconds', v_progress.position_seconds,
    'furthestSeconds', v_progress.furthest_seconds,
    'completed', v_completion is not null,
    'xpGained', v_xp,
    'courseCompleted', exists (
      select 1 from public.academy_course_completions where user_id = p_user and course_id = v_course.id
    )
  );
end;
$$;

-- The video of a request or an upload of the account: OGA02 when it is gone,
-- OGA01 when it is another's and the account is no admin. p_lock locks it.
create function public.academy_find_upload(p_user uuid, p_video uuid, p_lock boolean)
returns public.academy_videos
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos;
begin
  perform public.academy_require_teacher(p_user);

  if p_lock then
    select * into v_video from public.academy_videos where id = p_video for update;
  else
    select * into v_video from public.academy_videos where id = p_video;
  end if;

  if not found then
    raise exception 'no such video'
      using errcode = 'OGA02';
  end if;

  if v_video.uploaded_by is distinct from p_user and not public.access_holds_admin(p_user) then
    raise exception 'the video is another account''s'
      using errcode = 'OGA01';
  end if;

  return v_video;
end;
$$;

-- OGA06 when the reservation's numbers are not a video the Worker may take.
create function public.academy_check_reservation(
  p_size_bytes bigint,
  p_duration_seconds integer,
  p_width integer,
  p_height integer,
  p_part_size integer
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.academy_require_within_limits(p_duration_seconds, p_size_bytes);

  if p_width is null or p_height is null or p_width < 1 or p_height < 1
    or greatest(p_width, p_height) > 1280 or least(p_width, p_height) > 720
    or p_part_size is null or p_part_size not between 5242880 and 104857600
    or ceil(p_size_bytes::numeric / p_part_size) > 10000 then
    raise exception 'the reservation is invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

-- Reserves the space of a new video for a lesson and answers its upload.
create function public.academy_insert_video(
  p_user uuid,
  p_lesson uuid,
  p_request uuid,
  p_size_bytes bigint,
  p_duration_seconds integer,
  p_width integer,
  p_height integer,
  p_part_size integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos;
  v_id uuid := gen_random_uuid();
begin
  insert into public.academy_videos (
    id, lesson_id, request_id, uploaded_by, object_key, reserved_bytes, duration_seconds, width, height,
    part_size, part_count
  )
  values (
    v_id, p_lesson, p_request, p_user, 'vid/' || v_id::text, p_size_bytes, p_duration_seconds, p_width, p_height,
    p_part_size, ceil(p_size_bytes::numeric / p_part_size)::integer
  )
  returning * into v_video;

  perform public.academy_audit(
    p_user,
    'academy.video_reserved',
    jsonb_build_object('videoId', v_id, 'lessonId', p_lesson, 'requestId', p_request, 'sizeBytes', p_size_bytes)
  );

  return jsonb_build_object('videoId', v_video.id, 'partSize', v_video.part_size, 'partCount', v_video.part_count);
end;
$$;

-- Members -----------------------------------------------------------------------

-- GET /academy/tracks: the published tracks with a course the member sees,
-- in order.
create function public.academy_tracks(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.academy_require_view(p_user);

  return jsonb_build_object(
    'continue', public.academy_continue_json(p_user),
    'tracks', coalesce(
      (select jsonb_agg(
         jsonb_build_object(
           'id', t.id,
           'title', t.title,
           'levelId', t.level_id,
           'levelName', (select l.name from public.access_levels l where l.id = t.level_id),
           'locked', public.academy_xp_missing(p_user, t.level_id) is not null,
           'xpMissing', public.academy_xp_missing(p_user, t.level_id),
           'courses', t.courses
         )
         order by t.position, t.created_at, t.id
       )
       from (
         select t0.*, (
           select jsonb_agg(public.academy_course_card(p_user, c) order by c.position, c.created_at, c.id)
           from public.academy_courses c
           where c.track_id = t0.id and public.academy_course_visible(p_user, c)
         ) as courses
         from public.academy_tracks t0
         where t0.status = 'published'
       ) t
       where t.courses is not null),
      '[]'::jsonb
    )
  );
end;
$$;

-- GET /academy/courses/{id}: {course}.
create function public.academy_course(p_user uuid, p_course uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
  v_track public.academy_tracks;
  v_level_locked boolean;
  v_number integer;
  v_continue jsonb;
begin
  perform public.academy_require_view(p_user);
  v_course := public.academy_find_member_course(p_user, p_course);
  select * into v_track from public.academy_tracks where id = v_course.track_id;
  v_level_locked := public.academy_course_xp_missing(p_user, v_course) is not null;
  v_number := public.academy_course_number(p_user, v_course);
  v_continue := public.academy_continue_json(p_user);

  return jsonb_build_object('course', (
    with lessons as (
      select * from public.academy_member_lessons(p_user, v_course)
    )
    select jsonb_build_object(
      'id', v_course.id,
      'title', v_course.title,
      'description', v_course.description,
      'teacher', public.academy_nickname_json(v_course.teacher_id),
      'track', case when v_track.id is null then null else jsonb_build_object(
        'id', v_track.id,
        'title', v_track.title,
        'levelName', (select l.name from public.access_levels l where l.id = v_track.level_id)
      ) end,
      'positionInTrack', case when v_track.id is null then null else jsonb_build_object(
        'position', v_number,
        'courses', (
          select count(*) from public.academy_courses c
          where c.track_id = v_track.id and public.academy_course_visible(p_user, c)
        )
      ) end,
      'audience', case when v_course.audience_min_level_id is null then null else jsonb_build_object(
        'levelName', (select l.name from public.access_levels l where l.id = v_course.audience_min_level_id),
        'planName', (select p.name from public.access_plans p where p.id = v_course.audience_min_plan_id)
      ) end,
      'progression', public.academy_progression_json(v_course.progression),
      'coverUrl', public.academy_cover_url(v_course.cover_image_id),
      'supportText', public.academy_text_json(v_course.support_text_id, p_user),
      'progress', (
        select jsonb_build_object(
          'completedLessons', count(*) filter (where x.completed),
          'lessons', count(*),
          'percent', case
            when count(*) = 0 then 0
            when bool_and(x.completed) then 100
            else least(99, round(100.0 * count(*) filter (where x.completed) / count(*)))::integer
          end
        )
        from lessons x
      ),
      'durationSeconds', (select coalesce(sum(x.duration_seconds), 0) from lessons x),
      'nextLessonId', case when v_level_locked then null else coalesce(
        case when (v_continue ->> 'courseId')::uuid = v_course.id then (v_continue ->> 'lessonId')::uuid end,
        (select x.lesson_id from lessons x where not x.completed and not x.module_locked order by x.ordinal limit 1)
      ) end,
      'modules', coalesce(
        (select jsonb_agg(
           jsonb_build_object(
             'id', m.module_id,
             'title', m.module_title,
             'locked', v_level_locked or m.module_locked,
             'lockedReason', case
               when v_level_locked then 'level'
               when m.module_locked then 'previousModule'
             end,
             'completed', m.module_completed,
             'lessons', (
               select jsonb_agg(public.academy_lesson_row_json(x, v_number, v_level_locked) order by x.ordinal)
               from lessons x
               where x.module_id = m.module_id
             )
           )
           order by m.module_number
         )
         from (
           select distinct x.module_id, x.module_number, x.module_title, x.module_locked, x.module_completed
           from lessons x
         ) m),
        '[]'::jsonb
      )
    )
  ));
end;
$$;

-- GET /academy/lessons/{id}: {lesson}; marks the lesson started and records
-- the view. A locked lesson is OGK01.
create function public.academy_lesson(p_user uuid, p_lesson uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses := public.academy_find_open_lesson(p_user, p_lesson);
  v_lesson record;
  v_number integer := public.academy_course_number(p_user, v_course);
begin
  insert into public.academy_lesson_progress (user_id, lesson_id)
  values (p_user, p_lesson)
  on conflict (user_id, lesson_id) do nothing;

  perform public.content_view_record(p_user, 'lesson', p_lesson::text, null);

  select * into v_lesson from public.academy_member_lessons(p_user, v_course) x where x.lesson_id = p_lesson;

  return jsonb_build_object('lesson', (
    with lessons as (
      select * from public.academy_member_lessons(p_user, v_course)
    )
    select jsonb_build_object(
      'id', p_lesson,
      'number', v_number || '.' || v_lesson.ordinal,
      'title', v_lesson.lesson_title,
      'summary', v_lesson.lesson_summary,
      'teacher', public.academy_nickname_json(coalesce(v_lesson.teacher_id, v_course.teacher_id)),
      'module', jsonb_build_object('id', v_lesson.module_id, 'number', v_lesson.module_number, 'title', v_lesson.module_title),
      'course', jsonb_build_object(
        'id', v_course.id,
        'title', v_course.title,
        'progress', (
          select jsonb_build_object(
            'completedLessons', count(*) filter (where x.completed),
            'lessons', count(*),
            'percent', case
              when bool_and(x.completed) then 100
              else least(99, round(100.0 * count(*) filter (where x.completed) / count(*)))::integer
            end
          )
          from lessons x
        )
      ),
      'durationSeconds', v_lesson.duration_seconds,
      'positionSeconds', v_lesson.position_seconds,
      'completed', v_lesson.completed,
      'supportText', public.academy_text_json(v_lesson.support_text_id, p_user),
      'siblings', (
        select jsonb_agg(public.academy_lesson_row_json(x, v_number, false) order by x.ordinal)
        from lessons x
        where x.module_id = v_lesson.module_id
      ),
      'nextModule', (
        select jsonb_build_object(
          'id', m.module_id,
          'number', m.module_number,
          'title', m.module_title,
          'locked', m.module_locked,
          'lessons', (
            select jsonb_agg(public.academy_lesson_row_json(x, v_number, false) order by x.ordinal)
            from lessons x
            where x.module_id = m.module_id
          )
        )
        from (select distinct x.module_id, x.module_number, x.module_title, x.module_locked from lessons x) m
        where m.module_number = v_lesson.module_number + 1
      ),
      'next', (
        select jsonb_build_object(
          'id', x.lesson_id,
          'number', v_number || '.' || x.ordinal,
          'title', x.lesson_title,
          'locked', x.module_locked
        )
        from lessons x
        where x.ordinal = v_lesson.ordinal + 1
      ),
      'videoUrl', '/academy/videos/' || v_lesson.video_id::text
    )
  ));
end;
$$;

-- GET /academy/videos/{videoId}: every check in one read, since the request
-- carries only the playback cookie. Answers the outcome and, only when open,
-- the object to stream.
create function public.academy_video_access(p_user uuid, p_session uuid, p_video uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_context jsonb := public.access_context(p_user, p_session);
  v_course public.academy_courses;
  v_lesson uuid;
  v_video public.academy_videos;
  v_locked boolean;
begin
  if not coalesce((v_context ->> 'open')::boolean, false) then
    return jsonb_build_object('outcome', 'unauthorized');
  end if;

  if coalesce((v_context ->> 'mustChangePassword')::boolean, false) then
    return jsonb_build_object('outcome', 'password-change-required');
  end if;

  if not public.academy_allows(p_user, 'view') then
    return jsonb_build_object('outcome', 'forbidden');
  end if;

  select v.* into v_video from public.academy_videos v where v.id = p_video and v.state = 'ready';
  select l.id into v_lesson from public.academy_lessons l where l.video_id = v_video.id;
  select c.* into v_course from public.academy_courses c join public.academy_lessons l on l.course_id = c.id where l.id = v_lesson;

  if v_lesson is null or not public.academy_course_visible(p_user, v_course) then
    return jsonb_build_object('outcome', 'not-found');
  end if;

  select x.module_locked into v_locked from public.academy_member_lessons(p_user, v_course) x where x.lesson_id = v_lesson;

  if v_locked or public.academy_course_xp_missing(p_user, v_course) is not null then
    return jsonb_build_object('outcome', 'locked');
  end if;

  return jsonb_build_object(
    'outcome', 'open',
    'objectKey', v_video.object_key,
    'sizeBytes', v_video.size_bytes,
    'lessonId', v_lesson
  );
end;
$$;

-- PUT /academy/lessons/{id}/progress.
create function public.academy_save_progress(p_user uuid, p_lesson uuid, p_position integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_position is null or p_position not between 0 and 86400 then
    raise exception 'the position is invalid'
      using errcode = 'OGA06';
  end if;

  return public.academy_record_progress(p_user, p_lesson, p_position, false);
end;
$$;

-- POST /academy/lessons/{id}/complete: «Concluir aula».
create function public.academy_complete_lesson(p_user uuid, p_lesson uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  return public.academy_record_progress(p_user, p_lesson, null, true);
end;
$$;

-- Teachers ----------------------------------------------------------------------

-- GET /academy/teaching.
create function public.academy_teaching(p_user uuid, p_ceiling_bytes bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin boolean := public.access_holds_admin(p_user);
begin
  perform public.academy_require_teacher(p_user);
  perform public.academy_check_ceiling(p_ceiling_bytes);

  return jsonb_build_object(
    'courses', coalesce(
      (select jsonb_agg(
         jsonb_build_object(
           'id', c.id,
           'title', c.title,
           'modules', coalesce(
             (select jsonb_agg(
                jsonb_build_object(
                  'id', m.id,
                  'title', m.title,
                  'lessons', (select count(*) from public.academy_lessons l where l.module_id = m.id),
                  'limit', (select max_videos_per_module from public.academy_video_limits)
                )
                order by m.position, m.id
              )
              from public.academy_modules m
              where m.course_id = c.id),
             '[]'::jsonb
           )
         )
         order by c.title collate "C", c.id
       )
       from public.academy_courses c
       where v_admin or c.teacher_id = p_user),
      '[]'::jsonb
    ),
    'requests', coalesce(
      (select jsonb_agg(public.academy_request_json(r) order by r.created_at desc, r.id)
       from public.academy_video_requests r
       where r.requested_by = p_user
         and (public.academy_request_status(r) in ('pending', 'approved')
              or coalesce(r.decided_at, r.created_at) > now() - interval '30 days')),
      '[]'::jsonb
    ),
    'limits', public.academy_limits_json(),
    'space', public.academy_space_json(p_ceiling_bytes, false),
    'termAccepted', exists (
      select 1 from public.academy_teacher_terms where user_id = p_user and version = public.academy_term_version()
    )
  );
end;
$$;

-- POST /academy/video-requests.
create function public.academy_request_video(
  p_user uuid,
  p_course uuid,
  p_module uuid,
  p_title text,
  p_summary text,
  p_duration_seconds integer,
  p_size_bytes bigint,
  p_accept_term boolean,
  p_ceiling_bytes bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
  v_request public.academy_video_requests;
begin
  perform public.academy_require_teacher(p_user);
  perform public.academy_check_ceiling(p_ceiling_bytes);

  v_course := public.academy_lock_course(p_course, false, null);

  if v_course.teacher_id is distinct from p_user and not public.access_holds_admin(p_user) then
    raise exception 'no such course'
      using errcode = 'OGA02';
  end if;

  if not exists (select 1 from public.academy_modules where id = p_module and course_id = p_course) then
    raise exception 'no such module'
      using errcode = 'OGA02';
  end if;

  if not exists (
    select 1 from public.academy_teacher_terms where user_id = p_user and version = public.academy_term_version()
  ) then
    if not coalesce(p_accept_term, false) then
      raise exception 'the term must be accepted'
        using errcode = 'OGK04';
    end if;

    insert into public.academy_teacher_terms (user_id, version) values (p_user, public.academy_term_version());
    perform public.academy_audit(p_user, 'academy.term_accepted', jsonb_build_object('version', public.academy_term_version()));
  end if;

  if p_title is null or char_length(p_title) not between 1 and 80
    or p_summary is null or char_length(p_summary) > 600 then
    raise exception 'the request is invalid'
      using errcode = 'OGA06';
  end if;

  perform public.academy_require_within_limits(p_duration_seconds, p_size_bytes);

  if public.academy_space_used() >= public.academy_ceiling(p_ceiling_bytes) then
    raise exception 'the space for videos is full'
      using errcode = 'OGK02';
  end if;

  perform public.academy_require_module_room(p_module);

  insert into public.academy_video_requests (course_id, module_id, requested_by, title, summary, duration_seconds, size_bytes)
  values (p_course, p_module, p_user, p_title, p_summary, p_duration_seconds, p_size_bytes)
  returning * into v_request;

  perform public.academy_audit(
    p_user,
    'academy.video_requested',
    jsonb_build_object('requestId', v_request.id, 'courseId', p_course, 'moduleId', p_module, 'title', p_title)
  );

  return jsonb_build_object('request', public.academy_request_json(v_request));
end;
$$;

-- DELETE /academy/video-requests/{id}: the account's own pending or approved
-- request; its draft lesson and any upload go. Answers the uploads the
-- Worker aborts in R2.
create function public.academy_cancel_request(p_user uuid, p_request uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_request public.academy_video_requests;
  v_aborted jsonb := '[]'::jsonb;
begin
  perform public.academy_require_teacher(p_user);
  perform public.academy_lock_course((select course_id from public.academy_video_requests where id = p_request), false, null);

  select * into v_request from public.academy_video_requests where id = p_request for update;

  if not found or v_request.requested_by <> p_user then
    raise exception 'no such request'
      using errcode = 'OGA02';
  end if;

  if public.academy_request_status(v_request) not in ('pending', 'approved') then
    raise exception 'the request is closed'
      using errcode = 'OGK06';
  end if;

  if v_request.lesson_id is not null then
    v_aborted := public.academy_abort_lesson_uploads(v_request.lesson_id, 'cancelled');
    delete from public.academy_lessons where id = v_request.lesson_id and video_id is null;
  end if;

  update public.academy_video_requests
  set status = 'cancelled'
  where id = p_request
  returning * into v_request;

  perform public.academy_audit(p_user, 'academy.request_cancelled', jsonb_build_object('requestId', p_request));

  return jsonb_build_object('request', public.academy_request_json(v_request), 'aborted', v_aborted);
end;
$$;

-- POST /academy/video-requests/{id}/upload: reserves the space of the video
-- of an approved request, within 60 s of the approved duration. A previous
-- upload of the request still sending is given up (answered in aborted, for
-- the Worker to abort in R2).
create function public.academy_reserve_upload(
  p_user uuid,
  p_request uuid,
  p_size_bytes bigint,
  p_duration_seconds integer,
  p_width integer,
  p_height integer,
  p_part_size integer,
  p_ceiling_bytes bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_request public.academy_video_requests;
  v_aborted jsonb;
begin
  perform public.academy_require_teacher(p_user);
  perform public.academy_lock_course((select course_id from public.academy_video_requests where id = p_request), false, null);

  select * into v_request from public.academy_video_requests where id = p_request for update;

  if not found or v_request.requested_by <> p_user then
    raise exception 'no such request'
      using errcode = 'OGA02';
  end if;

  if v_request.status <> 'approved' or v_request.lesson_id is null then
    raise exception 'the request is closed'
      using errcode = 'OGK06';
  end if;

  if v_request.expires_at <= now() then
    raise exception 'the approval expired'
      using errcode = 'OGK05';
  end if;

  perform public.academy_check_reservation(p_size_bytes, p_duration_seconds, p_width, p_height, p_part_size);

  if abs(p_duration_seconds - v_request.duration_seconds) > 60 then
    raise exception 'the duration differs from the approved one'
      using errcode = 'OGK07';
  end if;

  v_aborted := public.academy_abort_lesson_uploads(v_request.lesson_id, 'replaced');
  perform public.academy_require_space(p_ceiling_bytes, p_size_bytes);

  return public.academy_insert_video(
    p_user, v_request.lesson_id, p_request, p_size_bytes, p_duration_seconds, p_width, p_height, p_part_size
  ) || jsonb_build_object('aborted', v_aborted);
end;
$$;

-- POST /admin/academy/lessons/{id}/upload: an admin's video, with no
-- request; when it is ready it replaces the lesson's. A previous upload of
-- the lesson still sending is given up, as above.
create function public.academy_admin_reserve_upload(
  p_actor uuid,
  p_lesson uuid,
  p_size_bytes bigint,
  p_duration_seconds integer,
  p_width integer,
  p_height integer,
  p_part_size integer,
  p_ceiling_bytes bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_aborted jsonb;
begin
  perform public.access_require_admin(p_actor);
  perform public.academy_lock_lesson(p_lesson, false, null);
  perform public.academy_check_reservation(p_size_bytes, p_duration_seconds, p_width, p_height, p_part_size);

  v_aborted := public.academy_abort_lesson_uploads(p_lesson, 'replaced');
  perform public.academy_require_space(p_ceiling_bytes, p_size_bytes);

  return public.academy_insert_video(
    p_actor, p_lesson, null, p_size_bytes, p_duration_seconds, p_width, p_height, p_part_size
  ) || jsonb_build_object('aborted', v_aborted);
end;
$$;

-- Records the R2 multipart upload's id, once, right after it was created.
create function public.academy_upload_started(p_user uuid, p_video uuid, p_upload_id text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos := public.academy_find_upload(p_user, p_video, true);
begin
  if v_video.state <> 'uploading' or v_video.r2_upload_id is not null then
    raise exception 'the upload already started'
      using errcode = 'OGK09';
  end if;

  if p_upload_id is null or char_length(p_upload_id) not between 1 and 1024 then
    raise exception 'the upload id is invalid'
      using errcode = 'OGA06';
  end if;

  update public.academy_videos set r2_upload_id = p_upload_id where id = p_video returning * into v_video;

  return public.academy_upload_json(v_video);
end;
$$;

-- PUT /academy/uploads/{videoId}/parts/{n}: what that part must be.
create function public.academy_upload_part(p_user uuid, p_video uuid, p_part integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos := public.academy_find_upload(p_user, p_video, false);
begin
  if v_video.state <> 'uploading' or v_video.r2_upload_id is null or v_video.lesson_id is null then
    raise exception 'the upload is not running'
      using errcode = 'OGK09';
  end if;

  if p_part is null or p_part not between 1 and v_video.part_count then
    raise exception 'no such part'
      using errcode = 'OGA06';
  end if;

  return jsonb_build_object(
    'objectKey', v_video.object_key,
    'uploadId', v_video.r2_upload_id,
    'partNumber', p_part,
    'sizeBytes', case
      when p_part < v_video.part_count then v_video.part_size::bigint
      else v_video.reserved_bytes - v_video.part_size::bigint * (v_video.part_count - 1)
    end
  );
end;
$$;

-- After R2 accepted a part: keeps its ETag (a part sent again replaces it).
create function public.academy_upload_part_done(p_user uuid, p_video uuid, p_part integer, p_etag text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos := public.academy_find_upload(p_user, p_video, true);
begin
  if v_video.state <> 'uploading' or v_video.r2_upload_id is null then
    raise exception 'the upload is not running'
      using errcode = 'OGK09';
  end if;

  if p_part is null or p_part not between 1 and v_video.part_count
    or p_etag is null or char_length(p_etag) not between 1 and 200 then
    raise exception 'the part is invalid'
      using errcode = 'OGA06';
  end if;

  insert into public.academy_video_parts (video_id, part_number, etag)
  values (p_video, p_part, p_etag)
  on conflict (video_id, part_number) do update set etag = excluded.etag, uploaded_at = now();

  return public.academy_upload_json(v_video);
end;
$$;

-- POST /academy/uploads/{videoId}/complete, first step: every part is in;
-- the video goes to checking and the Worker completes the multipart upload.
create function public.academy_complete_upload(p_user uuid, p_video uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos := public.academy_find_upload(p_user, p_video, true);
begin
  if v_video.state <> 'uploading' or v_video.r2_upload_id is null or v_video.lesson_id is null then
    raise exception 'the upload is not running'
      using errcode = 'OGK09';
  end if;

  if (select count(*) from public.academy_video_parts where video_id = p_video) <> v_video.part_count then
    raise exception 'a part is missing'
      using errcode = 'OGK10';
  end if;

  update public.academy_videos set state = 'checking' where id = p_video;

  return jsonb_build_object(
    'videoId', v_video.id,
    'objectKey', v_video.object_key,
    'uploadId', v_video.r2_upload_id,
    'sizeBytes', v_video.reserved_bytes,
    'durationSeconds', v_video.duration_seconds,
    'width', v_video.width,
    'height', v_video.height,
    'parts', (
      select jsonb_agg(jsonb_build_object('partNumber', x.part_number, 'etag', x.etag) order by x.part_number)
      from public.academy_video_parts x
      where x.video_id = p_video
    )
  );
end;
$$;

-- After the MP4 check passed: the video is ready and becomes the lesson's.
create function public.academy_video_ready(
  p_user uuid,
  p_video uuid,
  p_size_bytes bigint,
  p_duration_seconds integer,
  p_width integer,
  p_height integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos := public.academy_find_upload(p_user, p_video, false);
  v_old uuid;
begin
  if v_video.lesson_id is not null then
    perform public.academy_lock_lesson(v_video.lesson_id, false, null);
  end if;

  select * into v_video from public.academy_videos where id = p_video for update;

  if v_video.state <> 'checking' then
    raise exception 'the video is not being checked'
      using errcode = 'OGK09';
  end if;

  if p_size_bytes is distinct from v_video.reserved_bytes
    or p_duration_seconds is null or abs(p_duration_seconds - v_video.duration_seconds) > 1
    or p_width is distinct from v_video.width or p_height is distinct from v_video.height then
    raise exception 'the file differs from the reservation'
      using errcode = 'OGA06';
  end if;

  if v_video.lesson_id is null then
    update public.academy_videos
    set state = 'deleted', size_bytes = p_size_bytes, deleted_at = now()
    where id = p_video;

    return jsonb_build_object('state', 'deleted');
  end if;

  select video_id into v_old from public.academy_lessons where id = v_video.lesson_id;

  update public.academy_videos
  set state = 'deleted', deleted_at = now()
  where id = v_old and state = 'ready';

  update public.academy_videos
  set state = 'ready', size_bytes = p_size_bytes, duration_seconds = p_duration_seconds,
      ready_at = date_trunc('milliseconds', now())
  where id = p_video;

  update public.academy_lessons
  set video_id = p_video, duration_seconds = p_duration_seconds, updated_at = date_trunc('milliseconds', now())
  where id = v_video.lesson_id;

  perform public.academy_stamp_lessons((select course_id from public.academy_lessons where id = v_video.lesson_id));

  update public.academy_video_requests set status = 'uploaded' where id = v_video.request_id;

  perform public.academy_audit(
    p_user,
    'academy.video_ready',
    jsonb_build_object('videoId', p_video, 'lessonId', v_video.lesson_id, 'replacedVideoId', v_old, 'sizeBytes', p_size_bytes)
  );

  return jsonb_build_object('state', 'ready');
end;
$$;

-- The MP4 check refused the file, which the Worker already deleted.
create function public.academy_video_fail(p_user uuid, p_video uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos := public.academy_find_upload(p_user, p_video, true);
begin
  if v_video.state not in ('uploading', 'checking') then
    raise exception 'the video is not being sent'
      using errcode = 'OGK09';
  end if;

  update public.academy_videos
  set state = 'failed', failure_reason = left(coalesce(nullif(p_reason, ''), 'invalid'), 200)
  where id = p_video;

  perform public.academy_audit(
    p_user, 'academy.video_failed', jsonb_build_object('videoId', p_video, 'reason', left(coalesce(nullif(p_reason, ''), 'invalid'), 200))
  );

  return jsonb_build_object('videoId', p_video, 'state', 'failed');
end;
$$;

-- DELETE /academy/uploads/{videoId}: the Worker then aborts the multipart
-- upload.
create function public.academy_abort_upload(p_user uuid, p_video uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos := public.academy_find_upload(p_user, p_video, true);
begin
  if v_video.state <> 'uploading' then
    raise exception 'the upload is not running'
      using errcode = 'OGK09';
  end if;

  update public.academy_videos set state = 'failed', failure_reason = 'aborted' where id = p_video;

  perform public.academy_audit(p_user, 'academy.video_aborted', jsonb_build_object('videoId', p_video));

  return jsonb_build_object(
    'videoId', p_video, 'state', 'failed', 'objectKey', v_video.object_key, 'uploadId', v_video.r2_upload_id
  );
end;
$$;

-- Admins -------------------------------------------------------------------------

-- GET /admin/academy.
create function public.academy_admin_overview(p_actor uuid, p_ceiling_bytes bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);
  perform public.academy_check_ceiling(p_ceiling_bytes);

  return jsonb_build_object(
    'space', public.academy_space_json(p_ceiling_bytes, true),
    'limits', public.academy_limits_json(),
    'requests', coalesce(
      (select jsonb_agg(public.academy_request_json(r) order by r.status desc, coalesce(r.expires_at, r.created_at), r.id)
       from public.academy_video_requests r
       where public.academy_request_status(r) in ('pending', 'approved')),
      '[]'::jsonb
    ),
    'tracks', coalesce(
      (select jsonb_agg(public.academy_admin_track_json(t) order by t.position, t.created_at, t.id)
       from public.academy_tracks t),
      '[]'::jsonb
    ),
    'looseCourses', coalesce(
      (select jsonb_agg(public.academy_admin_course_card(c) order by c.title collate "C", c.id)
       from public.academy_courses c
       where c.track_id is null),
      '[]'::jsonb
    ),
    'teachers', public.academy_teachers_json(),
    'supportTexts', coalesce(
      (select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title) order by t.title collate "C", t.id)
       from (
         select id, title from public.library_texts
         where status = 'published'
         order by title collate "C", id
         limit 500
       ) t),
      '[]'::jsonb
    )
  );
end;
$$;

create function public.academy_admin_space(p_actor uuid, p_ceiling_bytes bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);
  perform public.academy_check_ceiling(p_ceiling_bytes);

  return public.academy_space_json(p_ceiling_bytes, true);
end;
$$;

-- Tracks.

create function public.academy_admin_create_track(p_actor uuid, p_fields jsonb)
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
  perform public.academy_check_fields(p_fields, array['title', 'description', 'levelId']);
  perform pg_advisory_xact_lock(hashtext('academy_tracks'));

  begin
    insert into public.academy_tracks (title, description, level_id, position)
    values (
      public.academy_text_field(p_fields, 'title'),
      coalesce(public.academy_text_field(p_fields, 'description'), ''),
      public.academy_text_field(p_fields, 'levelId'),
      (select coalesce(max(position), 0) + 1 from public.academy_tracks)
    )
    returning * into v_track;
  exception
    when check_violation or not_null_violation or foreign_key_violation then
      raise exception 'the track is invalid'
        using errcode = 'OGA06';
  end;

  perform public.academy_audit(p_actor, 'academy.track_created', jsonb_build_object('trackId', v_track.id, 'title', v_track.title));

  return jsonb_build_object('track', public.academy_admin_track_json(v_track));
end;
$$;

create function public.academy_admin_update_track(p_actor uuid, p_track uuid, p_version integer, p_fields jsonb)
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
  perform public.academy_check_fields(p_fields, array['title', 'description', 'levelId', 'position']);
  perform pg_advisory_xact_lock(hashtext('academy_tracks'));
  v_track := public.academy_lock_track(p_track, p_version);

  begin
    update public.academy_tracks
    set title = case when p_fields ? 'title' then public.academy_text_field(p_fields, 'title') else title end,
        description = case when p_fields ? 'description' then public.academy_text_field(p_fields, 'description') else description end,
        level_id = case when p_fields ? 'levelId' then public.academy_text_field(p_fields, 'levelId') else level_id end,
        version = version + 1,
        updated_at = date_trunc('milliseconds', now())
    where id = p_track;
  exception
    when check_violation or not_null_violation or foreign_key_violation then
      raise exception 'the track is invalid'
        using errcode = 'OGA06';
  end;

  if p_fields ? 'position' then
    perform public.academy_place_track(p_track, public.academy_int_field(p_fields, 'position'));
  end if;

  perform public.academy_audit(p_actor, 'academy.track_edited', jsonb_build_object('trackId', p_track, 'fields', p_fields));

  select * into v_track from public.academy_tracks where id = p_track;

  return jsonb_build_object('track', public.academy_admin_track_json(v_track));
end;
$$;

-- Its courses stay, with no track.
create function public.academy_admin_delete_track(p_actor uuid, p_track uuid, p_version integer)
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
  v_track := public.academy_lock_track(p_track, p_version);

  delete from public.academy_tracks where id = p_track;

  perform public.academy_audit(p_actor, 'academy.track_deleted', jsonb_build_object('trackId', p_track, 'title', v_track.title));

  return jsonb_build_object('id', p_track);
end;
$$;

create function public.academy_admin_set_track_status(p_actor uuid, p_track uuid, p_status text)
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

  if p_status is null or p_status not in ('draft', 'published') then
    raise exception 'the status is invalid'
      using errcode = 'OGA06';
  end if;

  select * into v_track from public.academy_tracks where id = p_track for update;

  if not found then
    raise exception 'no such track'
      using errcode = 'OGA02';
  end if;

  if v_track.status <> p_status then
    update public.academy_tracks
    set status = p_status,
        published_at = case when p_status = 'published' then coalesce(published_at, date_trunc('milliseconds', now())) else published_at end,
        version = version + 1,
        updated_at = date_trunc('milliseconds', now())
    where id = p_track
    returning * into v_track;

    perform public.academy_audit(
      p_actor,
      case p_status when 'published' then 'academy.track_published' else 'academy.track_unpublished' end,
      jsonb_build_object('trackId', p_track, 'title', v_track.title)
    );
  end if;

  return jsonb_build_object('track', public.academy_admin_track_json(v_track));
end;
$$;

-- Courses.

create function public.academy_admin_create_course(p_actor uuid, p_fields jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
  v_track uuid;
begin
  perform public.access_require_admin(p_actor);
  perform public.academy_check_fields(
    p_fields, array['title', 'description', 'trackId', 'teacherId', 'progression', 'supportTextId', 'audience']
  );
  perform pg_advisory_xact_lock(hashtext('academy_courses'));

  v_track := public.academy_uuid_field(p_fields, 'trackId');
  perform public.academy_check_references(
    public.academy_uuid_field(p_fields, 'teacherId'), public.academy_uuid_field(p_fields, 'supportTextId')
  );

  begin
    insert into public.academy_courses (track_id, position, title, description, teacher_id, progression, support_text_id)
    values (
      v_track,
      (select coalesce(max(position), 0) + 1 from public.academy_courses where track_id is not distinct from v_track),
      public.academy_text_field(p_fields, 'title'),
      coalesce(public.academy_text_field(p_fields, 'description'), ''),
      public.academy_uuid_field(p_fields, 'teacherId'),
      coalesce(public.academy_progression_field(p_fields), 'modules_in_order'),
      public.academy_uuid_field(p_fields, 'supportTextId')
    )
    returning * into v_course;
  exception
    when check_violation or not_null_violation or foreign_key_violation then
      raise exception 'the course is invalid'
        using errcode = 'OGA06';
  end;

  perform public.academy_write_audience(v_course.id, p_fields -> 'audience');

  perform public.academy_audit(
    p_actor, 'academy.course_created', jsonb_build_object('courseId', v_course.id, 'title', v_course.title, 'trackId', v_track)
  );

  return jsonb_build_object('course', public.academy_admin_course_json(v_course.id));
end;
$$;

create function public.academy_admin_course(p_actor uuid, p_course uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  if not exists (select 1 from public.academy_courses where id = p_course) then
    raise exception 'no such course'
      using errcode = 'OGA02';
  end if;

  return jsonb_build_object('course', public.academy_admin_course_json(p_course));
end;
$$;

-- A course moved to another track goes last there, unless position says.
create function public.academy_admin_update_course(p_actor uuid, p_course uuid, p_version integer, p_fields jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_course public.academy_courses;
  v_track uuid;
begin
  perform public.access_require_admin(p_actor);
  perform public.academy_check_fields(
    p_fields,
    array['title', 'description', 'trackId', 'teacherId', 'progression', 'supportTextId', 'audience', 'position']
  );
  perform pg_advisory_xact_lock(hashtext('academy_courses'));
  v_course := public.academy_lock_course(p_course, true, p_version);
  v_track := case when p_fields ? 'trackId' then public.academy_uuid_field(p_fields, 'trackId') else v_course.track_id end;

  perform public.academy_check_references(
    public.academy_uuid_field(p_fields, 'teacherId'), public.academy_uuid_field(p_fields, 'supportTextId')
  );

  begin
    update public.academy_courses
    set title = case when p_fields ? 'title' then public.academy_text_field(p_fields, 'title') else title end,
        description = case when p_fields ? 'description' then public.academy_text_field(p_fields, 'description') else description end,
        teacher_id = case when p_fields ? 'teacherId' then public.academy_uuid_field(p_fields, 'teacherId') else teacher_id end,
        progression = case when p_fields ? 'progression' then public.academy_progression_field(p_fields) else progression end,
        support_text_id = case when p_fields ? 'supportTextId' then public.academy_uuid_field(p_fields, 'supportTextId') else support_text_id end,
        track_id = v_track,
        position = case when v_track is distinct from v_course.track_id then (
          select coalesce(max(c.position), 0) + 1 from public.academy_courses c where c.track_id is not distinct from v_track
        ) else position end,
        version = version + 1,
        updated_at = date_trunc('milliseconds', now())
    where id = p_course;
  exception
    when check_violation or not_null_violation or foreign_key_violation then
      raise exception 'the course is invalid'
        using errcode = 'OGA06';
  end;

  if p_fields ? 'audience' then
    perform public.academy_write_audience(p_course, p_fields -> 'audience');
  end if;

  if p_fields ? 'position' then
    perform public.academy_place_course(p_course, public.academy_int_field(p_fields, 'position'));
  end if;

  perform public.academy_audit(p_actor, 'academy.course_edited', jsonb_build_object('courseId', p_course, 'fields', p_fields));

  return jsonb_build_object('course', public.academy_admin_course_json(p_course));
end;
$$;

-- Its modules, lessons, requests and everyone's progress go with it; its
-- videos and cover are deleted, and the hourly job removes their files.
create function public.academy_admin_delete_course(p_actor uuid, p_course uuid, p_version integer)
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
  v_course := public.academy_lock_course(p_course, true, p_version);

  delete from public.academy_courses where id = p_course;

  update public.media_images
  set state = 'deleted', deleted_at = now()
  where id = v_course.cover_image_id and state <> 'deleted';

  perform public.academy_audit(p_actor, 'academy.course_deleted', jsonb_build_object('courseId', p_course, 'title', v_course.title));

  return jsonb_build_object('id', p_course);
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

  if p_status is null or p_status not in ('draft', 'published') then
    raise exception 'the status is invalid'
      using errcode = 'OGA06';
  end if;

  v_course := public.academy_lock_course(p_course, false, null);

  if p_status = 'published' and not exists (
    select 1 from public.academy_lessons l
    join public.academy_videos v on v.id = l.video_id and v.state = 'ready'
    where l.course_id = p_course
  ) then
    raise exception 'the course has no lesson with a ready video'
      using errcode = 'OGK11';
  end if;

  if v_course.status <> p_status then
    update public.academy_courses
    set status = p_status,
        published_at = case when p_status = 'published' then coalesce(published_at, date_trunc('milliseconds', now())) else published_at end,
        version = version + 1,
        updated_at = date_trunc('milliseconds', now())
    where id = p_course;

    perform public.academy_stamp_lessons(p_course);

    perform public.academy_audit(
      p_actor,
      case p_status when 'published' then 'academy.course_published' else 'academy.course_unpublished' end,
      jsonb_build_object('courseId', p_course, 'title', v_course.title)
    );
  end if;

  return jsonb_build_object('course', public.academy_admin_course_json(p_course));
end;
$$;

-- PUT /admin/academy/courses/{id}/cover: the admin's own pending
-- academy-cover image (OGD02 otherwise), or null to remove it; the old
-- cover is deleted.
create function public.academy_admin_set_course_cover(p_actor uuid, p_course uuid, p_image uuid)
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
  v_course := public.academy_lock_course(p_course, false, null);

  if p_image is not distinct from v_course.cover_image_id then
    return jsonb_build_object('course', public.academy_admin_course_json(p_course));
  end if;

  if p_image is not null and not exists (
    select 1 from public.media_images i
    where i.id = p_image and i.user_id = p_actor and i.use = 'academy-cover'
      and i.state = 'pending' and i.expires_at > now()
  ) then
    raise exception 'the image cannot be used'
      using errcode = 'OGD02';
  end if;

  update public.media_images set state = 'attached' where id = p_image;
  update public.media_images
  set state = 'deleted', deleted_at = now()
  where id = v_course.cover_image_id and state <> 'deleted';

  update public.academy_courses
  set cover_image_id = p_image, version = version + 1, updated_at = date_trunc('milliseconds', now())
  where id = p_course;

  perform public.academy_audit(
    p_actor, 'academy.course_cover_changed', jsonb_build_object('courseId', p_course, 'imageId', p_image)
  );

  return jsonb_build_object('course', public.academy_admin_course_json(p_course));
end;
$$;

-- Modules.

create function public.academy_admin_create_module(p_actor uuid, p_course uuid, p_fields jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_module uuid;
begin
  perform public.access_require_admin(p_actor);
  perform public.academy_check_fields(p_fields, array['title']);
  perform public.academy_lock_course(p_course, false, null);

  begin
    insert into public.academy_modules (course_id, position, title)
    values (
      p_course,
      (select coalesce(max(position), 0) + 1 from public.academy_modules where course_id = p_course),
      public.academy_text_field(p_fields, 'title')
    )
    returning id into v_module;
  exception
    when check_violation or not_null_violation then
      raise exception 'the module is invalid'
        using errcode = 'OGA06';
  end;

  perform public.academy_audit(p_actor, 'academy.module_created', jsonb_build_object('courseId', p_course, 'moduleId', v_module));

  return jsonb_build_object('course', public.academy_admin_course_json(p_course));
end;
$$;

create function public.academy_admin_update_module(p_actor uuid, p_module uuid, p_version integer, p_fields jsonb)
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
  perform public.academy_check_fields(p_fields, array['title', 'position']);
  v_module := public.academy_lock_module(p_module, true, p_version);

  begin
    update public.academy_modules
    set title = case when p_fields ? 'title' then public.academy_text_field(p_fields, 'title') else title end,
        version = version + 1,
        updated_at = date_trunc('milliseconds', now())
    where id = p_module;
  exception
    when check_violation or not_null_violation then
      raise exception 'the module is invalid'
        using errcode = 'OGA06';
  end;

  if p_fields ? 'position' then
    perform public.academy_place_module(p_module, public.academy_int_field(p_fields, 'position'));
  end if;

  perform public.academy_audit(
    p_actor, 'academy.module_edited', jsonb_build_object('courseId', v_module.course_id, 'moduleId', p_module, 'fields', p_fields)
  );

  return jsonb_build_object('course', public.academy_admin_course_json(v_module.course_id));
end;
$$;

create function public.academy_admin_delete_module(p_actor uuid, p_module uuid, p_version integer)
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
  v_module := public.academy_lock_module(p_module, true, p_version);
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

-- Lessons.

create function public.academy_admin_create_lesson(p_actor uuid, p_module uuid, p_fields jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_module public.academy_modules;
  v_lesson uuid;
begin
  perform public.access_require_admin(p_actor);
  perform public.academy_check_fields(p_fields, array['title', 'summary', 'supportTextId', 'teacherId']);
  v_module := public.academy_lock_module(p_module, false, null);
  perform public.academy_check_references(
    public.academy_uuid_field(p_fields, 'teacherId'), public.academy_uuid_field(p_fields, 'supportTextId')
  );
  perform public.academy_require_module_room(p_module);

  begin
    insert into public.academy_lessons (module_id, course_id, position, title, summary, support_text_id, teacher_id)
    values (
      p_module,
      v_module.course_id,
      (select coalesce(max(position), 0) + 1 from public.academy_lessons where module_id = p_module),
      public.academy_text_field(p_fields, 'title'),
      coalesce(public.academy_text_field(p_fields, 'summary'), ''),
      public.academy_uuid_field(p_fields, 'supportTextId'),
      public.academy_uuid_field(p_fields, 'teacherId')
    )
    returning id into v_lesson;
  exception
    when check_violation or not_null_violation then
      raise exception 'the lesson is invalid'
        using errcode = 'OGA06';
  end;

  perform public.academy_audit(
    p_actor, 'academy.lesson_created', jsonb_build_object('courseId', v_module.course_id, 'lessonId', v_lesson)
  );

  return jsonb_build_object('course', public.academy_admin_course_json(v_module.course_id));
end;
$$;

-- moduleId moves the lesson to another module of the same course, last
-- there unless position says (OGK03 when that module is full).
create function public.academy_admin_update_lesson(p_actor uuid, p_lesson uuid, p_version integer, p_fields jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_lesson public.academy_lessons;
  v_module uuid;
begin
  perform public.access_require_admin(p_actor);
  perform public.academy_check_fields(p_fields, array['title', 'summary', 'supportTextId', 'teacherId', 'moduleId', 'position']);
  v_lesson := public.academy_lock_lesson(p_lesson, true, p_version);
  perform public.academy_check_references(
    public.academy_uuid_field(p_fields, 'teacherId'), public.academy_uuid_field(p_fields, 'supportTextId')
  );

  v_module := coalesce(public.academy_uuid_field(p_fields, 'moduleId'), v_lesson.module_id);

  if v_module <> v_lesson.module_id then
    if not exists (select 1 from public.academy_modules where id = v_module and course_id = v_lesson.course_id) then
      raise exception 'the module is not in the course'
        using errcode = 'OGA06';
    end if;

    perform public.academy_require_module_room(v_module);
  end if;

  begin
    update public.academy_lessons
    set title = case when p_fields ? 'title' then public.academy_text_field(p_fields, 'title') else title end,
        summary = case when p_fields ? 'summary' then public.academy_text_field(p_fields, 'summary') else summary end,
        support_text_id = case when p_fields ? 'supportTextId' then public.academy_uuid_field(p_fields, 'supportTextId') else support_text_id end,
        teacher_id = case when p_fields ? 'teacherId' then public.academy_uuid_field(p_fields, 'teacherId') else teacher_id end,
        module_id = v_module,
        position = case when v_module <> v_lesson.module_id then (
          select coalesce(max(l.position), 0) + 1 from public.academy_lessons l where l.module_id = v_module
        ) else position end,
        version = version + 1,
        updated_at = date_trunc('milliseconds', now())
    where id = p_lesson;
  exception
    when check_violation or not_null_violation then
      raise exception 'the lesson is invalid'
        using errcode = 'OGA06';
  end;

  if p_fields ? 'position' then
    perform public.academy_place_lesson(p_lesson, public.academy_int_field(p_fields, 'position'));
  end if;

  perform public.academy_audit(
    p_actor, 'academy.lesson_edited', jsonb_build_object('courseId', v_lesson.course_id, 'lessonId', p_lesson, 'fields', p_fields)
  );

  return jsonb_build_object('course', public.academy_admin_course_json(v_lesson.course_id));
end;
$$;

create function public.academy_admin_delete_lesson(p_actor uuid, p_lesson uuid, p_version integer)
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
  v_lesson := public.academy_lock_lesson(p_lesson, true, p_version);
  perform public.academy_require_not_last(v_lesson.course_id, array[p_lesson]);

  delete from public.academy_lessons where id = p_lesson;

  perform public.academy_audit(
    p_actor, 'academy.lesson_deleted', jsonb_build_object('courseId', v_lesson.course_id, 'lessonId', p_lesson, 'title', v_lesson.title)
  );

  return jsonb_build_object('course', public.academy_admin_course_json(v_lesson.course_id));
end;
$$;

-- A ready video taken off its lesson, which members then no longer see.
create function public.academy_admin_delete_video(p_actor uuid, p_video uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos;
begin
  perform public.access_require_admin(p_actor);

  select * into v_video from public.academy_videos where id = p_video;

  if not found then
    raise exception 'no such video'
      using errcode = 'OGA02';
  end if;

  if v_video.lesson_id is not null then
    perform public.academy_lock_lesson(v_video.lesson_id, false, null);
  end if;

  select * into v_video from public.academy_videos where id = p_video for update;

  if v_video.state <> 'ready' then
    raise exception 'the video is not ready'
      using errcode = 'OGK09';
  end if;

  perform public.academy_require_not_last(
    (select course_id from public.academy_lessons where id = v_video.lesson_id), array[v_video.lesson_id]
  );

  update public.academy_videos set state = 'deleted', deleted_at = now() where id = p_video;
  update public.academy_lessons
  set video_id = null, updated_at = date_trunc('milliseconds', now())
  where video_id = p_video;

  perform public.academy_audit(p_actor, 'academy.video_deleted', jsonb_build_object('videoId', p_video, 'lessonId', v_video.lesson_id));

  return jsonb_build_object('videoId', p_video, 'state', 'deleted');
end;
$$;

-- Requests.

-- Approves a pending request: re-checks the module's room and the space,
-- creates the draft lesson last in its module, and gives 7 days to send.
create function public.academy_admin_approve_request(p_actor uuid, p_request uuid, p_ceiling_bytes bigint)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_request public.academy_video_requests;
  v_lesson uuid;
begin
  perform public.access_require_admin(p_actor);
  perform public.academy_lock_course((select course_id from public.academy_video_requests where id = p_request), false, null);

  select * into v_request from public.academy_video_requests where id = p_request for update;

  if not found then
    raise exception 'no such request'
      using errcode = 'OGA02';
  end if;

  if v_request.status <> 'pending' then
    raise exception 'the request is not pending'
      using errcode = 'OGK06';
  end if;

  perform public.academy_require_module_room(v_request.module_id);
  perform public.academy_require_space(p_ceiling_bytes, v_request.size_bytes);

  insert into public.academy_lessons (module_id, course_id, position, title, summary, teacher_id)
  values (
    v_request.module_id,
    v_request.course_id,
    (select coalesce(max(position), 0) + 1 from public.academy_lessons where module_id = v_request.module_id),
    v_request.title,
    v_request.summary,
    v_request.requested_by
  )
  returning id into v_lesson;

  update public.academy_video_requests
  set status = 'approved',
      decided_by = p_actor,
      decided_at = date_trunc('milliseconds', now()),
      expires_at = date_trunc('milliseconds', now()) + interval '7 days',
      lesson_id = v_lesson
  where id = p_request
  returning * into v_request;

  perform public.academy_audit(
    p_actor, 'academy.request_approved', jsonb_build_object('requestId', p_request, 'lessonId', v_lesson)
  );

  return jsonb_build_object('request', public.academy_request_json(v_request));
end;
$$;

create function public.academy_admin_refuse_request(p_actor uuid, p_request uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_request public.academy_video_requests;
  v_reason text := nullif(btrim(p_reason), '');
begin
  perform public.access_require_admin(p_actor);

  if char_length(v_reason) > 240 then
    raise exception 'the reason is too long'
      using errcode = 'OGA06';
  end if;

  select * into v_request from public.academy_video_requests where id = p_request for update;

  if not found then
    raise exception 'no such request'
      using errcode = 'OGA02';
  end if;

  if v_request.status <> 'pending' then
    raise exception 'the request is not pending'
      using errcode = 'OGK06';
  end if;

  update public.academy_video_requests
  set status = 'refused', reason = v_reason, decided_by = p_actor, decided_at = date_trunc('milliseconds', now())
  where id = p_request
  returning * into v_request;

  perform public.academy_audit(p_actor, 'academy.request_refused', jsonb_build_object('requestId', p_request));

  return jsonb_build_object('request', public.academy_request_json(v_request));
end;
$$;

-- PUT /admin/academy/video-limits: the three limits at once, no version.
create function public.academy_admin_set_limits(
  p_actor uuid,
  p_max_duration_seconds integer,
  p_max_size_bytes bigint,
  p_max_videos_per_module integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  begin
    update public.academy_video_limits
    set max_duration_seconds = p_max_duration_seconds,
        max_size_bytes = p_max_size_bytes,
        max_videos_per_module = p_max_videos_per_module,
        version = version + 1,
        updated_by = p_actor,
        updated_at = date_trunc('milliseconds', now());
  exception
    when check_violation or not_null_violation then
      raise exception 'the limits are invalid'
        using errcode = 'OGA06';
  end;

  perform public.academy_audit(
    p_actor,
    'academy.limits_changed',
    jsonb_build_object(
      'maxDurationSeconds', p_max_duration_seconds,
      'maxSizeBytes', p_max_size_bytes,
      'maxVideosPerModule', p_max_videos_per_module
    )
  );

  return jsonb_build_object('limits', public.academy_limits_json());
end;
$$;

-- Cron --------------------------------------------------------------------------

-- The files the hourly job removes (deleted and failed videos) and the
-- uploads it gives up (running for more than 24 hours), oldest first.
create function public.academy_videos_due(p_limit integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'remove', coalesce(
      (select jsonb_agg(jsonb_build_object('id', d.id, 'objectKey', d.object_key) order by d.created_at, d.id)
       from (
         select v.id, v.object_key, v.created_at
         from public.academy_videos v
         where v.state in ('deleted', 'failed') and v.removed_at is null
         order by v.created_at, v.id
         limit greatest(least(p_limit, 1000), 0)
       ) d),
      '[]'::jsonb
    ),
    'stale', coalesce(
      (select jsonb_agg(jsonb_build_object('id', s.id, 'objectKey', s.object_key, 'uploadId', s.r2_upload_id) order by s.created_at, s.id)
       from (
         select v.id, v.object_key, v.r2_upload_id, v.created_at
         from public.academy_videos v
         where v.state in ('uploading', 'checking') and v.created_at < now() - interval '24 hours'
         order by v.created_at, v.id
         limit greatest(least(p_limit, 1000), 0)
       ) s),
      '[]'::jsonb
    )
  );
$$;

-- The approved requests past their expiry with no video reserved become
-- expired, and their empty draft lessons go. Answers how many expired.
create function public.academy_expire_requests()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_lessons uuid[];
begin
  with expired as (
    update public.academy_video_requests r
    set status = 'expired'
    where r.status = 'approved' and r.expires_at <= now()
      and not exists (
        select 1 from public.academy_videos v
        where v.request_id = r.id and v.state in ('uploading', 'checking', 'ready')
      )
    returning r.lesson_id
  )
  select coalesce(array_agg(lesson_id), '{}') into v_lessons from expired;

  delete from public.academy_lessons where id = any (v_lessons) and video_id is null;

  return cardinality(v_lessons);
end;
$$;

-- A stale upload, given up: failed, so its file is removed next.
create function public.academy_expire_upload(p_video uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.academy_videos
  set state = 'failed', failure_reason = 'stale'
  where id = p_video and state in ('uploading', 'checking') and created_at < now() - interval '24 hours';

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Marks the files removed from R2; the rows stay for the metrics.
create function public.academy_video_forget(p_ids uuid[])
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.academy_videos
  set removed_at = now()
  where id = any (p_ids) and state in ('deleted', 'failed') and removed_at is null;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Privileges ---------------------------------------------------------------------

revoke all on function public.academy_allows(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_require_view(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_require_teacher(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_audit(uuid, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_term_version() from public, anon, authenticated, service_role;
revoke all on function public.academy_audience_allows(uuid, public.academy_courses) from public, anon, authenticated, service_role;
revoke all on function public.academy_xp_missing(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_member_lessons(uuid, public.academy_courses) from public, anon, authenticated, service_role;
revoke all on function public.academy_course_visible(uuid, public.academy_courses) from public, anon, authenticated, service_role;
revoke all on function public.academy_find_member_course(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_course_xp_missing(uuid, public.academy_courses) from public, anon, authenticated, service_role;
revoke all on function public.academy_text_json(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_person_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_nickname_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_course_number(uuid, public.academy_courses) from public, anon, authenticated, service_role;
revoke all on function public.academy_cover_url(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_progression_json(text) from public, anon, authenticated, service_role;
revoke all on function public.academy_lesson_row_json(record, integer, boolean) from public, anon, authenticated, service_role;
revoke all on function public.academy_course_card(uuid, public.academy_courses) from public, anon, authenticated, service_role;
revoke all on function public.academy_continue_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_audience_json(public.academy_courses) from public, anon, authenticated, service_role;
revoke all on function public.academy_audience_view_json(public.academy_courses) from public, anon, authenticated, service_role;
revoke all on function public.academy_write_audience(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_check_fields(jsonb, text[]) from public, anon, authenticated, service_role;
revoke all on function public.academy_text_field(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_uuid_field(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_int_field(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_progression_field(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_check_references(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_limits_json() from public, anon, authenticated, service_role;
revoke all on function public.academy_space_used() from public, anon, authenticated, service_role;
revoke all on function public.academy_space_json(bigint, boolean) from public, anon, authenticated, service_role;
revoke all on function public.academy_check_ceiling(bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_ceiling(bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_require_space(bigint, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_require_module_room(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_require_within_limits(integer, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_request_status(public.academy_video_requests) from public, anon, authenticated, service_role;
revoke all on function public.academy_upload_json(public.academy_videos) from public, anon, authenticated, service_role;
revoke all on function public.academy_request_json(public.academy_video_requests) from public, anon, authenticated, service_role;
revoke all on function public.academy_abort_lesson_uploads(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_course_card(public.academy_courses) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_track_json(public.academy_tracks) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_course_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_teachers_json() from public, anon, authenticated, service_role;
revoke all on function public.academy_require_not_last(uuid, uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.academy_lock_track(uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_lock_course(uuid, boolean, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_lock_module(uuid, boolean, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_lock_lesson(uuid, boolean, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_place_track(uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_place_course(uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_place_module(uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_place_lesson(uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_stamp_lessons(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_lessons_forget_video() from public, anon, authenticated, service_role;
revoke all on function public.academy_find_open_lesson(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_record_progress(uuid, uuid, integer, boolean) from public, anon, authenticated, service_role;
revoke all on function public.academy_find_upload(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.academy_check_reservation(bigint, integer, integer, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_insert_video(uuid, uuid, uuid, bigint, integer, integer, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_tracks(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_course(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_lesson(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_video_access(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_save_progress(uuid, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_complete_lesson(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_teaching(uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_request_video(uuid, uuid, uuid, text, text, integer, bigint, boolean, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_cancel_request(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_reserve_upload(uuid, uuid, bigint, integer, integer, integer, integer, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_reserve_upload(uuid, uuid, bigint, integer, integer, integer, integer, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_upload_started(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_upload_part(uuid, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_upload_part_done(uuid, uuid, integer, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_complete_upload(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_video_ready(uuid, uuid, bigint, integer, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_video_fail(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_abort_upload(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_overview(uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_space(uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_create_track(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_update_track(uuid, uuid, integer, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_delete_track(uuid, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_set_track_status(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_create_course(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_course(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_update_course(uuid, uuid, integer, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_delete_course(uuid, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_set_course_status(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_set_course_cover(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_create_module(uuid, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_update_module(uuid, uuid, integer, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_delete_module(uuid, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_create_lesson(uuid, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_update_lesson(uuid, uuid, integer, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_delete_lesson(uuid, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_delete_video(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_approve_request(uuid, uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_refuse_request(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.academy_admin_set_limits(uuid, integer, bigint, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_videos_due(integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_expire_requests() from public, anon, authenticated, service_role;
revoke all on function public.academy_expire_upload(uuid) from public, anon, authenticated, service_role;
revoke all on function public.academy_video_forget(uuid[]) from public, anon, authenticated, service_role;

grant execute on function public.academy_tracks(uuid) to service_role;
grant execute on function public.academy_course(uuid, uuid) to service_role;
grant execute on function public.academy_lesson(uuid, uuid) to service_role;
grant execute on function public.academy_video_access(uuid, uuid, uuid) to service_role;
grant execute on function public.academy_save_progress(uuid, uuid, integer) to service_role;
grant execute on function public.academy_complete_lesson(uuid, uuid) to service_role;
grant execute on function public.academy_teaching(uuid, bigint) to service_role;
grant execute on function public.academy_request_video(uuid, uuid, uuid, text, text, integer, bigint, boolean, bigint) to service_role;
grant execute on function public.academy_cancel_request(uuid, uuid) to service_role;
grant execute on function public.academy_reserve_upload(uuid, uuid, bigint, integer, integer, integer, integer, bigint) to service_role;
grant execute on function public.academy_admin_reserve_upload(uuid, uuid, bigint, integer, integer, integer, integer, bigint) to service_role;
grant execute on function public.academy_upload_started(uuid, uuid, text) to service_role;
grant execute on function public.academy_upload_part(uuid, uuid, integer) to service_role;
grant execute on function public.academy_upload_part_done(uuid, uuid, integer, text) to service_role;
grant execute on function public.academy_complete_upload(uuid, uuid) to service_role;
grant execute on function public.academy_video_ready(uuid, uuid, bigint, integer, integer, integer) to service_role;
grant execute on function public.academy_video_fail(uuid, uuid, text) to service_role;
grant execute on function public.academy_abort_upload(uuid, uuid) to service_role;
grant execute on function public.academy_admin_overview(uuid, bigint) to service_role;
grant execute on function public.academy_admin_space(uuid, bigint) to service_role;
grant execute on function public.academy_admin_create_track(uuid, jsonb) to service_role;
grant execute on function public.academy_admin_update_track(uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.academy_admin_delete_track(uuid, uuid, integer) to service_role;
grant execute on function public.academy_admin_set_track_status(uuid, uuid, text) to service_role;
grant execute on function public.academy_admin_create_course(uuid, jsonb) to service_role;
grant execute on function public.academy_admin_course(uuid, uuid) to service_role;
grant execute on function public.academy_admin_update_course(uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.academy_admin_delete_course(uuid, uuid, integer) to service_role;
grant execute on function public.academy_admin_set_course_status(uuid, uuid, text) to service_role;
grant execute on function public.academy_admin_set_course_cover(uuid, uuid, uuid) to service_role;
grant execute on function public.academy_admin_create_module(uuid, uuid, jsonb) to service_role;
grant execute on function public.academy_admin_update_module(uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.academy_admin_delete_module(uuid, uuid, integer) to service_role;
grant execute on function public.academy_admin_create_lesson(uuid, uuid, jsonb) to service_role;
grant execute on function public.academy_admin_update_lesson(uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.academy_admin_delete_lesson(uuid, uuid, integer) to service_role;
grant execute on function public.academy_admin_delete_video(uuid, uuid) to service_role;
grant execute on function public.academy_admin_approve_request(uuid, uuid, bigint) to service_role;
grant execute on function public.academy_admin_refuse_request(uuid, uuid, text) to service_role;
grant execute on function public.academy_admin_set_limits(uuid, integer, bigint, integer) to service_role;
grant execute on function public.academy_videos_due(integer) to service_role;
grant execute on function public.academy_expire_requests() to service_role;
grant execute on function public.academy_expire_upload(uuid) to service_role;
grant execute on function public.academy_video_forget(uuid[]) to service_role;

notify pgrst, 'reload schema';
