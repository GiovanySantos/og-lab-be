-- The cleaning plan of the lesson videos (20270101165000;
-- docs/decisions/2027-01-01-academy-video-metadata.md): the first part is
-- recorded with its plan, a later part needs it, the plan answers with each
-- later part, a first part sent again with another plan forgets the later
-- parts, and no upload completes without a plan. Everything rolls back.
-- Runs with `supabase test db`.

begin;

select plan(20);

insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at) values
  ('ac100000-0000-4000-8000-000000000001', 'clean-ana@example.com', '{"provider":"email"}'::jsonb, now(), now(), now()),
  ('ac100000-0000-4000-8000-000000000002', 'clean-leo@example.com', '{"provider":"email"}'::jsonb, now(), now(), now());
insert into public.account_status (user_id, is_active) values
  ('ac100000-0000-4000-8000-000000000001', true),
  ('ac100000-0000-4000-8000-000000000002', true);
insert into public.profiles (user_id, nickname) values
  ('ac100000-0000-4000-8000-000000000001', 'clean_ana'),
  ('ac100000-0000-4000-8000-000000000002', 'clean_leo');
insert into public.user_roles (user_id, role_id) values
  ('ac100000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('ac100000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000301');

create function pg_temp.ana() returns uuid language sql immutable as $$ select 'ac100000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.leo() returns uuid language sql immutable as $$ select 'ac100000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.plan_a() returns jsonb language sql immutable as $$ select '{"mediaAt": 3000, "zero": [[3008, 4000]]}'::jsonb $$;
create function pg_temp.plan_b() returns jsonb language sql immutable as $$ select '{"mediaAt": 3000, "zero": [[3008, 5000]]}'::jsonb $$;

create temporary table made (name text primary key, id uuid not null) on commit drop;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from pg_temp.made where name = p_name $$;
create function pg_temp.keep(p_name text, p_id uuid) returns void language sql as $$ insert into pg_temp.made values (p_name, p_id) $$;

select pg_temp.keep('C', (public.academy_admin_create_course(pg_temp.ana(), '{"title": "Limpeza"}') -> 'course' ->> 'id')::uuid);
select pg_temp.keep('M', (public.academy_admin_create_module(pg_temp.ana(), pg_temp.id('C'), '{"title": "Base"}') -> 'course' -> 'modules' -> 0 ->> 'id')::uuid);
select pg_temp.keep('L', (
  public.academy_admin_create_lesson(pg_temp.ana(), pg_temp.id('M'), '{"title": "Aula"}') -> 'course' -> 'modules' -> 0 -> 'lessons' -> 0 ->> 'id'
)::uuid);
-- Three parts of 5 MiB, the last one 1,000 bytes.
select pg_temp.keep('V', (
  public.academy_admin_reserve_upload(pg_temp.ana(), pg_temp.id('L'), 10486760, 300, 1280, 720, 5242880, 6000000000) ->> 'videoId'
)::uuid);
select public.academy_upload_started(pg_temp.ana(), pg_temp.id('V'), 'up-clean');

select is(
  public.academy_upload_part_target(pg_temp.ana(), pg_temp.id('V'), 1) - 'objectKey',
  '{"uploadId": "up-clean", "partNumber": 1, "sizeBytes": 5242880, "offsetBytes": 0, "fileBytes": 10486760, "plan": null}'::jsonb,
  'the first part is where the file starts, with no plan yet'
);
select throws_ok(
  format($$ select public.academy_upload_part_target(pg_temp.ana(), %L, 2) $$, pg_temp.id('V')),
  'OGK10', null, 'a later part waits for the first'
);
select throws_ok(
  format($$ select public.academy_upload_part_done(pg_temp.ana(), %L, 2, 'e2') $$, pg_temp.id('V')),
  'OGK10', null, 'a later part is not recorded before the first'
);
select throws_ok(
  format($$ select public.academy_upload_part_done(pg_temp.ana(), %L, 1, 'e1') $$, pg_temp.id('V')),
  'OGA06', null, 'the first part is recorded only with its plan'
);
select throws_ok(
  format($$ select public.academy_upload_first_part_done(pg_temp.ana(), %L, 'e1', '[]'::jsonb) $$, pg_temp.id('V')),
  'OGA06', null, 'a plan is an object'
);
select throws_ok(
  format($$ select public.academy_upload_first_part_done(pg_temp.ana(), %L, 'e1', '{"mediaAt": "x", "zero": []}'::jsonb) $$, pg_temp.id('V')),
  'OGA06', null, 'a plan says where the media data starts'
);
select throws_ok(
  format($$ select public.academy_upload_first_part_done(pg_temp.ana(), %L, 'e1', '{"mediaAt": 1}'::jsonb) $$, pg_temp.id('V')),
  'OGA06', null, 'a plan lists its ranges'
);
select throws_ok(
  format(
    $$ select public.academy_upload_first_part_done(pg_temp.ana(), %L, 'e1', jsonb_build_object('mediaAt', 1, 'zero', (select jsonb_agg(jsonb_build_array(n * 2, n * 2 + 1)) from generate_series(1, 4097) n))) $$,
    pg_temp.id('V')
  ),
  'OGA06', null, 'a plan holds at most 4096 ranges'
);
select throws_ok(
  format($$ select public.academy_upload_first_part_done(pg_temp.ana(), %L, '', pg_temp.plan_a()) $$, pg_temp.id('V')),
  'OGA06', null, 'the first part has its ETag'
);
select throws_ok(
  format($$ select public.academy_upload_first_part_done(pg_temp.leo(), %L, 'e1', pg_temp.plan_a()) $$, pg_temp.id('V')),
  'OGA01', null, 'only the uploader or an admin records a part'
);
select throws_ok(
  format($$ select public.academy_complete_upload(pg_temp.ana(), %L) $$, pg_temp.id('V')),
  'OGK10', null, 'no upload completes before its first part'
);

select is(
  public.academy_upload_first_part_done(pg_temp.ana(), pg_temp.id('V'), 'e1', pg_temp.plan_a()) -> 'uploadedParts',
  '[1]'::jsonb,
  'the first part is recorded with its plan'
);
select is(
  public.academy_upload_part_target(pg_temp.ana(), pg_temp.id('V'), 3) - 'objectKey',
  jsonb_build_object('uploadId', 'up-clean', 'partNumber', 3, 'sizeBytes', 1000, 'offsetBytes', 10485760, 'fileBytes', 10486760, 'plan', pg_temp.plan_a()),
  'a later part carries where it lies and the plan'
);
select public.academy_upload_part_done(pg_temp.ana(), pg_temp.id('V'), 2, 'e2');
select is(
  public.academy_upload_first_part_done(pg_temp.ana(), pg_temp.id('V'), 'e1-again', pg_temp.plan_a()) -> 'uploadedParts',
  '[1, 2]'::jsonb,
  'the first part sent again with the same plan keeps the later parts'
);
select is(
  public.academy_upload_first_part_done(pg_temp.ana(), pg_temp.id('V'), 'e1-other', pg_temp.plan_b()) -> 'uploadedParts',
  '[1]'::jsonb,
  'a first part with another plan forgets the parts cleaned by the old one'
);
select is(
  (select clean_plan from public.academy_videos where id = pg_temp.id('V')),
  pg_temp.plan_b(),
  'the plan in force is the last first part''s'
);
select public.academy_upload_part_done(pg_temp.ana(), pg_temp.id('V'), 2, 'e2');
select public.academy_upload_part_done(pg_temp.ana(), pg_temp.id('V'), 3, 'e3');
select is(
  public.academy_complete_upload(pg_temp.ana(), pg_temp.id('V')) -> 'parts',
  '[{"partNumber": 1, "etag": "e1-other"}, {"partNumber": 2, "etag": "e2"}, {"partNumber": 3, "etag": "e3"}]'::jsonb,
  'an upload with its plan and every part completes'
);
select throws_ok(
  format($$ select public.academy_upload_first_part_done(pg_temp.ana(), %L, 'e1', pg_temp.plan_a()) $$, pg_temp.id('V')),
  'OGK09', null, 'no part is recorded once the upload is being checked'
);
select throws_ok(
  $$ update public.academy_videos set clean_plan = '"x"'::jsonb $$,
  '23514', null, 'the column holds only a plan''s form'
);
select is(
  (select count(*)::integer from information_schema.column_privileges where table_schema = 'public' and table_name = 'academy_videos' and column_name = 'clean_plan' and privilege_type <> 'SELECT' and grantee in ('anon', 'authenticated', 'service_role')),
  0,
  'nobody but the functions writes the plan'
);

select * from finish();
rollback;
