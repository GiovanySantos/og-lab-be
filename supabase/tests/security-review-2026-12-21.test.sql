-- The security audit of 2026-12-11 (migration 20261221120000): the public
-- diary functions hide the diaries and messages of accounts that are
-- inactive, suspended or banned (M5), and editing a message needs the same
-- right as writing one (B2). Everything rolls back. Runs with
-- `supabase test db`.

begin;

select plan(19);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) values (p_id, p_nickname);
$$;

create function pg_temp.set_standing(p_user uuid, p_standing text, p_until timestamptz)
returns void
language sql
as $$
  insert into public.account_access (user_id, standing, standing_until, standing_reason)
  values (p_user, p_standing, p_until, case when p_standing = 'ok' then null else 'Motivo de teste' end)
  on conflict (user_id) do update
  set standing = excluded.standing, standing_until = excluded.standing_until, standing_reason = excluded.standing_reason;
$$;

-- Nina owns a public diary; Otto writes in it.
select pg_temp.make_user('e1000000-0000-4000-8000-000000000001', 'nina.m5@example.com', 'ninam5');
select pg_temp.make_user('e1000000-0000-4000-8000-000000000002', 'otto.m5@example.com', 'ottom5');

create temporary table diary (id uuid) on commit drop;
insert into diary
select (public.diary_create(
  'e1000000-0000-4000-8000-000000000001', 'Diário público M5', array['Skunk'], 'public', E'diario publico m5\nskunk'
) ->> 'id')::uuid;

select public.diary_post_message('e1000000-0000-4000-8000-000000000001', (select id from diary), 'Do dono');
select public.diary_post_message('e1000000-0000-4000-8000-000000000002', (select id from diary), 'Do Otto');

create function pg_temp.public_authors()
returns text[]
language sql
as $$
  select coalesce(array_agg(m #>> '{author,nickname}' order by m #>> '{author,nickname}'), '{}')
  from jsonb_array_elements(public.diary_public_messages((select id from diary), null, null, 51) -> 'messages') m;
$$;

create function pg_temp.listed()
returns boolean
language sql
as $$
  select exists (
    select 1 from jsonb_array_elements(public.diary_public_list('', null, null, 101) -> 'diaries') d
    where (d ->> 'id')::uuid = (select id from diary)
  );
$$;

-- Everyone listed.

select ok(pg_temp.listed(), 'a public diary of an active owner in standing ok is listed');
select is(pg_temp.public_authors(), array['ninam5', 'ottom5'], 'with the messages of both authors');
select is(
  jsonb_array_length(public.diary_public_feed_changes((select id from diary), 0, 101) -> 'messages'),
  2,
  'and both in the changes feed'
);

-- An author suspended: their messages leave the public reads.

select pg_temp.set_standing('e1000000-0000-4000-8000-000000000002', 'suspended', now() + interval '7 days');
select is(pg_temp.public_authors(), array['ninam5'], 'a suspended author''s messages are not public');
select is(
  jsonb_array_length(public.diary_public_feed_changes((select id from diary), 0, 101) -> 'messages'),
  1,
  'nor in the changes feed'
);
select is(
  jsonb_array_length(public.diary_list_messages('e1000000-0000-4000-8000-000000000001', (select id from diary), null, null, 51) -> 'messages'),
  2,
  'members still read them'
);

-- An expired suspension counts as ok.

select pg_temp.set_standing('e1000000-0000-4000-8000-000000000002', 'suspended', now() - interval '1 minute');
select is(pg_temp.public_authors(), array['ninam5', 'ottom5'], 'an expired suspension shows them again');

-- A banned author.

select pg_temp.set_standing('e1000000-0000-4000-8000-000000000002', 'banned', null);
select is(pg_temp.public_authors(), array['ninam5'], 'a banned author''s messages are not public');
select pg_temp.set_standing('e1000000-0000-4000-8000-000000000002', 'ok', null);

-- The owner banned: the diary reads as one that never existed.

select pg_temp.set_standing('e1000000-0000-4000-8000-000000000001', 'banned', null);
select ok(not pg_temp.listed(), 'a banned owner''s public diary is not listed');
select throws_ok(
  $$ select public.diary_public_get((select id from diary)) $$,
  'OGA02',
  null,
  'nor found'
);
select throws_ok(
  $$ select public.diary_public_messages((select id from diary), null, null, 51) $$,
  'OGA02',
  null,
  'nor its messages'
);
select throws_ok(
  $$ select public.diary_public_feed_changes((select id from diary), 0, 101) $$,
  'OGA02',
  null,
  'nor its changes'
);
select pg_temp.set_standing('e1000000-0000-4000-8000-000000000001', 'ok', null);

-- The owner deactivated.

update public.account_status set is_active = false where user_id = 'e1000000-0000-4000-8000-000000000001';
select ok(not pg_temp.listed(), 'an inactive owner''s public diary is not listed');
select throws_ok(
  $$ select public.diary_public_get((select id from diary)) $$,
  'OGA02',
  null,
  'nor found'
);
update public.account_status set is_active = true where user_id = 'e1000000-0000-4000-8000-000000000001';
select ok(pg_temp.listed(), 'reactivated, it is listed again');

-- B2: editing needs participate.

delete from public.access_rules where target_id = 'diarios' and action = 'participate';
select throws_ok(
  $$ select public.diary_edit_message(
       'e1000000-0000-4000-8000-000000000002',
       (select id from diary),
       (select m.id from public.diary_messages m where m.author_id = 'e1000000-0000-4000-8000-000000000002'),
       'Editado'
     ) $$,
  'OGA01',
  null,
  'without participate an author cannot edit a diary message'
);
insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values ('diarios', 'participate', 'novato', 'basic');
select is(
  public.diary_edit_message(
    'e1000000-0000-4000-8000-000000000002',
    (select id from diary),
    (select m.id from public.diary_messages m where m.author_id = 'e1000000-0000-4000-8000-000000000002'),
    'Editado'
  ) ->> 'text',
  'Editado',
  'with participate the author edits'
);

create temporary table discussion (id uuid) on commit drop;
insert into discussion
select (public.discussion_create(
  'e1000000-0000-4000-8000-000000000002', 'duvidas', array['pragas'], 'Tripes B2', 'tripes b2', 'Pontinhos.', 'pontinhos.'
) ->> 'id')::uuid;

delete from public.access_rules where target_id = 'discussoes' and action = 'participate';
select throws_ok(
  $$ select public.discussion_edit_message(
       'e1000000-0000-4000-8000-000000000002',
       (select id from discussion),
       (select m.id from public.discussion_messages m where m.discussion_id = (select id from discussion)),
       'Pontinhos brancos.',
       'pontinhos brancos.'
     ) $$,
  'OGA01',
  null,
  'without participate an author cannot edit a discussion message'
);
insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values ('discussoes', 'participate', 'novato', 'basic');

select ok(
  not has_function_privilege('anon', 'public.diary_public_author(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.diary_public_author(uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.diary_public_author(uuid)', 'EXECUTE'),
  'the helper is callable by no API role'
);

select * from finish();

rollback;
