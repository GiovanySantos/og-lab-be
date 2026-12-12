-- Diários (20261211120000 and 20261211120100): the access rules, the nickname
-- guard, the tables' checks, the reader's flags, hasNew, the stale settings,
-- the one pin, the reports counted once, the admins' resolutions with the
-- suspension through the standing function, the public functions, and the
-- privileges. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(73);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

create function pg_temp.make_session(p_user uuid, p_session uuid)
returns void
language sql
as $$
  insert into auth.sessions (id, user_id, created_at, updated_at) values (p_session, p_user, now(), now());
  insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
  values (p_session, p_user, false, now(), now() + interval '7 days');
$$;

-- Alice and Bruno: admins. Nina and Otto: members. Pia: a member with no
-- nickname yet.
select pg_temp.make_user('d1000000-0000-4000-8000-000000000001', 'alice.diaries@example.com', 'alice');
select pg_temp.make_user('d1000000-0000-4000-8000-000000000002', 'nina.diaries@example.com', 'nina');
select pg_temp.make_user('d1000000-0000-4000-8000-000000000003', 'otto.diaries@example.com', 'otto');
select pg_temp.make_user('d1000000-0000-4000-8000-000000000004', 'pia.diaries@example.com', null);
select pg_temp.make_user('d1000000-0000-4000-8000-000000000005', 'bruno.diaries@example.com', 'bruno');

insert into public.user_roles (user_id, role_id) values
  ('d1000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('d1000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000001');

-- The access catalogue.

select is(
  (select actions from public.access_areas where id = 'diarios'),
  array['view', 'participate', 'create-space', 'moderate'],
  'the area diarios has create-space'
);
select ok(
  (public.access_decide('d1000000-0000-4000-8000-000000000003', 'diarios', 'view') ->> 'allowed')::boolean
    and (public.access_decide('d1000000-0000-4000-8000-000000000003', 'diarios', 'participate') ->> 'allowed')::boolean
    and (public.access_decide('d1000000-0000-4000-8000-000000000003', 'diarios', 'create-space') ->> 'allowed')::boolean,
  'a Novato on Básico may view, participate and create a diary'
);
select ok(
  not (public.access_decide('d1000000-0000-4000-8000-000000000003', 'diarios', 'moderate') ->> 'allowed')::boolean
    and (public.access_decide('d1000000-0000-4000-8000-000000000001', 'diarios', 'moderate') ->> 'allowed')::boolean,
  'only admins moderate'
);

-- Creating.

select throws_ok(
  $$ select public.diary_create('d1000000-0000-4000-8000-000000000004', 'Sem apelido', array['Skunk'], 'members', 'sem apelido') $$,
  'OGD01',
  null,
  'an account with no nickname cannot create a diary'
);

create temporary table created (id uuid, body jsonb) on commit drop;
insert into created
select (d ->> 'id')::uuid, d
from (
  select public.diary_create(
    'd1000000-0000-4000-8000-000000000002',
    'Northern Lights no armário',
    array['Northern Lights', 'Skunk'],
    'members',
    E'northern lights no armario\nnorthern lights\nskunk'
  ) as d
) x;

select is(
  (select body - 'id' - 'createdAt' - 'lastActivityAt' - 'updatedAt' from created),
  '{"title":"Northern Lights no armário","strains":["Northern Lights","Skunk"],"visibility":"members","owner":{"nickname":"nina"},"isOwner":true,"canDelete":true,"pinned":false,"hasNew":false}'::jsonb,
  'the owner reads the new diary with the contract''s shape'
);
select ok(
  (select body ->> 'createdAt' = body ->> 'lastActivityAt' and body ->> 'createdAt' = body ->> 'updatedAt'
     and body ->> 'createdAt' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$' from created),
  'a new diary''s instants are equal and written as toISOString writes them'
);
select throws_ok(
  $$ select public.diary_create('d1000000-0000-4000-8000-000000000002', repeat('a', 81), array['Skunk'], 'members', 'a') $$,
  '23514',
  null,
  'the table refuses a title over 80 characters'
);
select throws_ok(
  $$ select public.diary_create('d1000000-0000-4000-8000-000000000002', 'Dois', array['Skunk', 'SKUNK'], 'members', 'dois') $$,
  '23505',
  null,
  'the strains are distinct regardless of case'
);
select throws_ok(
  $$ select public.diary_create('d1000000-0000-4000-8000-000000000002', 'Nenhuma', array[]::text[], 'members', 'nenhuma') $$,
  'OGA06',
  null,
  'a diary needs a strain'
);
select throws_ok(
  $$ select public.diary_create('d1000000-0000-4000-8000-000000000002', 'Outro', array['Skunk'], 'secret', 'outro') $$,
  '23514',
  null,
  'the visibility is members or public'
);

-- Reading and searching.

select is(
  (public.diary_get('d1000000-0000-4000-8000-000000000003', (select id from created)) -> 'isOwner')::boolean,
  false,
  'another member reads a members diary, not as its owner'
);
select is(
  (public.diary_get('d1000000-0000-4000-8000-000000000003', (select id from created)) -> 'canDelete')::boolean,
  false,
  'and cannot delete it'
);
select is(
  (public.diary_get('d1000000-0000-4000-8000-000000000001', (select id from created)) -> 'canDelete')::boolean,
  true,
  'an admin can delete it'
);
select throws_ok(
  $$ select public.diary_get('d1000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000999') $$,
  'OGA02',
  null,
  'an unknown diary is not found'
);
select is(
  jsonb_array_length(public.diary_list('d1000000-0000-4000-8000-000000000003', false, 'armario', null, null, 21) -> 'diaries'),
  1,
  'the search matches the folded title'
);
select is(
  jsonb_array_length(public.diary_list('d1000000-0000-4000-8000-000000000003', false, 'skunk', null, null, 21) -> 'diaries'),
  1,
  'and a strain'
);
select is(
  jsonb_array_length(public.diary_list('d1000000-0000-4000-8000-000000000003', false, 'nin', null, null, 21) -> 'diaries'),
  1,
  'and the owner''s nickname'
);
select is(
  jsonb_array_length(public.diary_list('d1000000-0000-4000-8000-000000000003', false, 'haze', null, null, 21) -> 'diaries'),
  0,
  'and nothing else'
);
select is(
  jsonb_array_length(public.diary_list('d1000000-0000-4000-8000-000000000003', true, '', null, null, 21) -> 'diaries'),
  0,
  '«Meus diários» lists only the reader''s own'
);
select throws_ok(
  $$ select public.diary_list('d1000000-0000-4000-8000-000000000003', false, '', null, null, 102) $$,
  'OGA06',
  null,
  'a page larger than 101 is refused'
);

-- Messages.

create temporary table sent (id uuid, body jsonb) on commit drop;
insert into sent
select (m ->> 'id')::uuid, m
from (select public.diary_post_message('d1000000-0000-4000-8000-000000000003', (select id from created), 'Que vigor!') as m) x;

select is(
  (select body - 'id' - 'createdAt' from sent),
  '{"author":{"nickname":"otto"},"text":"Que vigor!","editedAt":null,"canEdit":true,"canDelete":true,"canReport":false}'::jsonb,
  'the author reads the new message with the contract''s shape'
);
select is(
  public.diary_get('d1000000-0000-4000-8000-000000000002', (select id from created)) ->> 'lastActivityAt',
  (select body ->> 'createdAt' from sent),
  'the diary''s last activity follows the newest message'
);
select is(
  (public.diary_get('d1000000-0000-4000-8000-000000000002', (select id from created)) -> 'hasNew')::boolean,
  true,
  'the owner has news from someone else'
);
select is(public.diary_mark_read('d1000000-0000-4000-8000-000000000002', (select id from created)), 1, 'the owner reads it');
select is(
  (
    select count(*)::integer
    from public.content_views
    where user_id = 'd1000000-0000-4000-8000-000000000002' and kind = 'diary' and item_id = (select id from created)::text
  ),
  1,
  'and the read is recorded as a view of the diary (20261212140000)'
);
select is(
  (public.diary_get('d1000000-0000-4000-8000-000000000002', (select id from created)) -> 'hasNew')::boolean,
  false,
  'and has no news anymore'
);
select is(
  (public.diary_list_messages('d1000000-0000-4000-8000-000000000002', (select id from created), null, null, 51) -> 'messages' -> 0)
    - 'id' - 'createdAt' - 'author' - 'text' - 'editedAt',
  '{"canEdit":false,"canDelete":true,"canReport":true}'::jsonb,
  'the diary''s owner may delete and report another''s message, not edit it'
);
select throws_ok(
  $$ select public.diary_post_message('d1000000-0000-4000-8000-000000000004', (select id from created), 'Oi') $$,
  'OGD01',
  null,
  'an account with no nickname cannot send a message'
);
select throws_ok(
  $$ select public.diary_post_message('d1000000-0000-4000-8000-000000000003', (select id from created), repeat('a', 4001)) $$,
  '23514',
  null,
  'the table refuses a message over 4000 characters'
);
select throws_ok(
  $$ select public.diary_edit_message('d1000000-0000-4000-8000-000000000002', (select id from created), (select id from sent), 'Outro') $$,
  'OGA01',
  null,
  'only the author edits a message'
);
select ok(
  public.diary_edit_message('d1000000-0000-4000-8000-000000000003', (select id from created), (select id from sent), 'Que vigor! Qual substrato?') ->> 'editedAt' is not null,
  'the author edits it, and it is marked edited'
);
select throws_ok(
  $$ select public.diary_edit_message('d1000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000999', (select id from sent), 'Outro') $$,
  'OGA02',
  null,
  'a message is found only in its own diary'
);

-- Losing participate.

delete from public.access_rules where target_id = 'diarios' and action = 'participate';
select throws_ok(
  $$ select public.diary_post_message('d1000000-0000-4000-8000-000000000003', (select id from created), 'Oi') $$,
  'OGA01',
  null,
  'without participate a member cannot send'
);
select is(
  (public.diary_list_messages('d1000000-0000-4000-8000-000000000002', (select id from created), null, null, 51) #> '{messages,0,canReport}')::boolean,
  false,
  'nor report'
);
insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values ('diarios', 'participate', 'novato', 'basic');

-- The settings.

select throws_ok(
  $$ select public.diary_update('d1000000-0000-4000-8000-000000000002', (select id from created), 'Novo', array['Skunk'], 'public', 'novo', now() - interval '1 day') $$,
  'OGA05',
  null,
  'a stale expectedUpdatedAt is refused'
);
select throws_ok(
  format(
    'select public.diary_update(%L, %L, %L, %L, %L, %L, %L)',
    'd1000000-0000-4000-8000-000000000003', (select id from created), 'Novo', '{Skunk}', 'public', 'novo',
    (select body ->> 'updatedAt' from created)
  ),
  'OGA01',
  null,
  'only the owner changes the settings'
);
select is(
  public.diary_update(
    'd1000000-0000-4000-8000-000000000002', (select id from created), 'Northern Lights no armário',
    array['Northern Lights', 'Skunk'], 'members', 'x', (select (body ->> 'updatedAt')::timestamptz from created)
  ) ->> 'updatedAt',
  (select body ->> 'updatedAt' from created),
  'the same settings change nothing'
);
select is(
  (select count(*)::integer from public.access_audit_log where action = 'diary_settings_changed'),
  0,
  'and write no audit row'
);
update created set body = public.diary_update(
  'd1000000-0000-4000-8000-000000000002', (select id from created), 'Northern Lights no armário',
  array['Northern Lights'], 'public', E'northern lights no armario\nnorthern lights', (select (body ->> 'updatedAt')::timestamptz from created)
);
select ok(
  (select body ->> 'visibility' = 'public' and body -> 'strains' = '["Northern Lights"]'::jsonb from created),
  'the owner makes it public with one strain'
);
select is(
  (select count(*)::integer from public.access_audit_log where action = 'diary_settings_changed'),
  1,
  'and an audit row is written'
);

-- The public functions.

select is(
  (select array_agg(k order by k) from jsonb_object_keys(public.diary_public_get((select id from created))) k),
  array['createdAt', 'id', 'lastActivityAt', 'owner', 'strains', 'title'],
  'a public diary shows only its public keys'
);
select is(
  (select array_agg(k order by k) from jsonb_object_keys(public.diary_public_messages((select id from created), null, null, 51) #> '{messages,0}') k),
  array['author', 'createdAt', 'editedAt', 'id', 'text'],
  'and its messages only theirs'
);

create temporary table second (id uuid) on commit drop;
insert into second
select (public.diary_create('d1000000-0000-4000-8000-000000000003', 'Primeiro indoor', array['Blue Dream'], 'members', E'primeiro indoor\nblue dream') ->> 'id')::uuid;

select throws_ok(
  $$ select public.diary_public_get((select id from second)) $$,
  'OGA02',
  null,
  'a members diary is not found on the public functions'
);
select is(
  jsonb_array_length(public.diary_public_list('', null, null, 21) -> 'diaries'),
  1,
  'and is not publicly listed'
);
select is(
  jsonb_array_length(public.diary_list('d1000000-0000-4000-8000-000000000003', false, '', null, null, 1) -> 'diaries'),
  1,
  'a page holds at most the limit'
);
select ok(
  (
    select jsonb_array_length(after -> 'diaries') = 1 and after #>> '{diaries,0,id}' <> first ->> 'id'
    from (
      select first, public.diary_list(
        'd1000000-0000-4000-8000-000000000003', false, '',
        (first ->> 'lastActivityAt')::timestamptz, (first ->> 'id')::uuid, 21
      ) as after
      from (select public.diary_list('d1000000-0000-4000-8000-000000000003', false, '', null, null, 1) #> '{diaries,0}' as first) page
    ) pages
  ),
  'the cursor continues after the last diary of the page'
);

-- The pin.

select is(
  (public.diary_set_pin('d1000000-0000-4000-8000-000000000003', (select id from created), true) -> 'pinned')::boolean,
  true,
  'a member pins someone else''s diary'
);
select public.diary_set_pin('d1000000-0000-4000-8000-000000000003', (select id from second), true);
select is(
  public.diary_get_pinned('d1000000-0000-4000-8000-000000000003') #>> '{diary,id}',
  (select id::text from second),
  'pinning another replaces it: one pin per member'
);
select public.diary_set_pin('d1000000-0000-4000-8000-000000000003', (select id from created), false);
select is(
  (select count(*)::integer from public.diary_pins where user_id = 'd1000000-0000-4000-8000-000000000003'),
  1,
  'unpinning a diary that is not pinned changes nothing'
);

-- Reports.

select is(
  public.diary_report_message('d1000000-0000-4000-8000-000000000002', (select id from created), (select id from sent)),
  1,
  'a member reports a message'
);
select public.diary_report_message('d1000000-0000-4000-8000-000000000002', (select id from created), (select id from sent));
select is(
  (select count(*)::integer from public.diary_reports),
  1,
  'reporting it again counts once'
);
select throws_ok(
  $$ select public.diary_report_message('d1000000-0000-4000-8000-000000000003', (select id from created), (select id from sent)) $$,
  'OGA01',
  null,
  'an author cannot report their own message'
);
select throws_ok(
  $$ select public.diary_admin_reports('d1000000-0000-4000-8000-000000000002') $$,
  'OGA01',
  null,
  'a member cannot read the report queue'
);
select is(
  (public.diary_admin_reports('d1000000-0000-4000-8000-000000000001') -> 'reports' -> 0)
    - 'messageId' - 'diary' - 'sentAt' - 'firstReportedAt' - 'lastReportedAt',
  '{"author":{"accountId":"d1000000-0000-4000-8000-000000000003","nickname":"otto","isAdmin":false},"text":"Que vigor! Qual substrato?","reporters":["nina"]}'::jsonb,
  'an admin reads the message''s current text, its author and its reporters'
);
select is(public.diary_admin_ignore('d1000000-0000-4000-8000-000000000001', (select id from sent)), 1, 'an admin ignores it');
select is(
  public.diary_admin_reports('d1000000-0000-4000-8000-000000000001'),
  '{"reports":[]}'::jsonb,
  'which closes its reports, the message staying'
);
select throws_ok(
  $$ select public.diary_admin_ignore('d1000000-0000-4000-8000-000000000001', (select id from sent)) $$,
  'OGA02',
  null,
  'a message with no open report is not found'
);
select is(
  (select count(*)::integer from public.access_audit_log
   where action = 'diary_report_ignored' and actor_id = 'd1000000-0000-4000-8000-000000000001'),
  1,
  'the resolution is in the audit log with the admin'
);

-- The suspension.

create temporary table own (id uuid) on commit drop;
insert into own
select (public.diary_post_message('d1000000-0000-4000-8000-000000000001', (select id from created), 'Aviso da equipe') ->> 'id')::uuid;
select public.diary_report_message('d1000000-0000-4000-8000-000000000002', (select id from created), (select id from own));
select throws_ok(
  $$ select public.diary_admin_suspend('d1000000-0000-4000-8000-000000000001', (select id from own), '7d', 'Motivo', false) $$,
  'OGA03',
  null,
  'an admin cannot suspend themselves'
);
select throws_ok(
  $$ select public.diary_admin_suspend('d1000000-0000-4000-8000-000000000005', (select id from own), '7d', 'Motivo', false) $$,
  'OGA10',
  null,
  'nor another admin'
);

select public.diary_report_message('d1000000-0000-4000-8000-000000000001', (select id from created), (select id from sent));
select pg_temp.make_session('d1000000-0000-4000-8000-000000000003', 'c2000000-0000-4000-8000-000000000001');
select is(
  public.diary_admin_suspend('d1000000-0000-4000-8000-000000000001', (select id from sent), '7d', 'Spam', false),
  1,
  'an admin suspends a reported message''s author'
);
select ok(
  (select standing = 'suspended' and standing_until between now() + interval '7 days' - interval '1 minute' and now() + interval '7 days'
   from public.account_access where user_id = 'd1000000-0000-4000-8000-000000000003'),
  'for 7 days, through the account standing'
);
select is(
  (select end_reason from public.app_sessions where session_id = 'c2000000-0000-4000-8000-000000000001'),
  'suspended',
  'and the author''s sessions end'
);
select ok(
  exists (select 1 from public.diary_messages where id = (select id from sent))
    and not exists (select 1 from public.diary_reports where message_id = (select id from sent) and resolution_id is null),
  'the message stays and its reports close'
);
select throws_ok(
  $$ select public.diary_get('d1000000-0000-4000-8000-000000000003', (select id from created)) $$,
  'OGA01',
  null,
  'a suspended member loses diaries'
);

-- Deleting.

select public.diary_report_message('d1000000-0000-4000-8000-000000000005', (select id from created), (select id from own));
select is(
  public.diary_admin_delete_message('d1000000-0000-4000-8000-000000000005', (select id from own)),
  1,
  'another admin deletes the admin''s reported message'
);
select is(
  public.diary_get('d1000000-0000-4000-8000-000000000002', (select id from created)) ->> 'lastActivityAt',
  (select access_instant from (select public.access_instant(created_at) from public.diary_messages where id = (select id from sent)) x),
  'and the last activity falls back to the newest message left'
);
select is(
  public.diary_delete_message('d1000000-0000-4000-8000-000000000002', (select id from created), (select id from sent)),
  1,
  'the diary''s owner deletes someone else''s message'
);
select is(
  (select count(*)::integer from public.diary_reports),
  0,
  'and its reports go with it'
);
select throws_ok(
  $$ select public.diary_delete('d1000000-0000-4000-8000-000000000003', (select id from created)) $$,
  'OGA01',
  null,
  'a member who lost diaries cannot delete one'
);
select is(public.diary_delete('d1000000-0000-4000-8000-000000000001', (select id from created)), 1, 'an admin deletes someone else''s diary');
select is(
  (select count(*)::integer from public.access_audit_log where action = 'diary_deleted'),
  1,
  'which writes an audit row'
);

-- The privileges.

select ok(
  not has_table_privilege('authenticated', 'public.diaries', 'SELECT')
    and not has_table_privilege('anon', 'public.diary_messages', 'SELECT')
    and not has_function_privilege('anon', 'public.diary_public_list(text, timestamptz, uuid, integer)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.diary_get(uuid, uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.diary_json(public.diaries, uuid)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.diary_admin_suspend(uuid, uuid, text, text, boolean)', 'EXECUTE')
    and not has_table_privilege('service_role', 'public.diary_reports', 'INSERT'),
  'only the backend reaches the new tables and functions, and only through the functions'
);

select * from finish();

rollback;
