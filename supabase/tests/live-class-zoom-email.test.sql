-- Who holds an e-mail of OG Lab's Zoom account (20261213150400): a paid
-- user passes to another teacher once its former one may no longer schedule
-- and has no class left. Everything rolls back. Runs with
-- `supabase test db`.

begin;

select plan(9);

-- Only this file's accounts and classes.
delete from auth.users;
delete from public.live_classes;

create function pg_temp.admin() returns uuid language sql immutable as $$ select 'd2000000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.former() returns uuid language sql immutable as $$ select 'd2000000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.teacher() returns uuid language sql immutable as $$ select 'd2000000-0000-4000-8000-000000000003'::uuid $$;

insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at) values
  (pg_temp.admin(), 'equipe@example.com', '{"display_name": "Equipe"}', now(), now(), now()),
  (pg_temp.former(), 'saiu@example.com', '{"display_name": "Saiu"}', now(), now(), now()),
  (pg_temp.teacher(), 'ana@example.com', '{"display_name": "Ana Souza"}', now(), now(), now());
insert into public.account_status (user_id, is_active) values
  (pg_temp.admin(), true), (pg_temp.former(), true), (pg_temp.teacher(), true);
insert into public.user_roles (user_id, role_id) values
  (pg_temp.admin(), '00000000-0000-4000-8000-000000000001'),
  (pg_temp.former(), '00000000-0000-4000-8000-000000000301'),
  (pg_temp.teacher(), '00000000-0000-4000-8000-000000000301');
insert into public.live_class_hosts (user_id, zoom_email) values (pg_temp.former(), 'aulas@example.com');
insert into public.live_classes (id, title, starts_at, ends_at, time_zone, meeting_number, host_id) values
  ('pending', 'Pendente', now() + interval '3 days', now() + interval '3 days 1 hour', 'America/Sao_Paulo', '81234567811', pg_temp.former());

-- The admin gives a class to the teacher, in the Zoom user of the former one.
create function pg_temp.give() returns jsonb language sql volatile as $$
  select public.live_schedule_begin_creation(
    pg_temp.admin(), 'Aula', date_trunc('hour', now()) + interval '5 days', 60, pg_temp.teacher(), 'aulas@example.com'
  );
$$;

select throws_ok('select pg_temp.give()', 'OGL04', null, 'an e-mail stays with who may schedule');

delete from public.user_roles where user_id = pg_temp.former();
select is(public.live_schedule_may(pg_temp.former()), false, 'the former teacher may no longer schedule');
select throws_ok('select pg_temp.give()', 'OGL04', null, 'and with who still has a class in that Zoom user');

update public.live_classes set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour' where id = 'pending';

create temporary table given on commit drop as select pg_temp.give() as answer;
select is((select answer ->> 'zoomEmail' from pg_temp.given), 'aulas@example.com', 'it is free once their classes ended');
select is(
  (select user_id from public.live_class_hosts where zoom_email = 'aulas@example.com'), pg_temp.former(),
  'a reservation alone takes it from nobody'
);
select lives_ok(
  $$ select public.live_schedule_finish((select (answer ->> 'reservationId')::uuid from pg_temp.given), '81234567812') $$,
  'the class is scheduled in it'
);
select is(
  (select user_id from public.live_class_hosts where zoom_email = 'aulas@example.com'), pg_temp.teacher(),
  'the e-mail is the new teacher''s'
);
select is(
  (select count(*)::integer from public.live_class_hosts where user_id = pg_temp.former()), 0,
  'and the former one keeps none'
);
select is(public.live_schedule_zoom_email(pg_temp.former()), 'saiu@example.com', 'back to the sign-in one, should they return');

select * from finish();

rollback;
