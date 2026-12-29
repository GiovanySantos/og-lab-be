-- The Biblioteca's marks and search (20261229120000; library v1, readings
-- chosen 14 to 16): who may mark, which passages, the reader's own marks
-- only, what a change to the text does to them, the notebook, the export
-- and the search. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(27);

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
select pg_temp.make_user('cd000000-0000-4000-8000-000000000002', 'paula.mark@example.com', 'paulamark');
select pg_temp.make_user('cd000000-0000-4000-8000-000000000004', 'beto.mark@example.com', 'betomark');
select pg_temp.make_user('cd000000-0000-4000-8000-000000000006', 'ana.mark@example.com', 'anamark');

insert into public.user_roles (user_id, role_id) values
  ('cd000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000307');

insert into public.access_rules (target_id, action, min_level_id, min_plan_id)
values ('biblioteca', 'view', 'novato', 'basic'), ('biblioteca', 'participate', 'novato', 'basic')
on conflict (target_id, action) do update set min_level_id = excluded.min_level_id, min_plan_id = excluded.min_plan_id;

insert into ids
select 'text', (public.library_create_text(
  'cd000000-0000-4000-8000-000000000002', 'Solo vivo', '', '', '', 'verde', 'app', null
) ->> 'id')::uuid;
insert into ids
select 'c1', (public.library_create_chapter('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), 'Raízes') ->> 'id')::uuid;
insert into ids
select 'c2', (public.library_create_chapter('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), 'Fungos') ->> 'id')::uuid;
select public.library_save_chapter('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c1'), 'Raízes', 1,
  jsonb_build_array(pg_temp.block('paragraph', 'As raízes respiram três vezes ao dia.'), pg_temp.block('paragraph', 'O solo guarda a água das chuvas.')));
select public.library_save_chapter('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c2'), 'Fungos', 1,
  jsonb_build_array(pg_temp.block('paragraph', 'Os fungos ligam três raízes diferentes.')));
insert into ids select 'b1', id from public.library_blocks where body like 'As raízes%';
insert into ids select 'b2', id from public.library_blocks where body like 'O solo%';
insert into ids select 'b3', id from public.library_blocks where body like 'Os fungos%';
select public.library_set_chapter_status('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c1'), 'published');
select public.library_set_text_status('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), 'published');

-- Who may mark, and which passages.

select throws_ok(
  $$ select pg_temp.mark('cd000000-0000-4000-8000-000000000004', 'c2', 'b3', 0, 3, 'Os ', null) $$,
  'OGA02', null, 'a reader cannot mark a draft chapter'
);
select throws_ok(
  $$ select pg_temp.mark('cd000000-0000-4000-8000-000000000004', 'c1', 'b1', 0, 5, 'Nada disso', null) $$,
  'OGA06', null, 'a passage the block does not hold is refused'
);
select throws_ok(
  $$ select pg_temp.mark('cd000000-0000-4000-8000-000000000004', 'c1', 'b3', 0, 3, 'Os ', null) $$,
  'OGA06', null, 'a block of another chapter is refused'
);
select throws_ok(
  $$ select public.library_create_mark('cd000000-0000-4000-8000-000000000004', pg_temp.id('text'), pg_temp.id('c1'), pg_temp.id('b1'), 0, 2, 'As', 'roxo', '', null) $$,
  'OGA06', null, 'an unknown colour is refused'
);
select throws_ok(
  $$ select public.library_create_mark('cd000000-0000-4000-8000-000000000004', pg_temp.id('text'), pg_temp.id('c1'), pg_temp.id('b1'), 3, 2, 'As', 'duvida', '', null) $$,
  'OGA06', null, 'an end before the start is refused'
);

insert into ids
select 'm1', (pg_temp.mark('cd000000-0000-4000-8000-000000000004', 'c1', 'b1', 3, 9, 'raízes', 'Raízes respiram') ->> 'id')::uuid;
insert into ids
select 'm2', (pg_temp.mark('cd000000-0000-4000-8000-000000000004', 'c1', 'b2', 2, 6, 'solo', null) ->> 'id')::uuid;

select is(
  (public.library_list_marks('cd000000-0000-4000-8000-000000000004', pg_temp.id('text')) #> '{marks,0}') - 'id' - 'createdAt' - 'updatedAt' - 'textId' - 'chapterId' - 'blockId',
  '{"start":3,"end":9,"quote":"raízes","color":"importante","note":"","topic":"Raízes respiram","hidden":null,"changed":false}'::jsonb,
  'a reader''s mark answers as the contract writes it'
);
select is(
  jsonb_array_length(public.library_list_marks('cd000000-0000-4000-8000-000000000006', pg_temp.id('text')) -> 'marks'),
  0, 'another reader sees none of them'
);
select is(
  jsonb_array_length(public.library_list_marks('cd000000-0000-4000-8000-000000000002', pg_temp.id('text')) -> 'marks'),
  0, 'nor does the text''s author'
);
select throws_ok(
  format($$ select public.library_change_mark('cd000000-0000-4000-8000-000000000006', %L, 'duvida', 'x', null) $$, pg_temp.id('m1')),
  'OGA02', null, 'another reader cannot change a mark'
);
select throws_ok(
  format($$ select public.library_delete_mark('cd000000-0000-4000-8000-000000000002', %L) $$, pg_temp.id('m1')),
  'OGA02', null, 'nor delete it'
);

-- Changing and deleting.

select is(
  public.library_change_mark('cd000000-0000-4000-8000-000000000004', pg_temp.id('m1'), 'duvida', 'Rever com a turma.', null)
    - 'id' - 'createdAt' - 'updatedAt' - 'textId' - 'chapterId' - 'blockId',
  '{"start":3,"end":9,"quote":"raízes","color":"duvida","note":"Rever com a turma.","topic":null,"hidden":null,"changed":false}'::jsonb,
  'the reader changes the colour, the note and the topic'
);
select throws_ok(
  format($$ select public.library_change_mark('cd000000-0000-4000-8000-000000000004', %L, 'duvida', repeat('a', 2001), null) $$, pg_temp.id('m1')),
  'OGA06', null, 'a note past 2,000 characters is refused'
);
select is(public.library_delete_mark('cd000000-0000-4000-8000-000000000004', pg_temp.id('m2')), 1, 'the reader deletes their mark');
select throws_ok(
  format($$ select public.library_delete_mark('cd000000-0000-4000-8000-000000000004', %L) $$, pg_temp.id('m2')),
  'OGA02', null, 'a deleted mark is gone'
);

-- What a change to the text does.

select public.library_save_chapter('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c1'), 'Raízes', 2,
  jsonb_build_array(jsonb_build_object('id', pg_temp.id('b1'), 'type', 'paragraph', 'level', null, 'ordered', null,
    'text', 'Elas respiram três vezes ao dia.', 'imageId', null, 'emphasis', '[]'::jsonb)));
select is(
  public.library_list_marks('cd000000-0000-4000-8000-000000000004', pg_temp.id('text')) #>> '{marks,0,changed}',
  'true', 'a mark whose words left its block is changed'
);
select public.library_save_chapter('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c1'), 'Raízes', 3,
  jsonb_build_array(pg_temp.block('paragraph', 'Um texto novo.')));
select is(
  array[(public.library_list_marks('cd000000-0000-4000-8000-000000000004', pg_temp.id('text')) #>> '{marks,0,blockId}') is null,
        (public.library_list_marks('cd000000-0000-4000-8000-000000000004', pg_temp.id('text')) #>> '{marks,0,changed}') = 'true'],
  array[true, true], 'a mark whose block is gone keeps no block and is changed'
);

-- The notebook and the export.

select is(
  public.library_notebook('cd000000-0000-4000-8000-000000000004') #>> '{marks,0,textTitle}',
  'Solo vivo', 'the notebook carries the text''s title'
);
select is(
  public.library_notebook('cd000000-0000-4000-8000-000000000004') #>> '{marks,0,chapterTitle}',
  'Raízes', 'and the chapter''s'
);
select is(
  public.account_export('cd000000-0000-4000-8000-000000000004') #>> '{libraryMarks,0,quote}',
  'raízes', 'the account export carries the marks'
);
select public.library_set_chapter_status('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c1'), 'draft');
select is(
  jsonb_array_length(public.library_notebook('cd000000-0000-4000-8000-000000000004') -> 'marks'),
  0, 'the notebook leaves out a chapter the reader can no longer open'
);
select public.library_set_chapter_status('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c1'), 'published');
select public.library_delete_chapter('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c1'));
select is((select count(*)::integer from public.library_marks where user_id = 'cd000000-0000-4000-8000-000000000004'), 0, 'deleting a chapter deletes its marks');

-- Search.

select public.library_set_chapter_status('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c2'), 'published');
select is(
  public.library_search('cd000000-0000-4000-8000-000000000004', pg_temp.id('text'), 'fungo') #>> '{results,0,blockId}',
  pg_temp.id('b3')::text, 'search finds the Portuguese stem'
);
select is(
  public.library_search('cd000000-0000-4000-8000-000000000004', pg_temp.id('text'), 'fungo') #>> '{results,0,excerpt}',
  'Os fungos ligam três raízes diferentes.', 'with the block''s words as its excerpt'
);
select is(
  public.library_search('cd000000-0000-4000-8000-000000000004', pg_temp.id('text'), 'de o') -> 'results',
  '[]'::jsonb, 'a query of stop words finds nothing'
);
select throws_ok(
  $$ select public.library_search('cd000000-0000-4000-8000-000000000004', pg_temp.id('text'), 'a') $$,
  'OGA06', null, 'a query of one letter is refused'
);
insert into ids
select 'c3', (public.library_create_chapter('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), 'Rascunho') ->> 'id')::uuid;
select public.library_save_chapter('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), pg_temp.id('c3'), 'Rascunho', 1,
  jsonb_build_array(pg_temp.block('paragraph', 'Outros fungos.')));
select is(
  jsonb_array_length(public.library_search('cd000000-0000-4000-8000-000000000004', pg_temp.id('text'), 'fungo') -> 'results'),
  1, 'a reader''s search leaves out draft chapters'
);
select is(
  jsonb_array_length(public.library_search('cd000000-0000-4000-8000-000000000002', pg_temp.id('text'), 'fungo') -> 'results'),
  2, 'the author''s does not'
);

select * from finish();
rollback;
