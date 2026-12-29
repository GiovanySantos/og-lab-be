-- The Biblioteca's texts, chapters, blocks, audiences and reading places
-- (20261228150000, og-lab-fe contracts/library/v1): who creates and edits,
-- who reads what (readings chosen 3), publishing a text and its chapters
-- apart (5), saving a chapter whole against its version (6), an image
-- block that names no image (7; the images: library-images.test.sql),
-- deleting (8),
-- the reader's place (9) and the text's limits. Everything rolls back. Runs
-- with `supabase test db`.

begin;

select plan(68);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

create function pg_temp.shelf(p_reader uuid)
returns text[]
language sql
as $$
  select coalesce(array_agg(t ->> 'title' order by n), array[]::text[])
  from jsonb_array_elements(public.library_list_texts(p_reader) -> 'texts') with ordinality as x(t, n);
$$;

create function pg_temp.block(p_id uuid, p_type text, p_text text)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'id', p_id,
    'type', p_type,
    'level', case when p_type = 'heading' then 2 end,
    'ordered', case when p_type = 'list' then false end,
    'text', p_text,
    'imageId', null,
    'emphasis', '[]'::jsonb
  );
$$;

-- Ana: admin. Paula: Professor. Rui: Professor without a nickname. Beto: a
-- Novato member on basic. Caio: Moderador. Dani: Mestre, Aluno on
-- intermediate.
select pg_temp.make_user('ce000000-0000-4000-8000-000000000001', 'ana.lib@example.com', 'analib');
select pg_temp.make_user('ce000000-0000-4000-8000-000000000002', 'paula.lib@example.com', 'paulalib');
select pg_temp.make_user('ce000000-0000-4000-8000-000000000003', 'rui.lib@example.com', null);
select pg_temp.make_user('ce000000-0000-4000-8000-000000000004', 'beto.lib@example.com', 'betolib');
select pg_temp.make_user('ce000000-0000-4000-8000-000000000005', 'caio.lib@example.com', 'caiolib');
select pg_temp.make_user('ce000000-0000-4000-8000-000000000006', 'dani.lib@example.com', 'danilib');

insert into public.user_roles (user_id, role_id) values
  ('ce000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('ce000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000307'),
  ('ce000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000307'),
  ('ce000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000302'),
  ('ce000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000301');

insert into public.account_access (user_id, level_id, plan_id) values
  ('ce000000-0000-4000-8000-000000000006', 'aluno', 'intermediate');

-- The screens' rule: view for Novato on basic.
insert into public.access_rules (target_id, action, min_level_id, min_plan_id)
values ('biblioteca', 'view', 'novato', 'basic')
on conflict (target_id, action) do update set min_level_id = excluded.min_level_id, min_plan_id = excluded.min_plan_id;

create temporary table ids (name text primary key, id uuid) on commit drop;

-- Creating (readings chosen 1 and 2).

select throws_ok(
  $$ select public.library_list_mine('ce000000-0000-4000-8000-000000000004') $$,
  'OGA01', null, 'a member without create-content has no texts of their own to list'
);
select throws_ok(
  $$ select public.library_create_text('ce000000-0000-4000-8000-000000000004', 'Um texto', '', '', '', 'verde', 'app', null) $$,
  'OGA01', null, 'a member without create-content cannot create a text'
);
select throws_ok(
  $$ select public.library_create_text('ce000000-0000-4000-8000-000000000003', 'Um texto', '', '', '', 'verde', 'app', null) $$,
  'OGD01', null, 'a Professor without a nickname cannot create a text'
);
select throws_ok(
  $$ select public.library_create_text('ce000000-0000-4000-8000-000000000002', 'Um texto', '', '', '', 'rosa', 'app', null) $$,
  'OGA06', null, 'a cover outside the six colours is refused'
);
select throws_ok(
  $$ select public.library_create_text('ce000000-0000-4000-8000-000000000002', 'Um texto', '', '', '', 'verde', 'app',
       '{"levelAndPlan":null,"roleIds":["00000000-0000-4000-8000-000000000001"]}') $$,
  'OGA06', null, 'an audience naming the admin role is refused'
);
select throws_ok(
  $$ select public.library_create_text('ce000000-0000-4000-8000-000000000002', 'Um texto', '', '', '', 'verde', 'app',
       '{"levelAndPlan":{"minLevelId":"mestre-jedi","minPlanId":"basic"},"roleIds":[]}') $$,
  'OGA06', null, 'an audience naming no level is refused'
);
select throws_ok(
  $$ select public.library_create_text('ce000000-0000-4000-8000-000000000002', 'Um texto', '', '', '', 'verde', 'app',
       '{"levelAndPlan":null,"roleIds":[]}') $$,
  'OGA06', null, 'an audience that allows nobody is refused'
);
select throws_ok(
  $$ select public.library_create_text('ce000000-0000-4000-8000-000000000002', 'Um texto', '', '', '', 'verde', 'app',
       '{"roleIds":[]}') $$,
  'OGA06', null, 'an audience without levelAndPlan is refused'
);

insert into ids
select 'text', (public.library_create_text(
  'ce000000-0000-4000-8000-000000000002', 'Solo vivo na prática', 'Mariana Duarte', 'Cultivo',
  'Como montar um substrato com vida.', 'verde', 'pdf', null
) ->> 'id')::uuid;

select is(
  public.library_get_text('ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'))
    - 'id' - 'updatedAt',
  '{"title":"Solo vivo na prática","author":"Mariana Duarte","topic":"Cultivo","description":"Como montar um substrato com vida.","cover":{"color":"verde"},"source":"pdf","createdBy":{"nickname":"paulalib"},"chapterCount":0,"readingMinutes":0,"publishedAt":null,"progress":null,"status":"draft","audience":null,"canEdit":true,"canArchive":true,"chapters":[]}'::jsonb,
  'a new text is a draft with no chapter, open to every reader'
);

select is(
  jsonb_array_length(public.library_list_mine('ce000000-0000-4000-8000-000000000002') -> 'texts'),
  1, 'the Professor lists their draft'
);

-- What an audience may name (readings chosen 13).

select throws_ok(
  $$ select public.library_audiences('ce000000-0000-4000-8000-000000000004') $$,
  'OGA01', null, 'a member without create-content cannot list the audience choices'
);
select is(
  (select array_agg(value ->> 'id' order by ordinality)
   from jsonb_array_elements(public.library_audiences('ce000000-0000-4000-8000-000000000002') -> 'levels') with ordinality),
  (select array_agg(id order by rank) from public.access_levels),
  'the Professor gets the levels in rank order'
);
select is(
  (select array_agg(value ->> 'id' order by ordinality)
   from jsonb_array_elements(public.library_audiences('ce000000-0000-4000-8000-000000000002') -> 'roles') with ordinality),
  (select array_agg(id::text order by name collate "C", id) from public.roles where not is_system),
  'the Professor gets every role but the system ones, by name'
);
select is(
  (select array_agg(distinct key order by key)
   from jsonb_array_elements(public.library_audiences('ce000000-0000-4000-8000-000000000002') -> 'roles') as r(value),
        jsonb_object_keys(r.value) as key),
  array['id', 'name'],
  'a role shows its id and name, never who holds it'
);

-- A draft is read only by its author, the moderators and the admins
-- (readings chosen 3).

select throws_ok(
  format($$ select public.library_get_text('ce000000-0000-4000-8000-000000000004', %L) $$, (select id from ids where name = 'text')),
  'OGA02', null, 'a member cannot tell a draft from a text that does not exist'
);
select ok(
  public.library_get_text('ce000000-0000-4000-8000-000000000005', (select id from ids where name = 'text')) ->> 'id' is not null,
  'a moderator reads a draft'
);
select ok(
  public.library_get_text('ce000000-0000-4000-8000-000000000001', (select id from ids where name = 'text')) ->> 'canEdit' = 'true',
  'an admin reads and edits any text'
);

-- Chapters and saving (readings chosen 5 and 6).

insert into ids
select 'c1', (public.library_create_chapter('ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), 'Por que solo vivo') ->> 'id')::uuid;
insert into ids
select 'c2', (public.library_create_chapter('ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), 'Montando o substrato') ->> 'id')::uuid;

select is(
  public.library_get_chapter('ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), (select id from ids where name = 'c2'))
    - 'id' - 'textId' - 'updatedAt',
  jsonb_build_object('title', 'Montando o substrato', 'status', 'draft', 'version', 1, 'blocks', '[]'::jsonb,
    'previousId', (select id from ids where name = 'c1'), 'nextId', null),
  'a new chapter is a draft with no block, last'
);

select is(
  public.library_save_chapter(
    'ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), (select id from ids where name = 'c1'),
    'Por que solo vivo', 1,
    jsonb_build_array(
      pg_temp.block(null, 'heading', 'Começo'),
      pg_temp.block(null, 'paragraph', 'O solo é um organismo que precisa comer.'),
      pg_temp.block(null, 'list', E'Turfa\nHúmus\nPerlita')
    )
  ) -> 'version',
  '2'::jsonb,
  'a save with the current version replaces the blocks and moves the version on'
);

insert into ids
select 'b' || n, (b ->> 'id')::uuid
from jsonb_array_elements(
  public.library_get_chapter('ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), (select id from ids where name = 'c1')) -> 'blocks'
) with ordinality as x(b, n);

select is(
  (select array[char_count, word_count] from public.library_chapters where id = (select id from ids where name = 'c1')),
  array[65, 12],
  'a save counts the chapter''s characters and words'
);

select throws_ok(
  format($$ select public.library_save_chapter('ce000000-0000-4000-8000-000000000002', %L, %L, 'Outro', 1, '[]') $$,
    (select id from ids where name = 'text'), (select id from ids where name = 'c1')),
  'OGA05', null, 'a save with an old version is refused'
);
select throws_ok(
  format($$ select public.library_save_chapter('ce000000-0000-4000-8000-000000000002', %L, %L, 'Outro', 2, %L) $$,
    (select id from ids where name = 'text'), (select id from ids where name = 'c1'),
    jsonb_build_array(pg_temp.block(null, 'image', ''))),
  'OGA06', null, 'an image block without its image is refused (20261229090000)'
);
select throws_ok(
  format($$ select public.library_save_chapter('ce000000-0000-4000-8000-000000000002', %L, %L, 'Outro', 1, %L) $$,
    (select id from ids where name = 'text'), (select id from ids where name = 'c2'),
    jsonb_build_array(pg_temp.block((select id from ids where name = 'b1'), 'heading', 'Roubado'))),
  'OGA06', null, 'a block of another chapter cannot be kept'
);
select throws_ok(
  format($$ select public.library_save_chapter('ce000000-0000-4000-8000-000000000002', %L, %L, 'Outro', 2, %L) $$,
    (select id from ids where name = 'text'), (select id from ids where name = 'c1'),
    jsonb_build_array(pg_temp.block((select id from ids where name = 'b1'), 'heading', 'Um'), pg_temp.block((select id from ids where name = 'b1'), 'heading', 'Dois'))),
  'OGA06', null, 'a block cannot be kept twice'
);
select throws_ok(
  format($$ select public.library_save_chapter('ce000000-0000-4000-8000-000000000002', %L, %L, 'Outro', 2, %L) $$,
    (select id from ids where name = 'text'), (select id from ids where name = 'c1'),
    jsonb_build_array(pg_temp.block(null, 'poem', 'Verso'))),
  'OGA06', null, 'an unknown block type is refused'
);
select throws_ok(
  format($$ select public.library_save_chapter('ce000000-0000-4000-8000-000000000002', %L, %L, 'Outro', 2, %L) $$,
    (select id from ids where name = 'text'), (select id from ids where name = 'c1'),
    jsonb_build_array(pg_temp.block(null, 'paragraph', 'Sem id') - 'id')),
  'OGA06', null, 'a block without its id key is refused'
);

select is(
  (select array_agg(b ->> 'id' order by n)
   from jsonb_array_elements(
     public.library_save_chapter(
       'ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), (select id from ids where name = 'c1'),
       'Por que solo vivo', 2,
       jsonb_build_array(
         pg_temp.block((select id from ids where name = 'b2'), 'paragraph', 'O solo é um organismo vivo.'),
         pg_temp.block(null, 'quote', 'Nova citação.'),
         pg_temp.block((select id from ids where name = 'b1'), 'heading', 'Começo')
       )
     ) -> 'blocks'
   ) with ordinality as x(b, n)
   where n <> 2),
  array[(select id from ids where name = 'b2')::text, (select id from ids where name = 'b1')::text],
  'a save keeps the blocks sent with their ids, in the order sent'
);
select is(
  (select count(*)::integer from public.library_blocks where id = (select id from ids where name = 'b3')),
  0, 'a save deletes the blocks not sent'
);

-- Publishing (readings chosen 3, 4 and 5).

select is(pg_temp.shelf('ce000000-0000-4000-8000-000000000004'), array[]::text[], 'a draft is on no shelf');

select is(
  public.library_set_text_status('ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), 'published') ->> 'status',
  'published', 'the author publishes the text'
);
select is(pg_temp.shelf('ce000000-0000-4000-8000-000000000004'), array[]::text[], 'a published text with no published chapter is on no shelf');

select is(
  public.library_set_chapter_status('ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), (select id from ids where name = 'c1'), 'published') ->> 'status',
  'published', 'the author publishes a chapter'
);
select is(pg_temp.shelf('ce000000-0000-4000-8000-000000000004'), array['Solo vivo na prática'], 'a published text with a published chapter is on the shelf');

select is(
  (select array[(t ->> 'chapterCount')::integer, jsonb_array_length(t -> 'chapters')]
   from (select public.library_get_text('ce000000-0000-4000-8000-000000000004', (select id from ids where name = 'text')) as t) x),
  array[1, 1], 'a member counts and sees the published chapters alone'
);
select is(
  (select array[(t ->> 'chapterCount')::integer, jsonb_array_length(t -> 'chapters')]
   from (select public.library_get_text('ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text')) as t) x),
  array[2, 2], 'the author counts and sees every chapter'
);
select throws_ok(
  format($$ select public.library_get_chapter('ce000000-0000-4000-8000-000000000004', %L, %L) $$,
    (select id from ids where name = 'text'), (select id from ids where name = 'c2')),
  'OGA02', null, 'a member cannot open a draft chapter'
);
select is(
  public.library_get_chapter('ce000000-0000-4000-8000-000000000004', (select id from ids where name = 'text'), (select id from ids where name = 'c1')) ->> 'nextId',
  null, 'a member''s next chapter skips the drafts'
);

-- The reader's place (readings chosen 9).

select is(
  public.library_save_progress('ce000000-0000-4000-8000-000000000004', (select id from ids where name = 'text'), (select id from ids where name = 'c1'), (select id from ids where name = 'b2'), 42),
  1, 'a reader saves their place'
);
select is(
  public.library_list_texts('ce000000-0000-4000-8000-000000000004') #> '{texts,0,progress}',
  jsonb_build_object('chapterId', (select id from ids where name = 'c1'), 'blockId', (select id from ids where name = 'b2'), 'percent', 42),
  'the shelf shows the reader''s place'
);
select throws_ok(
  format($$ select public.library_save_progress('ce000000-0000-4000-8000-000000000004', %L, %L, %L, 10) $$,
    (select id from ids where name = 'text'), (select id from ids where name = 'c1'), (select id from ids where name = 'b3')),
  'OGA02', null, 'a place on a block the chapter does not have is refused'
);
select throws_ok(
  format($$ select public.library_save_progress('ce000000-0000-4000-8000-000000000004', %L, %L, %L, 101) $$,
    (select id from ids where name = 'text'), (select id from ids where name = 'c1'), (select id from ids where name = 'b2')),
  'OGA06', null, 'a percent over 100 is refused'
);

-- Only the author edits (readings chosen 5).

select throws_ok(
  format($$ select public.library_update_text('ce000000-0000-4000-8000-000000000004', %L, 'Meu', '', '', '', 'verde', null) $$, (select id from ids where name = 'text')),
  'OGA01', null, 'a reader cannot edit the text'
);
select throws_ok(
  format($$ select public.library_set_text_status('ce000000-0000-4000-8000-000000000004', %L, 'archived') $$, (select id from ids where name = 'text')),
  'OGA01', null, 'a reader cannot archive the text'
);
select throws_ok(
  format($$ select public.library_set_text_status('ce000000-0000-4000-8000-000000000003', %L, 'archived') $$, (select id from ids where name = 'text')),
  'OGA01', null, 'another Professor cannot archive a text they did not create'
);

-- The audience (readings chosen 3).

select is(
  public.library_update_text(
    'ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'),
    'Solo vivo na prática', 'Mariana Duarte', 'Cultivo', 'Como montar um substrato com vida.', 'verde',
    '{"levelAndPlan":{"minLevelId":"grower","minPlanId":"advanced"},"roleIds":["00000000-0000-4000-8000-000000000301"]}'
  ) -> 'audience',
  '{"levelAndPlan":{"minLevelId":"grower","minPlanId":"advanced"},"roleIds":["00000000-0000-4000-8000-000000000301"]}'::jsonb,
  'the author limits the audience and reads it back'
);
select is(pg_temp.shelf('ce000000-0000-4000-8000-000000000004'), array[]::text[], 'a member outside the audience loses the text');
select throws_ok(
  format($$ select public.library_get_text('ce000000-0000-4000-8000-000000000004', %L) $$, (select id from ids where name = 'text')),
  'OGA02', null, 'a member outside the audience cannot tell the text exists'
);
select is(pg_temp.shelf('ce000000-0000-4000-8000-000000000006'), array['Solo vivo na prática'], 'a member holding a function of the audience reads it');
select is(
  public.library_get_text('ce000000-0000-4000-8000-000000000006', (select id from ids where name = 'text')) -> 'audience',
  'null'::jsonb, 'a reader who does not edit the text never sees its audience'
);

select lives_ok(
  format($$ select public.library_update_text('ce000000-0000-4000-8000-000000000002', %L, 'Solo vivo na prática', '', '', '', 'verde',
    '{"levelAndPlan":{"minLevelId":"aluno","minPlanId":"intermediate"},"roleIds":[]}') $$, (select id from ids where name = 'text')),
  'the author limits the audience to a level and a plan'
);
select is(
  array[cardinality(pg_temp.shelf('ce000000-0000-4000-8000-000000000006')), cardinality(pg_temp.shelf('ce000000-0000-4000-8000-000000000004'))],
  array[1, 0], 'a member whose level and plan reach the minimums reads it, one below does not'
);

select lives_ok(
  format($$ select public.library_update_text('ce000000-0000-4000-8000-000000000002', %L, 'Solo vivo na prática', '', '', '', 'verde', null) $$, (select id from ids where name = 'text')),
  'the author opens the audience again'
);
select is(
  public.library_list_texts('ce000000-0000-4000-8000-000000000004') #>> '{texts,0,progress,percent}',
  '42', 'a member who reads the text again finds their place kept'
);

-- Archiving (readings chosen 5).

select is(
  public.library_set_text_status('ce000000-0000-4000-8000-000000000005', (select id from ids where name = 'text'), 'archived') ->> 'status',
  'archived', 'a moderator archives a text'
);
select throws_ok(
  format($$ select public.library_set_text_status('ce000000-0000-4000-8000-000000000005', %L, 'published') $$, (select id from ids where name = 'text')),
  'OGA01', null, 'a moderator who does not edit the text cannot publish it'
);
select is(
  array[cardinality(pg_temp.shelf('ce000000-0000-4000-8000-000000000004')), cardinality(pg_temp.shelf('ce000000-0000-4000-8000-000000000002'))],
  array[0, 0], 'an archived text is on no shelf, not even its author''s'
);

update public.library_texts set published_at = '2026-12-20T14:00:00Z' where id = (select id from ids where name = 'text');
select is(
  public.library_set_text_status('ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), 'published') ->> 'publishedAt',
  '2026-12-20T14:00:00.000Z', 'publishing again keeps the first publishedAt'
);

-- Order and deletes (readings chosen 8).

select is(
  (select array_agg(c ->> 'title' order by n)
   from jsonb_array_elements(
     public.library_order_chapters('ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'),
       array[(select id from ids where name = 'c2'), (select id from ids where name = 'c1')]) -> 'chapters'
   ) with ordinality as x(c, n)),
  array['Montando o substrato', 'Por que solo vivo'], 'the author orders the chapters'
);
select throws_ok(
  format($$ select public.library_order_chapters('ce000000-0000-4000-8000-000000000002', %L, %L::uuid[]) $$,
    (select id from ids where name = 'text'), array[(select id from ids where name = 'c2')]),
  'OGA06', null, 'an order that leaves a chapter out is refused'
);

select is(
  public.library_delete_chapter('ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text'), (select id from ids where name = 'c2')),
  1, 'the author deletes a chapter'
);
select is(
  (select position from public.library_chapters where id = (select id from ids where name = 'c1')),
  1, 'the order closes the gap'
);

-- The text's limits (readings chosen 6).

insert into public.library_chapters (text_id, position, title, char_count)
select (select id from ids where name = 'text'), 1 + n, 'Capítulo ' || n, 200000
from generate_series(1, 10) as n;

select throws_ok(
  format($$ select public.library_save_chapter('ce000000-0000-4000-8000-000000000002', %L, %L, 'Por que solo vivo', 3, %L) $$,
    (select id from ids where name = 'text'), (select id from ids where name = 'c1'),
    jsonb_build_array(pg_temp.block(null, 'paragraph', repeat('a', 200000)))),
  'OGL01', null, 'a save over 2,000,000 characters in the text is refused'
);

insert into public.library_chapters (text_id, position, title)
select (select id from ids where name = 'text'), 11 + n, 'Capítulo ' || (10 + n)
from generate_series(1, 289) as n;

select throws_ok(
  format($$ select public.library_create_chapter('ce000000-0000-4000-8000-000000000002', %L, 'Mais um') $$, (select id from ids where name = 'text')),
  'OGL01', null, 'a 301st chapter is refused'
);

-- The export (20261228160000): the author's texts with their chapters and
-- blocks, and each reader's place.

select is(
  (select array[
     jsonb_array_length(x -> 'libraryTexts'),
     jsonb_array_length(x #> '{libraryTexts,0,chapters}'),
     jsonb_array_length(x -> 'libraryProgress')
   ] from (select public.account_export('ce000000-0000-4000-8000-000000000002') as x) e),
  array[1, 300, 0], 'the author''s export carries the text with every chapter'
);
select is(
  public.account_export('ce000000-0000-4000-8000-000000000002') #> '{libraryTexts,0,chapters,0,blocks,0}',
  '{"type":"paragraph","text":"O solo é um organismo vivo."}'::jsonb,
  'the export carries each block''s type and text'
);
select is(
  (select array[jsonb_array_length(x -> 'libraryTexts'), jsonb_array_length(x -> 'libraryProgress'), (x #>> '{libraryProgress,0,percent}')::integer]
   from (select public.account_export('ce000000-0000-4000-8000-000000000004') as x) e),
  array[0, 1, 42], 'a reader''s export carries their place, and no text of theirs'
);

select is(
  public.library_delete_text('ce000000-0000-4000-8000-000000000002', (select id from ids where name = 'text')),
  1, 'the author deletes the text'
);
select is(
  (select count(*)::integer from public.library_progress where text_id = (select id from ids where name = 'text')),
  0, 'deleting a text deletes every reader''s place'
);

select * from finish();

rollback;
