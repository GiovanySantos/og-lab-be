-- The admins' report queue over Diários and Discussões (20261214130000): one
-- list marked with each entry's source, the discussion entries' shape, and
-- the three actions on a discussion message: ignore, remove (a reply, or the
-- whole discussion for an opening message) and suspend, with their
-- resolutions and audit rows; a diary message still goes through the diary
-- functions. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(26);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) values (p_id, p_nickname);
$$;

-- Alice: admin. Nina, Otto and Rui: Novato members.
select pg_temp.make_user('d3000000-0000-4000-8000-000000000001', 'alice.queue@example.com', 'alice');
select pg_temp.make_user('d3000000-0000-4000-8000-000000000002', 'nina.queue@example.com', 'nina');
select pg_temp.make_user('d3000000-0000-4000-8000-000000000003', 'otto.queue@example.com', 'otto');
select pg_temp.make_user('d3000000-0000-4000-8000-000000000004', 'rui.queue@example.com', 'rui');

insert into public.user_roles (user_id, role_id) values
  ('d3000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001');

-- Nina opens a discussion; Otto replies twice; Rui opens another.
create temporary table opened (id uuid) on commit drop;
insert into opened
select (public.discussion_create(
  'd3000000-0000-4000-8000-000000000002', 'duvidas', array['pragas'], 'Tripes', 'tripes', 'Tripes no fundo das folhas.', 'tripes no fundo das folhas.'
) ->> 'id')::uuid;

create temporary table other (id uuid) on commit drop;
insert into other
select (public.discussion_create(
  'd3000000-0000-4000-8000-000000000004', 'duvidas', array['pragas'], 'Venda', 'venda', 'Vendo sementes.', 'vendo sementes.'
) ->> 'id')::uuid;

create temporary table replies (n integer, id uuid) on commit drop;
insert into replies
select 1, (public.discussion_post_message('d3000000-0000-4000-8000-000000000003', (select id from opened), 'Use óleo de neem.') ->> 'id')::uuid;
insert into replies
select 2, (public.discussion_post_message('d3000000-0000-4000-8000-000000000003', (select id from opened), 'Chama no privado.') ->> 'id')::uuid;

create temporary table opening (id uuid) on commit drop;
insert into opening
select id from public.discussion_messages where discussion_id = (select id from other) and is_opening;

-- And a diary message, reported too.
create temporary table diary (id uuid) on commit drop;
insert into diary
select (public.diary_create('d3000000-0000-4000-8000-000000000002', 'Indoor', array['Skunk'], 'members', E'indoor\nskunk') ->> 'id')::uuid;
create temporary table diary_message (id uuid) on commit drop;
insert into diary_message
select (public.diary_post_message('d3000000-0000-4000-8000-000000000003', (select id from diary), 'Que vigor!') ->> 'id')::uuid;

select public.diary_report_message('d3000000-0000-4000-8000-000000000002', (select id from diary), (select id from diary_message));
select public.discussion_report_message('d3000000-0000-4000-8000-000000000002', (select id from opened), (select id from replies where n = 1));
select public.discussion_report_message('d3000000-0000-4000-8000-000000000004', (select id from opened), (select id from replies where n = 1));
select public.discussion_report_message('d3000000-0000-4000-8000-000000000002', (select id from opened), (select id from replies where n = 2));
select public.discussion_report_message('d3000000-0000-4000-8000-000000000002', (select id from other), (select id from opening));

-- The queue.

select throws_ok(
  $$ select public.report_admin_queue('d3000000-0000-4000-8000-000000000002') $$,
  'OGA01',
  null,
  'a member may not read the queue'
);
select is(
  (select array_agg(e ->> 'source' order by e ->> 'source') from jsonb_array_elements(public.report_admin_queue('d3000000-0000-4000-8000-000000000001') -> 'reports') e),
  array['diary', 'discussion', 'discussion', 'discussion'],
  'the queue holds both sources'
);
select is(
  (
    select e - 'sentAt' - 'firstReportedAt' - 'lastReportedAt'
    from jsonb_array_elements(public.report_admin_queue('d3000000-0000-4000-8000-000000000001') -> 'reports') e
    where (e ->> 'messageId')::uuid = (select id from replies where n = 1)
  ),
  jsonb_build_object(
    'messageId', (select id from replies where n = 1),
    'source', 'discussion',
    'diary', null,
    'discussion', jsonb_build_object('id', (select id from opened), 'title', 'Tripes', 'forum', jsonb_build_object('id', 'duvidas', 'name', 'Dúvidas')),
    'isOpening', false,
    'author', jsonb_build_object('accountId', 'd3000000-0000-4000-8000-000000000003', 'nickname', 'otto', 'isAdmin', false),
    'text', 'Use óleo de neem.',
    'reporters', jsonb_build_array('nina', 'rui')
  ),
  'a discussion entry names its discussion, its forum and its reporters'
);
select is(
  (
    select e -> 'discussion' = 'null'::jsonb and (e ->> 'isOpening')::boolean = false and e #>> '{diary,title}' = 'Indoor'
    from jsonb_array_elements(public.report_admin_queue('d3000000-0000-4000-8000-000000000001') -> 'reports') e
    where e ->> 'source' = 'diary'
  ),
  true,
  'a diary entry has no discussion and is no opening'
);
select is(
  (
    select (e ->> 'isOpening')::boolean
    from jsonb_array_elements(public.report_admin_queue('d3000000-0000-4000-8000-000000000001') -> 'reports') e
    where (e ->> 'messageId')::uuid = (select id from opening)
  ),
  true,
  'an opening message says so'
);
select ok(
  (
    select bool_and(a.at >= b.at)
    from (
      select row_number() over () as n, (e ->> 'lastReportedAt') as at
      from jsonb_array_elements(public.report_admin_queue('d3000000-0000-4000-8000-000000000001') -> 'reports') e
    ) a
    join (
      select row_number() over () as n, (e ->> 'lastReportedAt') as at
      from jsonb_array_elements(public.report_admin_queue('d3000000-0000-4000-8000-000000000001') -> 'reports') e
    ) b on b.n = a.n + 1
  ),
  'the most recently reported first'
);

-- Ignoring.

select throws_ok(
  $$ select public.report_admin_ignore('d3000000-0000-4000-8000-000000000002', (select id from replies where n = 1)) $$,
  'OGA01',
  null,
  'a member may not ignore'
);
select is(public.report_admin_ignore('d3000000-0000-4000-8000-000000000001', (select id from replies where n = 1)), 1, 'an admin ignores a discussion message''s reports');
select is(
  (select removed_at is null from public.discussion_messages where id = (select id from replies where n = 1)),
  true,
  'the message stays'
);
select is(
  (select action || ' ' || reports from public.discussion_report_resolutions where message_id = (select id from replies where n = 1)),
  'ignored 2',
  'the resolution counts both reports'
);
select is(
  (select details ->> 'reports' from public.access_audit_log where action = 'discussion_report_ignored' and actor_id = 'd3000000-0000-4000-8000-000000000001'),
  '2',
  'and writes its audit row'
);
select throws_ok(
  $$ select public.report_admin_ignore('d3000000-0000-4000-8000-000000000001', (select id from replies where n = 1)) $$,
  'OGA02',
  null,
  'a message with no open report is not found'
);

-- Removing a reply.

select is(public.report_admin_delete_message('d3000000-0000-4000-8000-000000000001', (select id from replies where n = 2)), 1, 'an admin removes a reported reply');
select is(
  (select removal_reason from public.discussion_messages where id = (select id from replies where n = 2)),
  'Removida em «Denúncias».',
  'with the queue''s reason, and the reply stays as removed'
);
select is(
  (select action from public.discussion_report_resolutions where message_id = (select id from replies where n = 2)),
  'message-removed',
  'its reports close as removed'
);
select is(
  (select count(*)::integer from public.access_audit_log where action = 'discussion_message_removed' and actor_id = 'd3000000-0000-4000-8000-000000000001'),
  1,
  'the removal writes its audit row'
);

-- Suspending and removing an opening message.

select throws_ok(
  $$ select public.report_admin_suspend('d3000000-0000-4000-8000-000000000001', (select id from opening), '1d', 'Venda.', false) $$,
  'OGA06',
  null,
  'an unknown duration is refused'
);
select throws_ok(
  $$ select public.report_admin_suspend('d3000000-0000-4000-8000-000000000001', (select id from opening), '7d', 'Venda.', null) $$,
  'OGA06',
  null,
  'deleteMessage is required'
);
select is(public.report_admin_suspend('d3000000-0000-4000-8000-000000000001', (select id from opening), '30d', 'Venda de sementes.', true), 1, 'an admin suspends the author and removes the message');
select is(
  (select standing from public.account_access where user_id = 'd3000000-0000-4000-8000-000000000004'),
  'suspended',
  'the author is suspended'
);
select ok(
  (select removed_at is not null and removal_reason = 'Venda de sementes.' from public.discussions where id = (select id from other)),
  'an opening message takes its discussion with it, with the suspension''s reason'
);
select is(
  (select action from public.discussion_report_resolutions where message_id = (select id from opening)),
  'author-suspended',
  'its reports close as author-suspended'
);
select is(
  (select details ->> 'messageRemoved' from public.access_audit_log where action = 'discussion_report_author_suspended'),
  'true',
  'and the suspension writes its audit row'
);

-- The diary message, through the diary functions.

select is(public.report_admin_delete_message('d3000000-0000-4000-8000-000000000001', (select id from diary_message)), 1, 'a diary message is deleted');
select is(
  (select count(*)::integer from public.diary_messages where id = (select id from diary_message)),
  0,
  'for good'
);
select is(
  public.report_admin_queue('d3000000-0000-4000-8000-000000000001'),
  '{"reports":[]}'::jsonb,
  'the queue is empty'
);

select * from finish();

rollback;
