-- The operator's first-admin grant (auth layer spec, criterion 35; L4, N6).
-- supabase/scripts/grant-first-admin.sql runs exactly
-- `select public.operator_grant_admin(:'email');`, so this calls the same
-- function. Runs with `supabase test db`; everything rolls back.

begin;

select plan(16);

insert into auth.users (id, email, raw_app_meta_data, created_at, updated_at) values
  ('a4000000-0000-4000-8000-000000000001', 'first.pgtap@example.com', '{"display_name":"Primeira Admin"}', now(), now()),
  ('a4000000-0000-4000-8000-000000000002', 'paused.pgtap@example.com', '{"display_name":"Admin Pausada"}', now(), now());

-- An inactive admin with no pending change.
insert into public.account_status (user_id, is_active) values ('a4000000-0000-4000-8000-000000000002', false);
insert into public.user_roles (user_id, role_id) values
  ('a4000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001');

create temporary table audit_start on commit drop as
  select coalesce(max(id), 0) as last_id from public.access_audit_log;

select is(
  public.operator_grant_admin('first.pgtap@example.com'),
  'registered, admin_granted, password_change_armed',
  'the first run registers the account, grants admin and arms the forced change'
);
select is(
  (select count(*)::integer from public.user_roles
   where user_id = 'a4000000-0000-4000-8000-000000000001'
     and role_id = '00000000-0000-4000-8000-000000000001'),
  1,
  'the account holds admin'
);
select is(
  (select row(is_active, must_change_password, temporary_password_expires_at - now())::text
   from public.account_status where user_id = 'a4000000-0000-4000-8000-000000000001'),
  row(true, true, interval '7 days')::text,
  'it is active and must change its password within 7 days'
);
select is(
  (select row(actor_id, action, target_user_id, role_id)::text from public.access_audit_log
   where id > (select last_id from audit_start)),
  row(null::uuid, 'operator_grant_admin', 'a4000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000001'::uuid)::text,
  'it writes one audit row with a null actor'
);

select is(
  public.operator_grant_admin('first.pgtap@example.com'),
  'no change',
  'a second run right after changes nothing'
);
select is(
  (select count(*)::integer from public.user_roles where user_id = 'a4000000-0000-4000-8000-000000000001'),
  1,
  'two runs leave one user_roles row'
);
select is(
  (select count(*)::integer from public.access_audit_log where id > (select last_id from audit_start)),
  1,
  'and one audit row'
);

select throws_ok(
  $$ select public.operator_grant_admin('nobody.pgtap@example.com') $$,
  'OGA02',
  null,
  'an unknown e-mail raises'
);

-- N6: the pending change expired before the first sign-in.
update public.account_status
set temporary_password_expires_at = now() - interval '1 second'
where user_id = 'a4000000-0000-4000-8000-000000000001';

select is(
  public.operator_grant_admin(' FIRST.pgtap@Example.com '),
  'password_change_rearmed',
  'a run after the pending change expired re-arms it, whatever the e-mail''s case'
);
select is(
  (select temporary_password_expires_at - now() from public.account_status
   where user_id = 'a4000000-0000-4000-8000-000000000001'),
  interval '7 days',
  'the expiry is now 7 days ahead'
);
select is(
  (select count(*)::integer from public.access_audit_log where id > (select last_id from audit_start)),
  2,
  'and one more audit row is written'
);

-- An admin who already chose a password gets no change armed.
update public.account_status
set must_change_password = false, temporary_password_expires_at = null
where user_id = 'a4000000-0000-4000-8000-000000000001';

select is(
  public.operator_grant_admin('first.pgtap@example.com'),
  'no change',
  'an admin with no change pending gets none'
);
select is(
  (select must_change_password from public.account_status where user_id = 'a4000000-0000-4000-8000-000000000001'),
  false,
  'the account still has no pending change'
);

select is(
  public.operator_grant_admin('paused.pgtap@example.com'),
  'activated',
  'an inactive admin is activated'
);
select is(
  (select row(is_active, must_change_password)::text from public.account_status
   where user_id = 'a4000000-0000-4000-8000-000000000002'),
  row(true, false)::text,
  'and gets no change armed'
);
select is(
  (select count(*)::integer from public.access_audit_log where id > (select last_id from audit_start)),
  3,
  'each run that changed something wrote exactly one audit row'
);

select * from finish();

rollback;
