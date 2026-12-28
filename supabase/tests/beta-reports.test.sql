-- The closed beta's bug reports (20261228203117, contracts/beta/v1): a report
-- with an account and its server-side snapshot, one without an account, the
-- image rules, a retried client id, the export, the purge after 180 days and
-- its job, and an erased account's reports.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(17);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

create function pg_temp.image(p_id uuid, p_user uuid, p_use text, p_state text)
returns void
language sql
as $$
  insert into public.media_images (id, user_id, use, state, content_type, bytes, width, height, expires_at)
  values (p_id, p_user, p_use, p_state, 'image/webp', 100, 10, 10, now() + interval '1 day');
$$;

-- Lia: admin with a session. Rui: member.
select pg_temp.make_user('be000000-0000-4000-8000-000000000001', 'lia.beta@example.com', 'liabeta');
select pg_temp.make_user('be000000-0000-4000-8000-000000000002', 'rui.beta@example.com', 'ruibeta');
insert into public.user_roles (user_id, role_id) values
  ('be000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001');
insert into public.app_sessions (session_id, user_id, remember, started_at, ends_at)
values ('be100000-0000-4000-8000-000000000001', 'be000000-0000-4000-8000-000000000001', true, '2026-12-28 10:00+00', '2027-01-04 10:00+00');

select pg_temp.image('be200000-0000-4000-8000-000000000001', 'be000000-0000-4000-8000-000000000001', 'message', 'pending');
select pg_temp.image('be200000-0000-4000-8000-000000000002', 'be000000-0000-4000-8000-000000000002', 'message', 'pending');
select pg_temp.image('be200000-0000-4000-8000-000000000003', 'be000000-0000-4000-8000-000000000001', 'avatar', 'pending');

create function pg_temp.report(p_user uuid, p_client uuid, p_image uuid)
returns jsonb
language sql
as $$
  select public.beta_report_create(
    p_user,
    case when p_user is null then null else 'be100000-0000-4000-8000-000000000001'::uuid end,
    p_client, 'broken', true, 'Tentei abrir os diários.', p_image, '/diarios/:id',
    '/diarios/:id GET /diaries 503', '{"steps":[]}'::jsonb
  );
$$;

select is(
  pg_temp.report('be000000-0000-4000-8000-000000000001', 'be300000-0000-4000-8000-000000000001', 'be200000-0000-4000-8000-000000000001') ->> 'created',
  'true',
  'a member reports with an image'
);
select is(
  (select account from public.beta_reports where client_id = 'be300000-0000-4000-8000-000000000001'),
  jsonb_build_object('nickname', 'liabeta', 'roles', jsonb_build_array('admin'), 'sessionStartedAt', '2026-12-28T10:00:00+00:00', 'remember', true),
  'the server adds the @apelido, the role names and the session'
);
select is(
  (select state from public.media_images where id = 'be200000-0000-4000-8000-000000000001'),
  'attached',
  'the image is attached'
);
select matches(
  (select reference from public.beta_reports where client_id = 'be300000-0000-4000-8000-000000000001'),
  '^R-[0-9]{4,}$',
  'the reference reads R-0001'
);
select is(
  pg_temp.report('be000000-0000-4000-8000-000000000001', 'be300000-0000-4000-8000-000000000001', 'be200000-0000-4000-8000-000000000002'),
  jsonb_build_object('reference', (select reference from public.beta_reports where client_id = 'be300000-0000-4000-8000-000000000001'), 'created', false),
  'the same client id answers the stored reference'
);
select is(
  (select state from public.media_images where id = 'be200000-0000-4000-8000-000000000002'),
  'pending',
  'and attaches nothing'
);
select is(
  pg_temp.report(null, 'be300000-0000-4000-8000-000000000002', null) ->> 'created',
  'true',
  'a report without an account is kept'
);
select is(
  (select array[user_id::text, account::text] from public.beta_reports where client_id = 'be300000-0000-4000-8000-000000000002'),
  array[null, null]::text[],
  'with no account and no snapshot'
);
select throws_ok(
  $$select pg_temp.report(null, 'be300000-0000-4000-8000-000000000003', 'be200000-0000-4000-8000-000000000002')$$,
  'OGB01', 'a report without an account takes no image',
  'a report without an account takes no image'
);
select throws_ok(
  $$select pg_temp.report('be000000-0000-4000-8000-000000000001', 'be300000-0000-4000-8000-000000000004', 'be200000-0000-4000-8000-000000000002')$$,
  'OGB01', 'the image cannot be attached',
  'nor someone else''s image'
);
select throws_ok(
  $$select pg_temp.report('be000000-0000-4000-8000-000000000001', 'be300000-0000-4000-8000-000000000005', 'be200000-0000-4000-8000-000000000003')$$,
  'OGB01', 'the image cannot be attached',
  'nor a profile photo'
);
select is(
  (select count(*)::integer from public.beta_reports),
  2,
  'the refused reports left nothing'
);

select is(
  public.account_export('be000000-0000-4000-8000-000000000001') #>> '{betaReports,0,text}',
  'Tentei abrir os diários.',
  'the export holds the account''s own reports'
);

-- Retention.
update public.beta_reports set created_at = now() - interval '181 days'
where client_id = 'be300000-0000-4000-8000-000000000001';
select is(public.beta_reports_purge(), 1, 'the purge erases a report past 180 days');
select is(
  (select state from public.media_images where id = 'be200000-0000-4000-8000-000000000001'),
  'deleted',
  'and its image'
);
select is(
  (select schedule || ' ' || command from cron.job where jobname = 'beta-reports-purge'),
  '27 6 * * * select public.beta_reports_purge()',
  'the purge runs every day'
);

-- An erased account takes its reports.
select pg_temp.report('be000000-0000-4000-8000-000000000002', 'be300000-0000-4000-8000-000000000006', null);
delete from auth.users where id = 'be000000-0000-4000-8000-000000000002';
select is(
  (select count(*)::integer from public.beta_reports where client_id = 'be300000-0000-4000-8000-000000000006'),
  0,
  'an erased account''s reports go with it'
);

select * from finish();
rollback;
