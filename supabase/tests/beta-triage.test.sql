-- The admins' triage of the closed beta's bug reports (20261228213000,
-- contracts/beta/v1 «Triage»): only an active admin, the counts and views,
-- the full report with its suggestion, linking, dismissing and sending back,
-- saving a problem, the problem's reports, a report's image for the admins,
-- and a problem outliving its reports.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(24);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) values (p_id, p_nickname);
$$;

-- Ana: admin. Rui: member.
select pg_temp.make_user('bf000000-0000-4000-8000-000000000001', 'ana.triage@example.com', 'anatriage');
select pg_temp.make_user('bf000000-0000-4000-8000-000000000002', 'rui.triage@example.com', 'ruitriage');
insert into public.user_roles (user_id, role_id) values
  ('bf000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001');
insert into public.media_images (id, user_id, use, state, content_type, bytes, width, height, expires_at)
values ('bf200000-0000-4000-8000-000000000001', 'bf000000-0000-4000-8000-000000000002', 'message', 'pending', 'image/webp', 100, 10, 10, now() + interval '1 day');

create function pg_temp.report(p_client uuid, p_user uuid, p_image uuid, p_fingerprint text, p_blocked boolean)
returns uuid
language sql
as $$
  select public.beta_report_create(
    p_user, null, p_client, 'broken', p_blocked, 'A foto não foi.', p_image, '/diarios/x1', p_fingerprint,
    '{"appVersion":"1","device":[],"steps":[]}'::jsonb
  );
  select id from public.beta_reports where client_id = p_client;
$$;

create temporary table ids (name text primary key, id uuid) on commit drop;
insert into ids values
  ('first', pg_temp.report('bf300000-0000-4000-8000-000000000001', 'bf000000-0000-4000-8000-000000000002', 'bf200000-0000-4000-8000-000000000001', '/diarios/:id POST /media/images 503', true)),
  ('second', pg_temp.report('bf300000-0000-4000-8000-000000000002', null, null, '/diarios/:id POST /media/images 503', false)),
  ('other', pg_temp.report('bf300000-0000-4000-8000-000000000003', null, null, '/perfil idea', null));

create function pg_temp.id(p_name text) returns uuid language sql as $$ select id from ids where name = p_name $$;

select throws_ok(
  $$ select public.beta_admin_summary('bf000000-0000-4000-8000-000000000002') $$,
  'OGA01', null, 'a member may not read the triage'
);
select is(
  public.beta_admin_summary('bf000000-0000-4000-8000-000000000001'),
  '{"untriaged": 3}'::jsonb,
  'the summary counts the untriaged reports'
);
select throws_ok(
  $$ select public.beta_admin_reports('bf000000-0000-4000-8000-000000000001', 'all') $$,
  'OGA06', null, 'an unknown view is refused'
);
select is(
  jsonb_array_length(public.beta_admin_reports('bf000000-0000-4000-8000-000000000001', 'untriaged') -> 'reports'),
  3,
  'the untriaged view lists the new reports'
);
select is(
  (public.beta_admin_reports('bf000000-0000-4000-8000-000000000001', 'untriaged') -> 'reports' -> 0 ->> 'similarCount')::int
    + (public.beta_admin_reports('bf000000-0000-4000-8000-000000000001', 'untriaged') -> 'reports' -> 1 ->> 'similarCount')::int
    + (public.beta_admin_reports('bf000000-0000-4000-8000-000000000001', 'untriaged') -> 'reports' -> 2 ->> 'similarCount')::int,
  2,
  'each of the two look-alikes counts the other one'
);
select is(
  public.beta_admin_report('bf000000-0000-4000-8000-000000000001', pg_temp.id('first')) -> 'report' ->> 'nickname',
  'ruitriage',
  'the opened report names the author''s @apelido'
);
select ok(
  public.beta_admin_report('bf000000-0000-4000-8000-000000000001', pg_temp.id('first')) -> 'report' ? 'context',
  'the opened report carries the captured context'
);
select throws_ok(
  $$ select public.beta_admin_report('bf000000-0000-4000-8000-000000000001', 'bf900000-0000-4000-8000-000000000009') $$,
  'OGA02', null, 'an unknown report is not found'
);

-- A problem.
select throws_ok(
  $$ select public.beta_admin_save_problem('bf000000-0000-4000-8000-000000000001', null, ' ', 'backend', '', '', '', 'new', '') $$,
  'OGA06', null, 'a problem needs a title'
);
select throws_ok(
  $$ select public.beta_admin_save_problem('bf000000-0000-4000-8000-000000000001', null, 'Envio', 'servidor', '', '', '', 'new', '') $$,
  'OGA06', null, 'a problem needs a known layer'
);
insert into ids values ('problem', (
  public.beta_admin_save_problem(
    'bf000000-0000-4000-8000-000000000001', null, 'Envio de foto fica carregando', 'backend', 'Diários',
    '', '', 'new', ''
  ) -> 'problem' ->> 'id'
)::uuid);
select matches(
  (select reference from public.beta_problems where id = pg_temp.id('problem')),
  '^P-\d{2,}$',
  'a new problem gets its reference'
);
select is(
  public.beta_admin_save_problem(
    'bf000000-0000-4000-8000-000000000001', pg_temp.id('problem'), 'Envio de foto fica carregando', 'backend', 'Diários',
    'Sem nova tentativa depois de um 503.', 'Discussões e Comunidade.', 'investigating', 'og-lab-be PR 97'
  ) -> 'problem' ->> 'status',
  'investigating',
  'an admin saves the problem''s cause and status'
);
select throws_ok(
  $$ select public.beta_admin_save_problem('bf000000-0000-4000-8000-000000000001', 'bf900000-0000-4000-8000-000000000009', 'X', 'front', '', '', '', 'new', '') $$,
  'OGA02', null, 'an unknown problem is not found'
);

-- Linking: the look-alike then suggests the problem.
select is(
  public.beta_admin_triage_report('bf000000-0000-4000-8000-000000000001', pg_temp.id('first'), pg_temp.id('problem'), false) -> 'report' -> 'problem' ->> 'id',
  pg_temp.id('problem')::text,
  'an admin links a report to a problem'
);
select is(
  public.beta_admin_report('bf000000-0000-4000-8000-000000000001', pg_temp.id('second')) -> 'report' -> 'suggestion' ->> 'id',
  pg_temp.id('problem')::text,
  'a look-alike suggests the linked report''s problem'
);
select is(
  public.beta_admin_report('bf000000-0000-4000-8000-000000000001', pg_temp.id('other')) -> 'report' -> 'suggestion',
  'null'::jsonb,
  'a report with no linked look-alike suggests nothing'
);
select throws_ok(
  format($$ select public.beta_admin_triage_report('bf000000-0000-4000-8000-000000000001', %L, %L, true) $$, pg_temp.id('second'), pg_temp.id('problem')),
  'OGA06', null, 'a report is not linked and dismissed at once'
);
select is(
  public.beta_admin_triage_report('bf000000-0000-4000-8000-000000000001', pg_temp.id('other'), null, true) -> 'report' ->> 'dismissed',
  'true',
  'an admin dismisses a report'
);
select is(
  public.beta_admin_reports('bf000000-0000-4000-8000-000000000001', 'untriaged') -> 'counts',
  '{"untriaged": 1, "linked": 1, "dismissed": 1}'::jsonb,
  'the views count each triage'
);
select is(
  public.beta_admin_triage_report('bf000000-0000-4000-8000-000000000001', pg_temp.id('other'), null, false) -> 'report' ->> 'dismissed',
  'false',
  'an admin sends a report back untriaged'
);
select is(
  (public.beta_admin_problem('bf000000-0000-4000-8000-000000000001', pg_temp.id('problem')) -> 'problem' ->> 'blockedCount')::int,
  1,
  'the problem counts its reports that blocked the tester'
);

-- The image of a report: the admins read it, another member does not.
select is(
  public.media_image_readable('bf000000-0000-4000-8000-000000000001', 'bf200000-0000-4000-8000-000000000001'),
  'image/webp',
  'an admin reads a report''s image'
);
select pg_temp.make_user('bf000000-0000-4000-8000-000000000003', 'eva.triage@example.com', 'evatriage');
select is(
  public.media_image_readable('bf000000-0000-4000-8000-000000000003', 'bf200000-0000-4000-8000-000000000001'),
  null,
  'another member does not read a report''s image'
);

-- The problem outlives its reports.
delete from public.beta_reports;
select is(
  (select count(*) from public.beta_problems)::int,
  1,
  'a problem is kept when its reports are erased'
);

select * from finish();
rollback;
