-- The Academia's XP awards (20261231120000): the amount of each source, one
-- award per account, source and reference, promotion never down and never
-- while frozen, the refused inputs, the ledger's new column and the
-- function's privileges. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(20);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) values (p_id, p_nickname);
$$;

-- Lia: a new member with no access row. Caio: at 95 XP, one lesson from Aluno.
-- Rui: Grower by an admin, with little XP. Bia: progression frozen.
select pg_temp.make_user('ac000000-0000-4000-8000-000000000001', 'lia.xp@example.com', 'liaxp');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000002', 'caio.xp@example.com', 'caioxp');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000003', 'rui.xp@example.com', 'ruixp');
select pg_temp.make_user('ac000000-0000-4000-8000-000000000004', 'bia.xp@example.com', 'biaxp');

insert into public.account_access (user_id, xp) values ('ac000000-0000-4000-8000-000000000002', 95);
insert into public.account_access (user_id, level_id, level_source, xp)
values ('ac000000-0000-4000-8000-000000000003', 'grower', 'admin', 10);
insert into public.account_access (user_id, xp, progression_frozen)
values ('ac000000-0000-4000-8000-000000000004', 98, true);

select is(
  public.academy_award_xp('ac000000-0000-4000-8000-000000000001', 'academy_lesson', 'lesson-1'),
  2,
  'a lesson gives 2 XP, creating the access row'
);

select is(
  (select level_id from public.account_access where user_id = 'ac000000-0000-4000-8000-000000000001'),
  'novato',
  'the new row starts at Novato'
);

select is(
  public.academy_award_xp('ac000000-0000-4000-8000-000000000001', 'academy_course', 'course-1'),
  17,
  'a course gives 15 XP'
);

select is(
  public.academy_award_xp('ac000000-0000-4000-8000-000000000001', 'academy_live_presence', 'class-1'),
  22,
  'a live class presence gives 5 XP'
);

select is(
  public.academy_award_xp('ac000000-0000-4000-8000-000000000001', 'academy_lesson', 'lesson-1'),
  22,
  'the same lesson again changes nothing'
);

select is(
  (select count(*)::integer from public.xp_events where user_id = 'ac000000-0000-4000-8000-000000000001'),
  3,
  'one event per award'
);

select is(
  (
    select array_agg(format('%s %s %s', source, delta, ref) order by id)
    from public.xp_events
    where user_id = 'ac000000-0000-4000-8000-000000000001'
  ),
  array['academy_lesson 2 lesson-1', 'academy_course 15 course-1', 'academy_live_presence 5 class-1'],
  'each event keeps its source, delta and reference, with no actor'
);

select is(
  public.academy_award_xp('ac000000-0000-4000-8000-000000000001', 'academy_live_presence', 'lesson-1'),
  27,
  'the same reference under another source is another award'
);

select is(
  public.academy_award_xp('ac000000-0000-4000-8000-000000000002', 'academy_lesson', 'lesson-1'),
  97,
  'the same reference for another account is another award'
);

select is(
  (select level_id from public.account_access where user_id = 'ac000000-0000-4000-8000-000000000002'),
  'novato',
  'below 100 XP the account stays Novato'
);

select is(
  public.academy_award_xp('ac000000-0000-4000-8000-000000000002', 'academy_live_presence', 'class-1'),
  102,
  'the presence takes the account past 100 XP'
);

select is(
  (select level_id from public.account_access where user_id = 'ac000000-0000-4000-8000-000000000002'),
  'aluno',
  'at 100 XP the account is promoted to Aluno'
);

select public.academy_award_xp('ac000000-0000-4000-8000-000000000003', 'academy_lesson', 'lesson-1');

select is(
  (select level_id from public.account_access where user_id = 'ac000000-0000-4000-8000-000000000003'),
  'grower',
  'an award never moves a level down'
);

select public.academy_award_xp('ac000000-0000-4000-8000-000000000004', 'academy_lesson', 'lesson-1');

select is(
  (select format('%s %s', level_id, xp) from public.account_access where user_id = 'ac000000-0000-4000-8000-000000000004'),
  'novato 100',
  'a frozen progression keeps the level while the XP grows'
);

select throws_ok(
  $$ select public.academy_award_xp('ac000000-0000-4000-8000-000000000001', 'admin_adjustment', 'lesson-9') $$,
  'OGA06',
  'the source is invalid',
  'an unknown source is refused'
);

select throws_ok(
  $$ select public.academy_award_xp('ac000000-0000-4000-8000-000000000001', 'academy_lesson', 'no spaces') $$,
  'OGA06',
  'the reference is invalid',
  'a malformed reference is refused'
);

select throws_ok(
  $$ select public.academy_award_xp('ac000000-0000-4000-8000-000000000099', 'academy_lesson', 'lesson-1') $$,
  'OGA02',
  'no such account',
  'an unknown account is refused'
);

select throws_ok(
  $$
    insert into public.xp_events (user_id, source, delta)
    values ('ac000000-0000-4000-8000-000000000001', 'academy_lesson', 2)
  $$,
  '23514',
  null,
  'an Academia event needs a reference'
);

select throws_ok(
  $$
    insert into public.xp_events (user_id, source, delta, actor_id, reason, ref)
    values ('ac000000-0000-4000-8000-000000000001', 'admin_adjustment', 5,
            'ac000000-0000-4000-8000-000000000002', 'Ajuste', 'lesson-1')
  $$,
  '23514',
  null,
  'an admin adjustment takes no reference'
);

select ok(
  has_function_privilege('service_role', 'public.academy_award_xp(uuid,text,text)', 'execute')
  and not has_function_privilege('anon', 'public.academy_award_xp(uuid,text,text)', 'execute')
  and not has_function_privilege('authenticated', 'public.academy_award_xp(uuid,text,text)', 'execute'),
  'only the backend may award XP'
);

select * from finish();

rollback;
