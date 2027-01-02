-- account_erasure_log (migration 20270102040000): every deleted GoTrue user
-- leaves only its id and when, for 31 days, so a restored backup can erase
-- it again. Everything rolls back. Runs with `supabase test db`.

begin;

select plan(14);

create function pg_temp.make_user(p_id uuid, p_email text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
$$;

select has_table('public', 'account_erasure_log', 'the log exists');
select columns_are('public', 'account_erasure_log', array['user_id', 'erased_at'],
  'the log keeps only the id and when');

select ok(
  not has_table_privilege('service_role', 'public.account_erasure_log', 'select')
    and not has_table_privilege('authenticated', 'public.account_erasure_log', 'select')
    and not has_table_privilege('anon', 'public.account_erasure_log', 'select'),
  'no API role reads the log'
);
select ok(
  not has_function_privilege('service_role', 'public.account_erasure_log_replay()', 'execute')
    and not has_function_privilege('authenticated', 'public.account_erasure_log_replay()', 'execute')
    and not has_function_privilege('service_role', 'public.account_erasure_log_purge()', 'execute'),
  'no API role replays or purges the log'
);
select is(
  (select schedule from cron.job where jobname = 'account-erasure-log-purge'),
  '37 6 * * *',
  'the purge runs daily after privacy_purge'
);

-- Erasing an account logs its id.
select pg_temp.make_user('f7000000-0000-4000-8000-000000000001', 'lia.log@example.com');
select pg_temp.make_user('f7000000-0000-4000-8000-000000000002', 'rui.log@example.com');

select public.account_erase('f7000000-0000-4000-8000-000000000001');

select ok(
  not exists (select 1 from auth.users where id = 'f7000000-0000-4000-8000-000000000001'),
  'the account is erased'
);
select ok(
  exists (
    select 1 from public.account_erasure_log
    where user_id = 'f7000000-0000-4000-8000-000000000001' and erased_at = now()
  ),
  'account_erase logs the id and when'
);

-- A user deleted by any other path is logged too.
delete from auth.users where id = 'f7000000-0000-4000-8000-000000000002';
select ok(
  exists (select 1 from public.account_erasure_log where user_id = 'f7000000-0000-4000-8000-000000000002'),
  'a user deleted directly is logged'
);

-- A restore brings the account back; the replay erases it again.
select pg_temp.make_user('f7000000-0000-4000-8000-000000000001', 'lia.log@example.com');
insert into public.account_erasures (user_id, reason, requested_at, erase_after)
values ('f7000000-0000-4000-8000-000000000001', 'self', now() - interval '1 day', now() + interval '6 days');
select pg_temp.make_user('f7000000-0000-4000-8000-000000000003', 'ana.log@example.com');

select is(public.account_erasure_log_replay(), 1, 'the replay erases the one logged account it finds');
select ok(
  not exists (select 1 from auth.users where id = 'f7000000-0000-4000-8000-000000000001'),
  'the restored account is erased again'
);
select ok(
  exists (select 1 from auth.users where id = 'f7000000-0000-4000-8000-000000000003'),
  'an account the log does not name stays'
);
select is(public.account_erasure_log_replay(), 0, 'a second replay finds nothing');

-- The purge keeps 31 days.
update public.account_erasure_log set erased_at = now() - interval '32 days'
where user_id = 'f7000000-0000-4000-8000-000000000002';

select is(public.account_erasure_log_purge(), 1, 'the purge removes the rows older than 31 days');
select is(
  (select count(*)::integer from public.account_erasure_log
   where user_id in ('f7000000-0000-4000-8000-000000000001', 'f7000000-0000-4000-8000-000000000002')),
  1,
  'the recent row stays'
);

select * from finish();

rollback;
