-- Discussões (20261214120000 and 20261214120100): the access by forum page,
-- the hidden forum, creating with topics, the nickname guard, lists and
-- search, the reader's flags, hasNew, the stale edit, resolving, the author's
-- delete, the lock, pins up to ten, the feed changes, reports, and the
-- moderation's removals with their audit rows. Everything rolls back. Runs
-- with `supabase test db`.

begin;

select plan(71);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

-- Alice: admin. Nina and Otto: Novato members. Pia: no nickname yet. Mara:
-- Moderador. Caio: a Crosser.
select pg_temp.make_user('d2000000-0000-4000-8000-000000000001', 'alice.discussions@example.com', 'alice');
select pg_temp.make_user('d2000000-0000-4000-8000-000000000002', 'nina.discussions@example.com', 'nina');
select pg_temp.make_user('d2000000-0000-4000-8000-000000000003', 'otto.discussions@example.com', 'otto');
select pg_temp.make_user('d2000000-0000-4000-8000-000000000004', 'pia.discussions@example.com', null);
select pg_temp.make_user('d2000000-0000-4000-8000-000000000005', 'mara.discussions@example.com', 'mara');
select pg_temp.make_user('d2000000-0000-4000-8000-000000000006', 'caio.discussions@example.com', 'caio');

insert into public.user_roles (user_id, role_id) values
  ('d2000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('d2000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000302');

insert into public.account_access (user_id, level_id) values ('d2000000-0000-4000-8000-000000000006', 'crosser')
on conflict (user_id) do update set level_id = excluded.level_id;

-- The access catalogue and the forums.

select is(
  (select actions from public.access_areas where id = 'discussoes'),
  array['view', 'participate', 'create-space', 'moderate'],
  'the area discussoes has create-space'
);
select is(
  (select array_agg(id order by position) from public.access_pages where area_id = 'discussoes'),
  array['discussoes', 'discussoes.duvidas', 'discussoes.breeders'],
  'each forum has a page of its own'
);
select is(
  (select array_agg(f ->> 'id') from jsonb_array_elements(public.discussion_list_forums('d2000000-0000-4000-8000-000000000002') -> 'forums') f),
  array['duvidas'],
  'a Novato sees «Dúvidas» alone'
);
select is(
  (select array_agg(f ->> 'id') from jsonb_array_elements(public.discussion_list_forums('d2000000-0000-4000-8000-000000000006') -> 'forums') f),
  array['duvidas', 'breeders'],
  'a Crosser sees the breeders'' forum too'
);
select is(
  (select array_agg(t ->> 'name') from jsonb_array_elements(public.discussion_list_forums('d2000000-0000-4000-8000-000000000002') #> '{forums,0,topics}') t),
  array['Orgânico', 'Genética', 'Mineral', 'Espaço de cultivo', 'Iluminação', 'Deficiências', 'Pragas', 'Dúvidas jurídicas', 'DIY ideias e projetos', 'Extração', 'Secagem e cura', 'Vaporizadores'],
  'the twelve topics, in order'
);
select is(
  (public.discussion_list_forums('d2000000-0000-4000-8000-000000000002') #> '{forums,0}') - 'topics',
  '{"id":"duvidas","name":"Dúvidas","description":"Perguntas sobre cultivo, de orgânico a vaporizadores. Procure antes: alguém pode já ter perguntado.","discussionCount":0,"lastActivityAt":null,"hasNew":false,"canCreate":true}'::jsonb,
  'an empty forum, with the contract''s shape'
);
select ok(
  (public.access_decide('d2000000-0000-4000-8000-000000000005', 'discussoes.duvidas', 'moderate') ->> 'allowed')::boolean
    and not (public.access_decide('d2000000-0000-4000-8000-000000000002', 'discussoes.duvidas', 'moderate') ->> 'allowed')::boolean,
  'Moderador moderates, a Novato does not'
);

-- Creating.

select throws_ok(
  $$ select public.discussion_create('d2000000-0000-4000-8000-000000000004', 'duvidas', array['pragas'], 'Sem apelido', 'sem apelido', 'Oi', null) $$,
  'OGD01',
  null,
  'an account with no nickname cannot create a discussion'
);
select throws_ok(
  $$ select public.discussion_create('d2000000-0000-4000-8000-000000000002', 'breeders', array[]::text[], 'Pólen', 'polen', 'Oi', 'oi') $$,
  'OGA02',
  null,
  'a hidden forum is not found'
);
select throws_ok(
  $$ select public.discussion_create('d2000000-0000-4000-8000-000000000002', 'duvidas', array[]::text[], 'Sem tema', 'sem tema', 'Oi', 'oi') $$,
  'OGA06',
  null,
  '«Dúvidas» needs a topic'
);
select throws_ok(
  $$ select public.discussion_create('d2000000-0000-4000-8000-000000000002', 'duvidas', array['pragas', 'mineral', 'genetica', 'organico'], 'Quatro', 'quatro', 'Oi', 'oi') $$,
  'OGA06',
  null,
  'and at most three'
);
select throws_ok(
  $$ select public.discussion_create('d2000000-0000-4000-8000-000000000002', 'duvidas', array['pragas', 'pragas'], 'Repetido', 'repetido', 'Oi', 'oi') $$,
  'OGA06',
  null,
  'distinct'
);
select throws_ok(
  $$ select public.discussion_create('d2000000-0000-4000-8000-000000000002', 'duvidas', array['outro'], 'Outro', 'outro', 'Oi', 'oi') $$,
  'OGA06',
  null,
  'of the forum'
);
select throws_ok(
  $$ select public.discussion_create('d2000000-0000-4000-8000-000000000006', 'breeders', array['pragas'], 'Com tema', 'com tema', 'Oi', 'oi') $$,
  'OGA06',
  null,
  'a forum without topics takes none'
);
select throws_ok(
  $$ select public.discussion_create('d2000000-0000-4000-8000-000000000002', 'duvidas', array['pragas'], 'ab', 'ab', 'Oi', 'oi') $$,
  '23514',
  null,
  'the table refuses a title under 3 characters'
);

create temporary table created (id uuid, body jsonb) on commit drop;
insert into created
select (d ->> 'id')::uuid, d
from (
  select public.discussion_create(
    'd2000000-0000-4000-8000-000000000002',
    'duvidas',
    array['organico', 'deficiencias'],
    'Folhas amarelando na flora',
    'folhas amarelando na flora',
    'As de baixo começaram a amarelar. Solo com húmus.',
    'as de baixo comecaram a amarelar. solo com humus.'
  ) as d
) x;

select is(
  (select body - 'id' - 'createdAt' - 'lastActivityAt' - 'updatedAt' from created),
  '{"forum":{"id":"duvidas","name":"Dúvidas"},"topics":[{"id":"organico","name":"Orgânico"},{"id":"deficiencias","name":"Deficiências"}],"title":"Folhas amarelando na flora","author":{"nickname":"nina"},"status":"open","locked":false,"featured":false,"answerMessageId":null,"replyCount":0,"pinned":false,"hasNew":false,"can":{"edit":true,"delete":true,"resolve":true,"reply":true,"moderate":false}}'::jsonb,
  'the author reads the new discussion with the contract''s shape'
);
select ok(
  (select body ->> 'createdAt' = body ->> 'lastActivityAt' and body ->> 'createdAt' = body ->> 'updatedAt'
     and body ->> 'createdAt' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$' from created),
  'its instants are equal and written as toISOString writes them'
);
select is(
  (select m - 'id' - 'createdAt' from jsonb_array_elements(public.discussion_list_messages('d2000000-0000-4000-8000-000000000002', (select id from created), null, null, 51) -> 'messages') m),
  '{"author":{"nickname":"nina"},"text":"As de baixo começaram a amarelar. Solo com húmus.","image":null,"editedAt":null,"isOpening":true,"removed":false,"canEdit":true,"canDelete":false,"canReport":false,"canRemove":false}'::jsonb,
  'the opening message is the feed''s first, and its author cannot delete it alone'
);

-- Reading, lists and search.

select is(
  (public.discussion_get('d2000000-0000-4000-8000-000000000003', (select id from created)) -> 'can'),
  '{"edit":false,"delete":false,"resolve":false,"reply":true,"moderate":false}'::jsonb,
  'another member may only reply'
);
select is(
  (public.discussion_get('d2000000-0000-4000-8000-000000000005', (select id from created)) -> 'can'),
  '{"edit":true,"delete":false,"resolve":true,"reply":true,"moderate":true}'::jsonb,
  'a moderator may edit, resolve and moderate'
);
select throws_ok(
  $$ select public.discussion_get('d2000000-0000-4000-8000-000000000003', 'e2000000-0000-4000-8000-000000000999') $$,
  'OGA02',
  null,
  'an unknown discussion is not found'
);
select is(
  jsonb_array_length(public.discussion_list('d2000000-0000-4000-8000-000000000003', 'duvidas', null, 'all', 'amarelando', null, null, null, 21) -> 'discussions'),
  1,
  'the search matches the folded title'
);
select is(
  jsonb_array_length(public.discussion_list('d2000000-0000-4000-8000-000000000003', null, null, 'all', 'humus', null, null, null, 21) -> 'discussions'),
  1,
  'and the opening message, in every forum'
);
select is(
  jsonb_array_length(public.discussion_list('d2000000-0000-4000-8000-000000000003', 'duvidas', null, 'all', 'nin', null, null, null, 21) -> 'discussions'),
  1,
  'and the author''s nickname'
);
select is(
  jsonb_array_length(public.discussion_list('d2000000-0000-4000-8000-000000000003', 'duvidas', 'pragas', 'all', '', null, null, null, 21) -> 'discussions'),
  0,
  'a topic keeps its own'
);
select is(
  jsonb_array_length(public.discussion_list('d2000000-0000-4000-8000-000000000003', 'duvidas', 'deficiencias', 'unanswered', '', null, null, null, 21) -> 'discussions'),
  1,
  'with no reply, it is unanswered'
);
select is(
  jsonb_array_length(public.discussion_list('d2000000-0000-4000-8000-000000000003', 'duvidas', null, 'mine', '', null, null, null, 21) -> 'discussions'),
  0,
  '«Minhas» lists only the reader''s own'
);
select throws_ok(
  $$ select public.discussion_list('d2000000-0000-4000-8000-000000000003', 'breeders', null, 'all', '', null, null, null, 21) $$,
  'OGA02',
  null,
  'a hidden forum''s list is not found'
);
select throws_ok(
  $$ select public.discussion_list('d2000000-0000-4000-8000-000000000003', null, 'pragas', 'all', '', null, null, null, 21) $$,
  'OGA06',
  null,
  'a topic needs its forum'
);
select is(
  (public.discussion_list_forums('d2000000-0000-4000-8000-000000000003') #> '{forums,0,topics,5}'),
  '{"id":"deficiencias","name":"Deficiências","discussionCount":1,"hasNew":true}'::jsonb,
  'a topic counts its discussions and has news for another member'
);

-- Replies, hasNew and the feed changes.

select is(
  (public.discussion_feed_changes('d2000000-0000-4000-8000-000000000003', (select id from created), null, 100) ->> 'feedVersion'),
  '1',
  'the opening message made version 1'
);

-- One transaction shares one now(): move the author's read back so the reply is newer.
update public.discussion_reads set read_at = now() - interval '1 minute'
where discussion_id = (select id from created);

create temporary table sent (id uuid, body jsonb) on commit drop;
insert into sent
select (m ->> 'id')::uuid, m
from (select public.discussion_post_message('d2000000-0000-4000-8000-000000000003', (select id from created), 'Normal no começo da flora.') as m) x;

select is(
  (select body - 'id' - 'createdAt' from sent),
  '{"author":{"nickname":"otto"},"text":"Normal no começo da flora.","image":null,"editedAt":null,"isOpening":false,"removed":false,"canEdit":true,"canDelete":true,"canReport":false,"canRemove":false}'::jsonb,
  'the replier reads the new message with the contract''s shape'
);
select is(
  (public.discussion_get('d2000000-0000-4000-8000-000000000002', (select id from created)) ->> 'replyCount'),
  '1',
  'the reply counts'
);
select is(
  (public.discussion_get('d2000000-0000-4000-8000-000000000002', (select id from created)) -> 'hasNew')::boolean,
  true,
  'the author has news from someone else'
);
select is(public.discussion_mark_read('d2000000-0000-4000-8000-000000000002', (select id from created)), 1, 'the author reads it');
select is(
  (public.discussion_get('d2000000-0000-4000-8000-000000000002', (select id from created)) -> 'hasNew')::boolean,
  false,
  'and has no news'
);
select is(
  (public.discussion_get('d2000000-0000-4000-8000-000000000002', (select id from created)) -> 'can' -> 'delete')::boolean,
  false,
  'nor may delete it now that someone else replied'
);
select throws_ok(
  $$ select public.discussion_delete('d2000000-0000-4000-8000-000000000002', (select id from created)) $$,
  'OGQ02',
  null,
  'deleting it is refused'
);
select is(
  (select jsonb_array_length(c -> 'messages') || ' ' || (c ->> 'feedVersion')
   from (select public.discussion_feed_changes('d2000000-0000-4000-8000-000000000002', (select id from created), 1, 100) as c) x),
  '1 2',
  'the changes since version 1 hold the reply'
);

-- Editing and resolving.

select throws_ok(
  $$ select public.discussion_update('d2000000-0000-4000-8000-000000000002', (select id from created), 'Folhas amarelas', 'folhas amarelas', array['deficiencias'], '2000-01-01T00:00:00Z') $$,
  'OGA05',
  null,
  'a stale edit is refused'
);
select is(
  (public.discussion_update(
    'd2000000-0000-4000-8000-000000000002',
    (select id from created),
    'Folhas amarelas',
    'folhas amarelas',
    array['deficiencias'],
    (select (body ->> 'updatedAt')::timestamptz from created)
  ) -> 'topics'),
  '[{"id":"deficiencias","name":"Deficiências"}]'::jsonb,
  'the author edits the title and topics'
);
select throws_ok(
  $$ select public.discussion_update('d2000000-0000-4000-8000-000000000003', (select id from created), 'Meu título', 'meu titulo', array['deficiencias'], now()) $$,
  'OGA01',
  null,
  'another member may not'
);
select throws_ok(
  $$ select public.discussion_set_status('d2000000-0000-4000-8000-000000000002', (select id from created), 'open', (select id from sent)) $$,
  'OGA06',
  null,
  'an open discussion has no answer'
);
select throws_ok(
  $$ select public.discussion_set_status('d2000000-0000-4000-8000-000000000002', (select id from created), 'resolved', (select (m ->> 'id')::uuid from jsonb_array_elements(public.discussion_list_messages('d2000000-0000-4000-8000-000000000002', (select id from created), null, null, 51) -> 'messages') m where (m -> 'isOpening')::boolean)) $$,
  'OGA06',
  null,
  'the opening message is not an answer'
);
select is(
  (select r ->> 'status' || ' ' || (r ->> 'answerMessageId')
   from (select public.discussion_set_status('d2000000-0000-4000-8000-000000000002', (select id from created), 'resolved', (select id from sent)) as r) x),
  'resolved ' || (select id from sent)::text,
  'the author marks it resolved, with the answer'
);
select throws_ok(
  $$ select public.discussion_set_status('d2000000-0000-4000-8000-000000000003', (select id from created), 'open', null) $$,
  'OGA01',
  null,
  'another member may not reopen it'
);

-- Reports.

select is(public.discussion_report_message('d2000000-0000-4000-8000-000000000002', (select id from created), (select id from sent)), 1, 'a reply is reported');
select is(public.discussion_report_message('d2000000-0000-4000-8000-000000000002', (select id from created), (select id from sent)), 1, 'twice');
select is((select count(*)::integer from public.discussion_reports where message_id = (select id from sent)), 1, 'and counts once');
select throws_ok(
  $$ select public.discussion_report_message('d2000000-0000-4000-8000-000000000003', (select id from created), (select id from sent)) $$,
  'OGA01',
  null,
  'an author cannot report their own message'
);

-- Moderation.

select throws_ok(
  $$ select public.discussion_remove_message('d2000000-0000-4000-8000-000000000003', (select id from created), (select id from sent), 'Spam.') $$,
  'OGA01',
  null,
  'a member cannot remove a message'
);
select throws_ok(
  $$ select public.discussion_remove_message('d2000000-0000-4000-8000-000000000005', (select id from created), (select id from sent), '') $$,
  'OGA06',
  null,
  'a removal needs a reason'
);
select is(public.discussion_remove_message('d2000000-0000-4000-8000-000000000005', (select id from created), (select id from sent), 'Ofensa.'), 1, 'a moderator removes the reply');
select is(
  (select m - 'id' - 'createdAt' from jsonb_array_elements(public.discussion_list_messages('d2000000-0000-4000-8000-000000000002', (select id from created), null, null, 51) -> 'messages') m where not (m -> 'isOpening')::boolean),
  '{"author":{"nickname":"otto"},"text":null,"image":null,"editedAt":null,"isOpening":false,"removed":true,"canEdit":false,"canDelete":false,"canReport":false,"canRemove":false}'::jsonb,
  'it stays in the feed, removed, with no text'
);
select ok(
  (select d.answer_message_id is null and d.status = 'resolved' from public.discussions d where d.id = (select id from created)),
  'the answer is cleared and the status stays'
);
select ok(
  (select resolution_id is not null from public.discussion_reports where message_id = (select id from sent)),
  'its open report closes'
);
select is(
  (select details ->> 'reason' from public.access_audit_log where action = 'discussion_message_removed' and actor_id = 'd2000000-0000-4000-8000-000000000005'),
  'Ofensa.',
  'with an audit row that keeps the reason'
);

select is(
  (public.discussion_moderate(
    'd2000000-0000-4000-8000-000000000005',
    (select id from created),
    true,
    true,
    'duvidas',
    (select d.updated_at from public.discussions d where d.id = (select id from created))
  ) - 'id' - 'createdAt' - 'lastActivityAt' - 'updatedAt' - 'topics' - 'forum' - 'title' - 'author' - 'answerMessageId' - 'status' - 'replyCount' - 'pinned' - 'hasNew'),
  '{"locked":true,"featured":true,"can":{"edit":true,"delete":false,"resolve":true,"reply":true,"moderate":true}}'::jsonb,
  'a moderator locks and features it, and may still reply'
);
select throws_ok(
  $$ select public.discussion_post_message('d2000000-0000-4000-8000-000000000003', (select id from created), 'Mais uma.') $$,
  'OGQ01',
  null,
  'a member cannot reply to a locked discussion'
);
select is(
  (select count(*)::integer from public.access_audit_log where action in ('discussion_locked', 'discussion_featured') and actor_id = 'd2000000-0000-4000-8000-000000000005'),
  2,
  'each change writes an audit row'
);
select throws_ok(
  $$ select public.discussion_moderate('d2000000-0000-4000-8000-000000000005', (select id from created), true, true, 'breeders', (select d.updated_at from public.discussions d where d.id = (select id from created))) $$,
  'OGA02',
  null,
  'a moderator cannot move it to a forum they cannot see'
);
select is(
  (public.discussion_moderate(
    'd2000000-0000-4000-8000-000000000001',
    (select id from created),
    true,
    false,
    'breeders',
    (select d.updated_at from public.discussions d where d.id = (select id from created))
  ) -> 'topics'),
  '[]'::jsonb,
  'an admin moves it, and its topics clear'
);
select throws_ok(
  $$ select public.discussion_get('d2000000-0000-4000-8000-000000000002', (select id from created)) $$,
  'OGA02',
  null,
  'so its Novato author no longer finds it'
);

-- Pins.

create temporary table mine (id uuid) on commit drop;
insert into mine
select (public.discussion_create('d2000000-0000-4000-8000-000000000003', 'duvidas', array['pragas'], 'Tripes ' || n, 'tripes ' || n, 'Pontinhos.', 'pontinhos.') ->> 'id')::uuid
from generate_series(1, 11) n;

select is(
  (select count(*)::integer
   from (select id from mine order by id limit 10) first_ten
   cross join lateral public.discussion_set_pin('d2000000-0000-4000-8000-000000000003', first_ten.id, true) p
   where (p -> 'pinned')::boolean),
  10,
  'a member pins ten discussions'
);
select throws_ok(
  $$ select public.discussion_set_pin('d2000000-0000-4000-8000-000000000003', (select id from mine order by id desc limit 1), true) $$,
  'OGQ03',
  null,
  'an eleventh pinned feed is refused'
);
select is(
  jsonb_array_length(public.discussion_get_pinned('d2000000-0000-4000-8000-000000000003') -> 'discussions'),
  10,
  'the pinned list holds them'
);
select is(public.discussion_delete('d2000000-0000-4000-8000-000000000003', (select id from mine order by id limit 1)), 1, 'the author deletes a discussion nobody answered');
select is(
  jsonb_array_length(public.discussion_get_pinned('d2000000-0000-4000-8000-000000000003') -> 'discussions'),
  9,
  'and its pin goes with it'
);
select is(public.discussion_remove('d2000000-0000-4000-8000-000000000005', (select id from mine order by id limit 1 offset 1), 'Duplicada.'), 1, 'a moderator removes another');
select throws_ok(
  $$ select public.discussion_get('d2000000-0000-4000-8000-000000000005', (select id from mine order by id limit 1 offset 1)) $$,
  'OGA02',
  null,
  'a removed discussion is not found, even by the moderation'
);
select ok(
  (select removed_by = 'd2000000-0000-4000-8000-000000000005' and removal_reason = 'Duplicada.' from public.discussions where id = (select id from mine order by id limit 1 offset 1)),
  'and keeps who removed it and why'
);

select * from finish();

rollback;
