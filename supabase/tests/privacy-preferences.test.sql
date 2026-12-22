-- Leaving the activity metrics (migration 20261222170000, LGPD plan): the
-- default, saying no and its erasure, the two writers that skip, saying yes
-- again, the audit rows, the export's key and the privileges. Everything
-- rolls back. Runs with `supabase test db`.

begin;

select plan(16);

create function pg_temp.make_user(p_id uuid, p_email text, p_active boolean)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, p_active);
$$;

-- Bia chooses; Davi keeps the default; Eva is inactive.
select pg_temp.make_user('e5000000-0000-4000-8000-000000000001', 'bia.privacy@example.com', true);
select pg_temp.make_user('e5000000-0000-4000-8000-000000000002', 'davi.privacy@example.com', true);
select pg_temp.make_user('e5000000-0000-4000-8000-000000000003', 'eva.privacy@example.com', false);

select is(
  public.privacy_get('e5000000-0000-4000-8000-000000000001'),
  '{"activityMetrics": true}'::jsonb,
  'an account is counted until it says no'
);

select public.access_my_access_today('e5000000-0000-4000-8000-000000000001');
select public.content_view_record('e5000000-0000-4000-8000-000000000001', 'live_class', 'aula-1', null);
select public.access_my_access_today('e5000000-0000-4000-8000-000000000002');

select is(
  (select count(*)::integer from public.member_activity_days where user_id = 'e5000000-0000-4000-8000-000000000001'),
  1,
  'its day is recorded'
);

select is(
  public.privacy_set_activity_metrics('e5000000-0000-4000-8000-000000000001', false),
  '{"activityMetrics": false}'::jsonb,
  'it says no'
);
select is(
  (select count(*)::integer from public.member_activity_days where user_id = 'e5000000-0000-4000-8000-000000000001'),
  0,
  'which erases its active days'
);
select is(
  (select count(*)::integer from public.content_views where user_id = 'e5000000-0000-4000-8000-000000000001'),
  0,
  'and its views'
);
select is(
  (select count(*)::integer from public.member_activity_days where user_id = 'e5000000-0000-4000-8000-000000000002'),
  1,
  'and nobody else''s'
);
select is(
  (select details from public.access_audit_log
   where action = 'privacy_activity_metrics_changed' and target_user_id = 'e5000000-0000-4000-8000-000000000001'),
  '{"from": true, "to": false}'::jsonb,
  'the choice is in the audit log'
);

select ok(
  (public.access_my_access_today('e5000000-0000-4000-8000-000000000001')) is not null,
  'the access answer still comes'
);
select public.content_view_record('e5000000-0000-4000-8000-000000000001', 'live_class', 'aula-2', null);
select is(
  (select count(*)::integer from public.member_activity_days where user_id = 'e5000000-0000-4000-8000-000000000001')
  + (select count(*)::integer from public.content_views where user_id = 'e5000000-0000-4000-8000-000000000001'),
  0,
  'but nothing more is recorded'
);

select public.privacy_set_activity_metrics('e5000000-0000-4000-8000-000000000001', false);
select is(
  (select count(*)::integer from public.access_audit_log
   where action = 'privacy_activity_metrics_changed' and target_user_id = 'e5000000-0000-4000-8000-000000000001'),
  1,
  'a repeat writes no audit row'
);

select is(
  (public.account_export('e5000000-0000-4000-8000-000000000001') -> 'preferences'),
  '{"activityMetrics": false}'::jsonb,
  'the export carries the choice'
);

select public.privacy_set_activity_metrics('e5000000-0000-4000-8000-000000000001', true);
select public.access_my_access_today('e5000000-0000-4000-8000-000000000001');
select is(
  (select count(*)::integer from public.member_activity_days where user_id = 'e5000000-0000-4000-8000-000000000001'),
  1,
  'saying yes again records from then on'
);

select throws_ok(
  $$ select public.privacy_set_activity_metrics('e5000000-0000-4000-8000-000000000001', null) $$,
  '22004',
  null,
  'the choice is required'
);
select throws_ok(
  $$ select public.privacy_get('e5000000-0000-4000-8000-000000000003') $$,
  'OGP02',
  null,
  'an inactive account cannot read it'
);
select throws_ok(
  $$ select public.privacy_set_activity_metrics('e5000000-0000-4000-8000-000000000003', false) $$,
  'OGP02',
  null,
  'nor change it'
);

select ok(
  has_function_privilege('service_role', 'public.privacy_get(uuid)', 'execute')
  and has_function_privilege('service_role', 'public.privacy_set_activity_metrics(uuid,boolean)', 'execute')
  and not has_function_privilege('service_role', 'public.privacy_records_activity(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.privacy_get(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.privacy_set_activity_metrics(uuid,boolean)', 'execute'),
  'only the service role runs the two routes'' functions'
);

select * from finish();
rollback;
