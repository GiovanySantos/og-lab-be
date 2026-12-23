-- Diários' feed changes (20261212120000, og-lab-fe contracts/diaries/v1,
-- readings chosen 15): the version every write moves, the changes since a
-- version in the member's and the public shape, the deletions kept and
-- forgotten, the resets, the access decided again, a diary's deletion, and
-- the privileges. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(27);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) values (p_id, p_nickname);
$$;

-- Alice: an admin. Nina: the owner. Otto: a member.
select pg_temp.make_user('d2000000-0000-4000-8000-000000000001', 'alice.feed@example.com', 'alicefeed');
select pg_temp.make_user('d2000000-0000-4000-8000-000000000002', 'nina.feed@example.com', 'ninafeed');
select pg_temp.make_user('d2000000-0000-4000-8000-000000000003', 'otto.feed@example.com', 'ottofeed');

insert into public.user_roles (user_id, role_id) values
  ('d2000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001');

create temporary table diary (id uuid) on commit drop;
insert into diary
select (public.diary_create(
  'd2000000-0000-4000-8000-000000000002', 'Feed ao vivo', array['Skunk'], 'public', E'feed ao vivo\nskunk'
) ->> 'id')::uuid;

create function pg_temp.changes(p_user uuid, p_since bigint)
returns jsonb
language sql
as $$
  select public.diary_feed_changes(p_user, (select id from diary), p_since, 100);
$$;

create function pg_temp.public_changes(p_since bigint)
returns jsonb
language sql
as $$
  select public.diary_public_feed_changes((select id from diary), p_since, 100);
$$;

-- A feed never changed.

select is(
  pg_temp.changes('d2000000-0000-4000-8000-000000000003', null),
  '{"feedVersion":"0","reset":false,"messages":[],"deletedIds":[]}'::jsonb,
  'without since, a new diary answers version 0 and nothing else'
);
select is(
  pg_temp.changes('d2000000-0000-4000-8000-000000000003', 0),
  '{"feedVersion":"0","reset":false,"messages":[],"deletedIds":[]}'::jsonb,
  'since its own version, nothing changed'
);

-- Posting, editing and deleting move the version.

create temporary table sent (id uuid) on commit drop;
insert into sent
select (public.diary_post_message('d2000000-0000-4000-8000-000000000003', (select id from diary), 'Primeira') ->> 'id')::uuid;
insert into sent
select (public.diary_post_message('d2000000-0000-4000-8000-000000000002', (select id from diary), 'Segunda') ->> 'id')::uuid;

select is(
  pg_temp.changes('d2000000-0000-4000-8000-000000000003', null) ->> 'feedVersion',
  '2',
  'each message posted takes the next version'
);
select is(
  (select array_agg(feed_version order by feed_version) from public.diary_messages where diary_id = (select id from diary)),
  array[1, 2]::bigint[],
  'and each message keeps the version that posted it'
);

select is(
  (select array_agg(m ->> 'text' order by m ->> 'text') from jsonb_array_elements(pg_temp.changes('d2000000-0000-4000-8000-000000000003', 0) -> 'messages') m),
  array['Primeira', 'Segunda'],
  'since 0, both messages'
);
select is(
  (pg_temp.changes('d2000000-0000-4000-8000-000000000003', 1) -> 'messages' -> 0) - 'id' - 'createdAt',
  '{"author":{"nickname":"ninafeed"},"text":"Segunda","image":null,"editedAt":null,"canEdit":false,"canDelete":false,"canReport":true}'::jsonb,
  'since 1, only the second, in the member''s shape with the reader''s flags'
);
select is(
  pg_temp.changes('d2000000-0000-4000-8000-000000000002', 1) -> 'messages' -> 0 ->> 'canEdit',
  'true',
  'the flags are about each reader'
);
select is(
  pg_temp.changes('d2000000-0000-4000-8000-000000000003', 2),
  '{"feedVersion":"2","reset":false,"messages":[],"deletedIds":[]}'::jsonb,
  'since the current version, nothing changed'
);

select public.diary_edit_message(
  'd2000000-0000-4000-8000-000000000003', (select id from diary), (select id from sent limit 1), 'Primeira'
);
select is(
  pg_temp.changes('d2000000-0000-4000-8000-000000000003', null) ->> 'feedVersion',
  '2',
  'an edit that keeps the same text changes nothing'
);

select public.diary_edit_message(
  'd2000000-0000-4000-8000-000000000003', (select id from diary), (select id from sent limit 1), 'Primeira, editada'
);
select is(
  jsonb_path_query_array(pg_temp.changes('d2000000-0000-4000-8000-000000000003', 2), '$.messages[*].text'),
  '["Primeira, editada"]'::jsonb,
  'an edit lists the message again, as it reads now'
);
select is(
  pg_temp.changes('d2000000-0000-4000-8000-000000000003', 2) ->> 'feedVersion',
  '3',
  'and takes the next version'
);

select public.diary_delete_message(
  'd2000000-0000-4000-8000-000000000002', (select id from diary), (select id from sent limit 1)
);
select is(
  pg_temp.changes('d2000000-0000-4000-8000-000000000003', 3),
  jsonb_build_object('feedVersion', '4', 'reset', false, 'messages', '[]'::jsonb, 'deletedIds', jsonb_build_array((select id from sent limit 1))),
  'a deletion lists the id alone'
);
select is(
  jsonb_path_query_array(pg_temp.changes('d2000000-0000-4000-8000-000000000003', 0), '$.messages[*].text'),
  '["Segunda"]'::jsonb,
  'a deleted message is no longer among the changes'
);
select is(
  (select count(*)::integer from public.diary_feed_deletions d
   where d.diary_id = (select id from diary) and d.message_id = (select id from sent limit 1) and d.version = 4),
  1,
  'the deletion keeps the id and its version'
);

-- An admin's resolution counts too.

select public.diary_report_message('d2000000-0000-4000-8000-000000000003', (select id from diary), (select id from sent offset 1 limit 1));
select public.diary_admin_delete_message('d2000000-0000-4000-8000-000000000001', (select id from sent offset 1 limit 1));
select is(
  pg_temp.changes('d2000000-0000-4000-8000-000000000003', 4) -> 'deletedIds',
  jsonb_build_array((select id from sent offset 1 limit 1)),
  'a message an admin deletes from the reports is listed as deleted'
);

-- The public route.

insert into sent
select (public.diary_post_message('d2000000-0000-4000-8000-000000000003', (select id from diary), 'Terceira') ->> 'id')::uuid;
select is(
  (pg_temp.public_changes(5) -> 'messages' -> 0) - 'id' - 'createdAt',
  '{"author":{"nickname":"ottofeed"},"text":"Terceira","editedAt":null}'::jsonb,
  'the public route lists the public shape'
);
select is(
  pg_temp.public_changes(null) ->> 'feedVersion',
  '6',
  'and the same version'
);

-- Resets.

select is(
  pg_temp.changes('d2000000-0000-4000-8000-000000000003', 7),
  '{"feedVersion":"6","reset":true,"messages":[],"deletedIds":[]}'::jsonb,
  'a version newer than the feed reads as a reset'
);

update public.diary_feed_deletions set deleted_at = now() - interval '31 days' where diary_id = (select id from diary);
select public.diary_delete_message(
  'd2000000-0000-4000-8000-000000000003', (select id from diary), (select id from sent offset 2 limit 1)
);
select is(
  (select array_agg(version order by version) from public.diary_feed_deletions where diary_id = (select id from diary)),
  array[7]::bigint[],
  'deletions older than 30 days are forgotten when another happens'
);
select is(
  (select floor from public.diary_feed_heads where diary_id = (select id from diary)),
  5::bigint,
  'raising the floor to the newest one forgotten'
);
select is(
  pg_temp.changes('d2000000-0000-4000-8000-000000000003', 4) ->> 'reset',
  'true',
  'a version below the floor reads as a reset'
);
select is(
  pg_temp.changes('d2000000-0000-4000-8000-000000000003', 5) -> 'deletedIds',
  jsonb_build_array((select id from sent offset 2 limit 1)),
  'the floor itself is still answered'
);

insert into public.diary_messages (diary_id, author_id, body)
select (select id from diary), 'd2000000-0000-4000-8000-000000000003', 'Lote ' || n
from generate_series(1, 101) n;
select is(
  public.diary_feed_changes('d2000000-0000-4000-8000-000000000003', (select id from diary), 7, 100) ->> 'reset',
  'true',
  'more than the limit of changes reads as a reset'
);

-- Refusals.

select throws_ok(
  $$ select public.diary_feed_changes('d2000000-0000-4000-8000-000000000003', (select id from diary), -1, 100) $$,
  'OGA06',
  null,
  'a negative version is refused'
);
update public.diaries set visibility = 'members' where id = (select id from diary);
select throws_ok(
  $$ select public.diary_public_feed_changes((select id from diary), null, 100) $$,
  'OGA02',
  null,
  'a diary no longer public is not found on the public route'
);

-- Deleting the diary keeps nothing.

select public.diary_delete('d2000000-0000-4000-8000-000000000002', (select id from diary));
select ok(
  not exists (select 1 from public.diary_feed_heads where diary_id = (select id from diary))
    and not exists (select 1 from public.diary_feed_deletions where diary_id = (select id from diary)),
  'deleting a diary deletes its version and its deletions, writing none'
);

-- The privileges.

select ok(
  not has_table_privilege('anon', 'public.diary_feed_heads', 'SELECT')
    and not has_table_privilege('authenticated', 'public.diary_feed_deletions', 'SELECT')
    and not has_table_privilege('service_role', 'public.diary_feed_deletions', 'INSERT')
    and has_table_privilege('service_role', 'public.diary_feed_heads', 'SELECT')
    and has_function_privilege('service_role', 'public.diary_feed_changes(uuid, uuid, bigint, integer)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.diary_public_feed_changes(uuid, bigint, integer)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.diary_feed_next(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.diary_public_feed_changes(uuid, bigint, integer)', 'EXECUTE'),
  'only the backend reaches the feed changes, and only through the two functions'
);

select * from finish();

rollback;
