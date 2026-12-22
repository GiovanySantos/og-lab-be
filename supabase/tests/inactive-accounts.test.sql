-- Erasing accounts deactivated for 24 months (migration 20261223120000,
-- LGPD plan): the deactivation record the status keeps, who is due, the
-- warning that schedules the erasure 30 days later, reactivation that
-- cancels it, and the erasure itself. Everything rolls back. Runs with
-- `supabase test db`.

begin;

select plan(23);

create function pg_temp.make_user(p_id uuid, p_email text, p_active boolean)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, p_active);
$$;

-- Ana and Beto are deactivated; Caio is active; Davi is a deactivated admin.
select pg_temp.make_user('e4000000-0000-4000-8000-000000000001', 'ana.idle@example.com', true);
select pg_temp.make_user('e4000000-0000-4000-8000-000000000002', 'beto.idle@example.com', false);
select pg_temp.make_user('e4000000-0000-4000-8000-000000000003', 'caio.idle@example.com', true);
select pg_temp.make_user('e4000000-0000-4000-8000-000000000004', 'davi.idle@example.com', false);
insert into public.user_roles (user_id, role_id) values
  ('e4000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000001');

-- The record follows the status.
select is(
  (select count(*)::integer from public.account_deactivations where user_id::text like 'e4000000%'),
  2,
  'a deactivated account gets a record when its status is written'
);

update public.account_status set is_active = false where user_id = 'e4000000-0000-4000-8000-000000000001';

select ok(
  (select deactivated_at = now() and warned_at is null from public.account_deactivations
   where user_id = 'e4000000-0000-4000-8000-000000000001'),
  'deactivating an account records since when'
);

update public.account_status set must_change_password = false where user_id = 'e4000000-0000-4000-8000-000000000001';

select is(
  (select count(*)::integer from public.account_deactivations where user_id = 'e4000000-0000-4000-8000-000000000001'),
  1,
  'another change to the status keeps the record'
);

-- Nobody is due before 24 months.
select is(public.account_inactivity_due(10), '[]'::jsonb, 'nobody is due before 24 months');
select is(
  public.account_inactivity_warned('e4000000-0000-4000-8000-000000000001'),
  '{"warned": false}'::jsonb,
  'an account not yet due cannot be warned'
);

update public.account_deactivations
set deactivated_at = now() - interval '24 months' - interval '1 day'
where user_id::text like 'e4000000%';

select is(
  public.account_inactivity_due(10),
  '[{"userId": "e4000000-0000-4000-8000-000000000001", "email": "ana.idle@example.com"},
    {"userId": "e4000000-0000-4000-8000-000000000002", "email": "beto.idle@example.com"}]'::jsonb,
  'the accounts deactivated for 24 months are due, admins left out'
);

select is(
  jsonb_array_length(public.account_inactivity_due(1)),
  1,
  'the limit is kept'
);

select is(public.account_inactivity_due(0), '[]'::jsonb, 'a limit of 0 answers nobody');

-- Warning Ana schedules her erasure 30 days later.
select is(
  public.account_inactivity_warned('e4000000-0000-4000-8000-000000000001'),
  '{"warned": true}'::jsonb,
  'the warning is recorded'
);

select ok(
  (select reason = 'inactive' and erase_after = now() + interval '30 days' from public.account_erasures
   where user_id = 'e4000000-0000-4000-8000-000000000001'),
  'the erasure is scheduled 30 days after the warning'
);

select is(
  public.account_inactivity_warned('e4000000-0000-4000-8000-000000000001'),
  '{"warned": false}'::jsonb,
  'an account is warned once'
);

select is(
  public.account_inactivity_due(10),
  '[{"userId": "e4000000-0000-4000-8000-000000000002", "email": "beto.idle@example.com"}]'::jsonb,
  'a warned account is no longer due'
);

select is(
  public.account_inactivity_warned('e4000000-0000-4000-8000-000000000004'),
  '{"warned": false}'::jsonb,
  'an admin is never warned'
);

select is(
  public.account_inactivity_warned('e4000000-0000-4000-8000-000000000003'),
  '{"warned": false}'::jsonb,
  'an active account is never warned'
);

-- Beto is warned, then reactivated: both the warning and the erasure go.
select is(
  public.account_inactivity_warned('e4000000-0000-4000-8000-000000000002'),
  '{"warned": true}'::jsonb,
  'Beto is warned'
);

update public.account_status set is_active = true where user_id = 'e4000000-0000-4000-8000-000000000002';

select ok(
  not exists (select 1 from public.account_deactivations where user_id = 'e4000000-0000-4000-8000-000000000002')
  and not exists (select 1 from public.account_erasures where user_id = 'e4000000-0000-4000-8000-000000000002'),
  'reactivating cancels the warning and the erasure'
);

-- Deactivated again, the count starts over.
update public.account_status set is_active = false where user_id = 'e4000000-0000-4000-8000-000000000002';

select ok(
  (select deactivated_at = now() and warned_at is null from public.account_deactivations
   where user_id = 'e4000000-0000-4000-8000-000000000002'),
  'deactivating again starts the 24 months over'
);

-- The run erases nobody before the 30 days.
select is(public.account_erasures_run(), 0, 'nobody is erased before 30 days');

update public.account_erasures
set requested_at = requested_at - interval '31 days', erase_after = erase_after - interval '31 days'
where user_id = 'e4000000-0000-4000-8000-000000000001';

-- A schedule whose warning is not 30 days old is not enough.
select is(public.account_erasures_run(), 0, 'the warning itself must be 30 days old');

update public.account_deactivations
set warned_at = warned_at - interval '31 days'
where user_id = 'e4000000-0000-4000-8000-000000000001';

-- An 'inactive' schedule without any warning is never run.
insert into public.account_erasures (user_id, reason, requested_at, erase_after)
values ('e4000000-0000-4000-8000-000000000002', 'inactive', now() - interval '40 days', now() - interval '10 days');

select is(public.account_erasures_run(), 1, 'only the account warned 30 days ago is erased');

select ok(
  not exists (select 1 from auth.users where id = 'e4000000-0000-4000-8000-000000000001'),
  'Ana is erased'
);

select ok(
  exists (select 1 from auth.users where id = 'e4000000-0000-4000-8000-000000000002'),
  'Beto, never warned this time, stays'
);

select ok(
  not has_table_privilege('service_role', 'public.account_deactivations', 'insert,update,delete')
  and has_table_privilege('service_role', 'public.account_deactivations', 'select'),
  'the service role only reads the record'
);

select * from finish();

rollback;
