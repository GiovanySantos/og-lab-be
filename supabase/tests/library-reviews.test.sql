-- The Biblioteca's review (20261229150000; library v1, readings 17 and
-- 18): hiding a word, the schedule each answer sets, the day's count, the
-- goal, what the reviews answer and the export. Everything rolls back. Runs
-- with `supabase test db`.

begin;

select plan(24);

create temporary table ids (name text primary key, id uuid) on commit drop;

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) values (p_id, p_nickname);
$$;

create function pg_temp.block(p_type text, p_text text)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'id', null, 'type', p_type, 'level', null, 'ordered', null,
    'text', p_text, 'imageId', null, 'emphasis', '[]'::jsonb
  );
$$;

create function pg_temp.id(p_name text)
returns uuid
language sql
as $$
  select id from ids where name = p_name;
$$;

create function pg_temp.mark(p_user uuid, p_chapter text, p_block text, p_start integer, p_end integer, p_quote text, p_topic text)
returns jsonb
language sql
as $$
  select public.library_create_mark(
    p_user, pg_temp.id('text'), pg_temp.id(p_chapter), pg_temp.id(p_block), p_start, p_end, p_quote, 'importante', '', p_topic
  );
$$;

-- Paula: Professor, the author. Beto and Ana: members on basic. Davi: no plan to mark.
select pg_temp.make_user('ce100000-0000-4000-8000-000000000002', 'paula.rev@example.com', 'paularev');
select pg_temp.make_user('ce100000-0000-4000-8000-000000000004', 'beto.rev@example.com', 'betorev');
select pg_temp.make_user('ce100000-0000-4000-8000-000000000006', 'ana.rev@example.com', 'anarev');

insert into public.user_roles (user_id, role_id) values
  ('ce100000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000307');

insert into public.access_rules (target_id, action, min_level_id, min_plan_id)
values ('biblioteca', 'view', 'novato', 'basic'), ('biblioteca', 'participate', 'novato', 'basic')
on conflict (target_id, action) do update set min_level_id = excluded.min_level_id, min_plan_id = excluded.min_plan_id;

insert into ids
select 'text', (public.library_create_text(
  'ce100000-0000-4000-8000-000000000002', 'Solo vivo', '', '', '', 'verde', 'app', null
) ->> 'id')::uuid;
insert into ids
select 'c1', (public.library_create_chapter('ce100000-0000-4000-8000-000000000002', pg_temp.id('text'), 'Raízes') ->> 'id')::uuid;
insert into ids
select 'c2', (public.library_create_chapter('ce100000-0000-4000-8000-000000000002', pg_temp.id('text'), 'Fungos') ->> 'id')::uuid;
select public.library_save_chapter('ce100000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c1'), 'Raízes', 1,
  jsonb_build_array(pg_temp.block('paragraph', 'As raízes respiram três vezes ao dia.'), pg_temp.block('paragraph', 'O solo guarda a água das chuvas.')));
select public.library_save_chapter('ce100000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c2'), 'Fungos', 1,
  jsonb_build_array(pg_temp.block('paragraph', 'Os fungos ligam três raízes diferentes.')));
insert into ids select 'b1', id from public.library_blocks where body like 'As raízes%';
insert into ids select 'b2', id from public.library_blocks where body like 'O solo%';
insert into ids select 'b3', id from public.library_blocks where body like 'Os fungos%';
select public.library_set_chapter_status('ce100000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c1'), 'published');
select public.library_set_text_status('ce100000-0000-4000-8000-000000000002', pg_temp.id('text'), 'published');


create function pg_temp.hide(p_user uuid, p_block text, p_quote text, p_hidden text)
returns jsonb
language sql
as $$
  select public.library_create_mark(
    p_user, pg_temp.id('text'), pg_temp.id('c1'), pg_temp.id(p_block), 0, 3, p_quote, 'revisar', '', null, p_hidden
  );
$$;

create function pg_temp.due(p_user uuid)
returns text[]
language sql
as $$
  select coalesce(array_agg(c #>> '{mark,hidden}' order by ordinality), array[]::text[])
  from jsonb_array_elements(public.library_reviews(p_user) -> 'due') with ordinality as e(c, ordinality);
$$;

-- Hiding a word.

select throws_ok(
  $$ select pg_temp.hide('ce100000-0000-4000-8000-000000000004', 'b1', 'As raízes respiram', 'fungos') $$,
  'OGA06', null, 'a hidden word the passage does not hold is refused'
);
select throws_ok(
  $$ select pg_temp.hide('ce100000-0000-4000-8000-000000000004', 'b1', 'As raízes respiram', 'raízes respiram') $$,
  'OGA06', null, 'a hidden word with white space is refused'
);
insert into ids select 'm1', (pg_temp.hide('ce100000-0000-4000-8000-000000000004', 'b1', 'As raízes respiram', 'raízes') ->> 'id')::uuid;
insert into ids select 'm2', (pg_temp.hide('ce100000-0000-4000-8000-000000000004', 'b2', 'O solo guarda', null) ->> 'id')::uuid;

select is(
  (select array[hidden, interval_days::text, (due_on - public.library_today())::text] from public.library_marks where id = pg_temp.id('m1')),
  array['raízes', '1', '1'], 'a hidden word makes the mark due tomorrow at step 1'
);
select is(
  (select array[hidden, interval_days::text, due_on::text] from public.library_marks where id = pg_temp.id('m2')),
  array[null, null, null]::text[], 'a mark with no hidden word is not in review'
);
select is(
  public.library_list_marks('ce100000-0000-4000-8000-000000000004', pg_temp.id('text')) #>> '{marks,0,hidden}',
  'raízes', 'the mark answers its hidden word'
);
select is(pg_temp.due('ce100000-0000-4000-8000-000000000004'), array[]::text[], 'nothing is due today');
select is(
  public.library_reviews('ce100000-0000-4000-8000-000000000004') -> 'upcoming',
  jsonb_build_array(jsonb_build_object('date', public.library_today() + 1, 'cards', 1)), 'tomorrow has the card'
);
select throws_ok(
  format($$ select public.library_answer_review('ce100000-0000-4000-8000-000000000004', %L, 'easy') $$, pg_temp.id('m1')),
  'OGA05', null, 'a card not due yet cannot be answered'
);

-- Changing the hidden word.

select public.library_change_mark('ce100000-0000-4000-8000-000000000004', pg_temp.id('m2'), 'revisar', '', null, 'solo');
update public.library_marks set due_on = public.library_today() - 2, interval_days = 7 where id = pg_temp.id('m1');
select public.library_change_mark('ce100000-0000-4000-8000-000000000004', pg_temp.id('m1'), 'duvida', 'Nota', null, 'respiram');
select is(
  (select array[hidden, interval_days::text, (public.library_today() - due_on)::text, color] from public.library_marks where id = pg_temp.id('m1')),
  array['respiram', '7', '2', 'duvida'], 'another hidden word keeps the schedule'
);
select is(
  (select array[interval_days::text, (due_on - public.library_today())::text] from public.library_marks where id = pg_temp.id('m2')),
  array['1', '1'], 'a first hidden word starts the review tomorrow'
);
select throws_ok(
  format($$ select public.library_change_mark('ce100000-0000-4000-8000-000000000006', %L, 'duvida', '', null, 'solo') $$, pg_temp.id('m2')),
  'OGA02', null, 'another reader cannot change it'
);
select throws_ok(
  format($$ select public.library_change_mark('ce100000-0000-4000-8000-000000000004', %L, 'duvida', '', null, 'fungos') $$, pg_temp.id('m2')),
  'OGA06', null, 'nor hide a word the passage does not hold'
);

-- Answering.

select is(pg_temp.due('ce100000-0000-4000-8000-000000000004'), array['respiram'], 'a card due earlier is due today');
select is(
  public.library_reviews('ce100000-0000-4000-8000-000000000004') #> '{due,0,next}',
  '{"forgot":1,"hard":7,"easy":14}'::jsonb, 'the card says what each answer sets'
);
select is(pg_temp.due('ce100000-0000-4000-8000-000000000006'), array[]::text[], 'another reader sees none of it');
select throws_ok(
  format($$ select public.library_answer_review('ce100000-0000-4000-8000-000000000006', %L, 'easy') $$, pg_temp.id('m1')),
  'OGA02', null, 'nor answers it'
);
select throws_ok(
  format($$ select public.library_answer_review('ce100000-0000-4000-8000-000000000004', %L, 'later') $$, pg_temp.id('m1')),
  'OGA06', null, 'an unknown answer is refused'
);
select is(
  public.library_answer_review('ce100000-0000-4000-8000-000000000004', pg_temp.id('m1'), 'easy'),
  jsonb_build_object('markId', pg_temp.id('m1'), 'intervalDays', 14, 'dueOn', public.library_today() + 14),
  'easy moves the card to the step after hard''s'
);
select is(
  (select jsonb_path_query_first(public.library_reviews('ce100000-0000-4000-8000-000000000004') -> 'week', '$[*] ? (@.cards > 0)')),
  jsonb_build_object('date', public.library_today(), 'cards', 1), 'the answer counts for today'
);
select is(
  (select array[public.library_review_step_after(1), public.library_review_step_after(3), public.library_review_step_after(14), public.library_review_step_after(30)]),
  array[3, 7, 30, 30], 'the steps are 1, 3, 7, 14 and 30'
);

-- The goal and the export.

select is((public.library_reviews('ce100000-0000-4000-8000-000000000004') ->> 'goal')::integer, 10, 'the goal is 10 until set');
select is(public.library_set_review_goal('ce100000-0000-4000-8000-000000000004', 20), 1, 'the reader sets the goal');
select throws_ok(
  $$ select public.library_set_review_goal('ce100000-0000-4000-8000-000000000004', 101) $$,
  'OGA06', null, 'a goal past 100 is refused'
);
select is(
  public.account_export('ce100000-0000-4000-8000-000000000004') -> 'libraryReviews',
  jsonb_build_object('goal', 20, 'days', jsonb_build_array(jsonb_build_object('date', public.library_today(), 'cards', 1))),
  'the export carries the goal and the days'
);

select * from finish();
rollback;
