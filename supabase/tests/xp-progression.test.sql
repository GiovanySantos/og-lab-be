-- XP progression (20261223180000): the thresholds times 20, the XP each
-- action earns in its own transaction, the daily and once-only limits, nothing
-- for one's own content as a reply, nothing taken away on a delete, the
-- positive-only admin adjustment, and the grants. Everything rolls back. Runs
-- with `supabase test db`.

begin;

select plan(33);

-- The limits must not depend on the session's time zone.
set local timezone = 'UTC';

create function pg_temp.outcome(p_sql text)
returns text
language plpgsql
as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) values (p_id, p_nickname);
$$;

create function pg_temp.xp(p_user uuid)
returns integer
language sql
as $$
  select coalesce((select xp from public.account_access where user_id = p_user), 0);
$$;

create function pg_temp.events(p_user uuid, p_source text)
returns integer
language sql
as $$
  select count(*)::integer from public.xp_events where user_id = p_user and source = p_source;
$$;

-- The start of today in America/Sao_Paulo, for events written as if earlier today.
create function pg_temp.today()
returns timestamptz
language sql
as $$
  select date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
$$;

-- Ada: admin. Nina, Otto, Pia and Lia: Novato members. Rui and Tito: partners.
select pg_temp.make_user('e9000000-0000-4000-8000-000000000001', 'ada.xp@example.com', 'ada');
select pg_temp.make_user('e9000000-0000-4000-8000-000000000002', 'nina.xp@example.com', 'ninaxp');
select pg_temp.make_user('e9000000-0000-4000-8000-000000000003', 'otto.xp@example.com', 'ottoxp');
select pg_temp.make_user('e9000000-0000-4000-8000-000000000004', 'pia.xp@example.com', 'piaxp');
select pg_temp.make_user('e9000000-0000-4000-8000-000000000005', 'rui.xp@example.com', 'ruixp');
select pg_temp.make_user('e9000000-0000-4000-8000-000000000006', 'lia.xp@example.com', 'liaxp');
select pg_temp.make_user('e9000000-0000-4000-8000-000000000007', 'tito.xp@example.com', 'titoxp');

insert into public.user_roles (user_id, role_id) values
  ('e9000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001');

-- The scale.

select is(
  (select array_agg(min_xp order by rank) from public.access_levels),
  array[0, 2000, 6000, 14000, 30000, 60000],
  'the thresholds are the seeded ones times 20'
);

-- The house rules: 500 once per account, ever.

select public.home_publish_rules('e9000000-0000-4000-8000-000000000001', 'Regras da casa, teste de XP.',
  (select coalesce(max(version), 0) from public.home_rules_versions));
select public.home_accept_rules('e9000000-0000-4000-8000-000000000002', (select max(version) from public.home_rules_versions));

select is(pg_temp.xp('e9000000-0000-4000-8000-000000000002'), 500, 'accepting the rules earns 500');

select public.home_publish_rules('e9000000-0000-4000-8000-000000000001', 'Regras da casa, versão nova.',
  (select max(version) from public.home_rules_versions));
select public.home_accept_rules('e9000000-0000-4000-8000-000000000002', (select max(version) from public.home_rules_versions));

select is(pg_temp.xp('e9000000-0000-4000-8000-000000000002'), 500, 'accepting a new version of the rules earns nothing more');
select is(pg_temp.events('e9000000-0000-4000-8000-000000000001', 'rules_accepted'), 1, 'the admin who publishes is counted once too');

-- Diaries: 300 for the first a day, 100 for each of three posts a day in one's own.

create temporary table diaries_made (name text, id uuid);
insert into diaries_made
select 'first', (public.diary_create('e9000000-0000-4000-8000-000000000002', 'Primeiro', array['Skunk'], 'members', 'primeiro') ->> 'id')::uuid;
insert into diaries_made
select 'second', (public.diary_create('e9000000-0000-4000-8000-000000000002', 'Segundo', array['Skunk'], 'members', 'segundo') ->> 'id')::uuid;

select isnt((select id from diaries_made where name = 'first'), null, 'the diary was created');
select is(pg_temp.xp('e9000000-0000-4000-8000-000000000002'), 800, 'the first diary of the day earns 300, the second nothing');

select public.diary_send_message('e9000000-0000-4000-8000-000000000002', (select id from diaries_made where name = 'first'), 'Semana ' || n, null)
from generate_series(1, 4) as n;

select is(pg_temp.events('e9000000-0000-4000-8000-000000000002', 'diary_updated'), 3, 'three posts a day in one''s own diary count');
select is(pg_temp.xp('e9000000-0000-4000-8000-000000000002'), 1100, 'each earns 100');
select is(pg_temp.events('e9000000-0000-4000-8000-000000000002', 'reply'), 0, 'a post in one''s own diary is no reply');

-- Replies: 100 in another person's diary or discussion, a minute apart, five a day.

insert into public.media_images (id, user_id, use, content_type, bytes, width, height, expires_at)
values ('e9200000-0000-4000-8000-000000000001', 'e9000000-0000-4000-8000-000000000003', 'message', 'image/jpeg', 100, 1536, 2048, now() + interval '1 day');
select public.diary_send_message('e9000000-0000-4000-8000-000000000003', (select id from diaries_made where name = 'first'), '', 'e9200000-0000-4000-8000-000000000001');
select is(pg_temp.xp('e9000000-0000-4000-8000-000000000003'), 100, 'a reply in another person''s diary earns 100, an image alone included');

select public.diary_send_message('e9000000-0000-4000-8000-000000000003', (select id from diaries_made where name = 'first'), 'E a rega?', null);
select is(pg_temp.xp('e9000000-0000-4000-8000-000000000003'), 100, 'a second reply within a minute earns nothing');

insert into public.xp_events (user_id, source, delta, occurred_at)
select 'e9000000-0000-4000-8000-000000000004', 'reply', 100, pg_temp.today() from generate_series(1, 5);
insert into public.account_access (user_id, xp) values ('e9000000-0000-4000-8000-000000000004', 500);

select public.diary_send_message('e9000000-0000-4000-8000-000000000004', (select id from diaries_made where name = 'first'), 'Sexta resposta.', null);
select is(pg_temp.xp('e9000000-0000-4000-8000-000000000004'), 500, 'a sixth reply in a day earns nothing');

-- Discussions: 200 for each of two a day; the opening message is no reply.

create temporary table discussions_made (name text, id uuid);
insert into discussions_made
select 'otto', (public.discussion_create('e9000000-0000-4000-8000-000000000003', 'duvidas', array['pragas'], 'Ácaro?', 'acaro', 'Manchas nas folhas.', 'manchas nas folhas') ->> 'id')::uuid;
select public.discussion_create('e9000000-0000-4000-8000-000000000003', 'duvidas', array['pragas'], 'Ácaro de novo?', 'acaro de novo', 'Mais manchas.', 'mais manchas');
select public.discussion_create('e9000000-0000-4000-8000-000000000003', 'duvidas', array['pragas'], 'Ácaro pela terceira vez?', 'acaro pela terceira vez', 'Ainda.', 'ainda');

select isnt((select id from discussions_made where name = 'otto'), null, 'the discussion was created');
select is(pg_temp.events('e9000000-0000-4000-8000-000000000003', 'discussion_opened'), 2, 'two discussions a day count');
select is(pg_temp.xp('e9000000-0000-4000-8000-000000000003'), 500, 'each earns 200, and its opening message no reply');

select public.discussion_post_message('e9000000-0000-4000-8000-000000000002', (select id from discussions_made where name = 'otto'), 'Parece ácaro, sim.');
select is(pg_temp.events('e9000000-0000-4000-8000-000000000002', 'reply'), 1, 'a reply in another person''s discussion counts');
select is(pg_temp.xp('e9000000-0000-4000-8000-000000000002'), 1200, 'and earns 100');

select public.discussion_post_message('e9000000-0000-4000-8000-000000000003', (select id from discussions_made where name = 'otto'), 'Obrigado!');
select is(pg_temp.events('e9000000-0000-4000-8000-000000000003', 'reply'), 1, 'a post in one''s own discussion is no reply');

-- Nothing is taken away.

delete from public.diary_messages where diary_id = (select id from diaries_made where name = 'first');
delete from public.diaries where owner_id = 'e9000000-0000-4000-8000-000000000002';

select is(pg_temp.xp('e9000000-0000-4000-8000-000000000002'), 1200, 'deleting diaries and their messages keeps the XP');
select is(pg_temp.xp('e9000000-0000-4000-8000-000000000003'), 500, 'and keeps the XP of the replies in them');

-- The day starts at midnight in America/Sao_Paulo, and a reply a minute later counts.

insert into public.xp_events (user_id, source, delta, occurred_at)
values ('e9000000-0000-4000-8000-000000000003', 'diary_created', 300, pg_temp.today() - interval '1 second');
select public.diary_create('e9000000-0000-4000-8000-000000000003', 'Do Otto', array['Skunk'], 'members', 'do otto');
select is(pg_temp.xp('e9000000-0000-4000-8000-000000000003'), 800, 'a diary created before midnight does not count against today''s');

insert into public.xp_events (user_id, source, delta, occurred_at)
values ('e9000000-0000-4000-8000-000000000006', 'reply', 100, now() - interval '61 seconds');
select public.discussion_post_message('e9000000-0000-4000-8000-000000000006', (select id from discussions_made where name = 'otto'), 'Pode ser ácaro.');
select is(pg_temp.xp('e9000000-0000-4000-8000-000000000006'), 100, 'a reply 61 seconds after the last one earns 100');

-- A frozen progression earns XP and does not promote.

update public.account_access set progression_frozen = true, xp = 1950 where user_id = 'e9000000-0000-4000-8000-000000000006';
select public.diary_create('e9000000-0000-4000-8000-000000000006', 'Da Lia', array['Skunk'], 'members', 'da lia');
select is(pg_temp.xp('e9000000-0000-4000-8000-000000000006'), 2250, 'a frozen account still earns XP');
select is((select level_id from public.account_access where user_id = 'e9000000-0000-4000-8000-000000000006'), 'novato', 'and keeps its level');

-- A partner space approved: 1000 once per account, ever.

insert into public.partner_spaces (id, section_id, owner_id, review_state, submitted_at)
values ('e9100000-0000-4000-8000-000000000001', 'oficiais', 'e9000000-0000-4000-8000-000000000005', 'pending', now());
update public.partner_spaces set review_state = 'approved', published_at = now() where id = 'e9100000-0000-4000-8000-000000000001';
update public.partner_spaces set review_state = 'pending' where id = 'e9100000-0000-4000-8000-000000000001';
update public.partner_spaces set review_state = 'approved' where id = 'e9100000-0000-4000-8000-000000000001';

select is(pg_temp.xp('e9000000-0000-4000-8000-000000000005'), 1000, 'an approved space earns 1000 once, not on a second approval');

-- Discarding a draft of a published space returns it to approved, with no decision: no XP.

insert into public.partner_spaces (id, section_id, owner_id, review_state, submitted_at, published_at)
values ('e9100000-0000-4000-8000-000000000002', 'oficiais', 'e9000000-0000-4000-8000-000000000007', 'approved', now(), now());
update public.partner_spaces set review_state = 'editing' where id = 'e9100000-0000-4000-8000-000000000002';
update public.partner_spaces set review_state = 'approved' where id = 'e9100000-0000-4000-8000-000000000002';

select is(pg_temp.xp('e9000000-0000-4000-8000-000000000007'), 0, 'discarding a draft earns nothing');

-- The admin's adjustment only adds, and XP promotes.

select is(
  pg_temp.outcome($$ select public.admin_adjust_account_xp('e9000000-0000-4000-8000-000000000001', 'e9000000-0000-4000-8000-000000000005', -1, 'Correção.') $$),
  'OGA06',
  'a negative adjustment is refused'
);
select is(pg_temp.xp('e9000000-0000-4000-8000-000000000005'), 1000, 'and takes nothing');

select is(
  public.admin_adjust_account_xp('e9000000-0000-4000-8000-000000000001', 'e9000000-0000-4000-8000-000000000005', 1000, 'Bônus.')
    -> 'accountAccess' ->> 'levelId',
  'aluno',
  '2000 XP reaches Aluno'
);

-- Grants: the award and its triggers are the database's own.

select is(has_function_privilege('service_role', 'public.xp_award(uuid, text, integer)', 'execute'), false, 'the API cannot award XP directly');
select is(has_function_privilege('anon', 'public.xp_award(uuid, text, integer)', 'execute'), false, 'nor can anon');
select is(
  (select array_agg(event_object_table || ' ' || event_manipulation order by event_object_table)
   from information_schema.triggers where action_statement like '%xp\_on\_%'),
  array[
    'diaries INSERT',
    'diary_messages INSERT',
    'discussion_messages INSERT',
    'discussions INSERT',
    'home_rules_acceptances INSERT',
    'partner_spaces UPDATE'
  ],
  'six tables award XP, on an insert or the approval alone, never on a delete'
);

select columns_are(
  'public', 'xp_events',
  array['id', 'user_id', 'source', 'delta', 'actor_id', 'reason', 'occurred_at'],
  'the XP history keeps no id of what earned the XP'
);

select * from finish();
rollback;
