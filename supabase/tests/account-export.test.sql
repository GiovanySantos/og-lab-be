-- The export of one's own data (migration 20261222160000, LGPD plan): what
-- account_export carries, and that it never carries another person's
-- identity or words. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(18);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text, p_active boolean)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, p_active);
  insert into public.profiles (user_id, nickname) values (p_id, p_nickname);
$$;

-- Lia exports; Rui writes beside her and acts on her as staff; Tom is inactive.
select pg_temp.make_user('e4000000-0000-4000-8000-000000000001', 'lia.export@example.com', 'liaexport', true);
select pg_temp.make_user('e4000000-0000-4000-8000-000000000002', 'rui.export@example.com', 'ruiexport', true);
select pg_temp.make_user('e4000000-0000-4000-8000-000000000003', 'tom.export@example.com', 'tomexport', false);

insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
values ('e4100000-0000-4000-8000-000000000001', 'e4000000-0000-4000-8000-000000000001', true, now(), now() + interval '7 days');

create temporary table diary (name text primary key, id uuid) on commit drop;
insert into diary
select 'lia', (public.diary_create(
  'e4000000-0000-4000-8000-000000000001', 'Diário da Lia', array['Skunk', 'Haze'], 'members', E'diario da lia\nskunk haze'
) ->> 'id')::uuid;
insert into diary
select 'rui', (public.diary_create(
  'e4000000-0000-4000-8000-000000000002', 'Diário do Rui', array['Kush'], 'members', E'diario do rui\nkush'
) ->> 'id')::uuid;

create temporary table message (name text primary key, id uuid) on commit drop;
insert into message
select 'lia-in-lia', (public.diary_post_message('e4000000-0000-4000-8000-000000000001', (select id from diary where name = 'lia'), 'Semana 1') ->> 'id')::uuid;
insert into message
select 'lia-in-rui', (public.diary_post_message('e4000000-0000-4000-8000-000000000001', (select id from diary where name = 'rui'), 'Bonita planta') ->> 'id')::uuid;
insert into message
select 'rui-in-lia', (public.diary_post_message('e4000000-0000-4000-8000-000000000002', (select id from diary where name = 'lia'), 'Segredo do Rui') ->> 'id')::uuid;

insert into public.diary_reports (message_id, reporter_id) values
  ((select id from message where name = 'rui-in-lia'), 'e4000000-0000-4000-8000-000000000001'),
  ((select id from message where name = 'lia-in-rui'), 'e4000000-0000-4000-8000-000000000002');

insert into public.xp_events (user_id, source, delta, actor_id, reason) values
  ('e4000000-0000-4000-8000-000000000001', 'admin_adjustment', 10, 'e4000000-0000-4000-8000-000000000002', 'Bônus'),
  ('e4000000-0000-4000-8000-000000000002', 'admin_adjustment', 5, 'e4000000-0000-4000-8000-000000000001', 'Bônus do Rui');

insert into public.access_audit_log (actor_id, action, target_user_id, details) values
  ('e4000000-0000-4000-8000-000000000002', 'account_standing_changed', 'e4000000-0000-4000-8000-000000000001',
   '{"by": "ruiexport"}'),
  ('e4000000-0000-4000-8000-000000000002', 'role_created', null, '{"name": "Outro"}');

insert into public.media_images (id, user_id, use, state, content_type, bytes, width, height, expires_at)
values ('e4300000-0000-4000-8000-000000000001', 'e4000000-0000-4000-8000-000000000001', 'avatar', 'attached',
        'image/webp', 100, 10, 10, now() + interval '1 day');

create temporary table export (value jsonb) on commit drop;
insert into export select public.account_export('e4000000-0000-4000-8000-000000000001');

select is((select value ->> 'format' from export), 'oglab-export/1', 'the export names its format');
select is(
  (select value -> 'account' ->> 'email' from export),
  'lia.export@example.com',
  'it carries the account''s e-mail'
);
select is(
  (select value -> 'account' ->> 'nickname' from export),
  'liaexport',
  'and nickname'
);
select is(
  (select value -> 'diaries' -> 0 -> 'strains' from export),
  '["Skunk", "Haze"]'::jsonb,
  'its diaries, with their strains in order'
);
select is(
  (select jsonb_array_length(value -> 'diaries') from export),
  1,
  'and only its own diaries'
);
select is(
  (select jsonb_agg(m ->> 'body' order by m ->> 'body') from export, jsonb_array_elements(value -> 'diaryMessages') m),
  '["Bonita planta", "Semana 1"]'::jsonb,
  'its own messages, wherever it wrote them'
);
select ok(
  (select value::text not like '%Segredo do Rui%' from export),
  'never another person''s message, even in its own diary'
);
select ok(
  (select value::text not like '%e4000000-0000-4000-8000-000000000002%' from export),
  'never another account''s id'
);
select ok(
  (select value::text not like '%ruiexport%' and value::text not like '%rui.export@%' from export),
  'never another account''s nickname or e-mail'
);
select ok(
  (select value::text not like '%e4100000-0000-4000-8000-000000000001%' from export),
  'never a session id'
);
select is(
  (select jsonb_array_length(value -> 'sessions') from export),
  1,
  'but its sessions, by their dates'
);
select is(
  (select value -> 'reportsFiled' -> 0 ->> 'kind' from export),
  'diary-message',
  'the reports it filed'
);
select is(
  (select jsonb_array_length(value -> 'reportsFiled') from export),
  1,
  'and not the reports others filed about it'
);
select is(
  (select jsonb_agg(e - 'occurredAt' order by e ->> 'source') from export, jsonb_array_elements(value -> 'xpEvents') e),
  '[
    {"source": "admin_adjustment", "delta": 10, "reason": "Bônus"},
    {"source": "diary_created", "delta": 300, "reason": null},
    {"source": "diary_updated", "delta": 100, "reason": null},
    {"source": "reply", "delta": 100, "reason": null}
  ]'::jsonb,
  'its XP events, without who gave them'
);
select is(
  (select jsonb_agg(e ->> 'action' order by e ->> 'action') from export, jsonb_array_elements(value -> 'auditEvents') e),
  '["account_standing_changed"]'::jsonb,
  'the audit events about it, by action and time only'
);
select is(
  (select value -> 'images' -> 0 ->> 'id' from export),
  'e4300000-0000-4000-8000-000000000001',
  'its images, by their metadata'
);

select throws_ok(
  $$ select public.account_export('e4000000-0000-4000-8000-000000000003') $$,
  'OGP02',
  null,
  'an inactive account cannot export'
);

select ok(
  has_function_privilege('service_role', 'public.account_export(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.account_export(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.account_export(uuid)', 'execute'),
  'only the service role runs it'
);

select * from finish();
rollback;
