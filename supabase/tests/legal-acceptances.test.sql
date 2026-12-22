-- The acceptance of the terms and the privacy notice (migration
-- 20261222190000, LGPD plan): not accepted at first, accepting with the 18+
-- declaration, a repeat, a new version, the audit row, the refusals, the
-- export's key and the erasure with the account. Everything rolls back. Runs
-- with `supabase test db`.

begin;

select plan(12);

create function pg_temp.make_user(p_id uuid, p_email text, p_active boolean)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, p_active);
$$;

-- Bia accepts; Eva is inactive.
select pg_temp.make_user('e6000000-0000-4000-8000-000000000001', 'bia.legal@example.com', true);
select pg_temp.make_user('e6000000-0000-4000-8000-000000000003', 'eva.legal@example.com', false);

select is(
  public.legal_get('e6000000-0000-4000-8000-000000000001', '2026-12-22', '2026-12-22'),
  '{"accepted": false}'::jsonb,
  'nobody has accepted at first'
);

select is(
  public.legal_accept('e6000000-0000-4000-8000-000000000001', '2026-12-22', '2026-12-22'),
  '{"accepted": true}'::jsonb,
  'a member accepts'
);
select is(
  public.legal_get('e6000000-0000-4000-8000-000000000001', '2026-12-22', '2026-12-22'),
  '{"accepted": true}'::jsonb,
  'and reads it accepted'
);
select is(
  (select adult from public.legal_acceptances where user_id = 'e6000000-0000-4000-8000-000000000001'),
  true,
  'with the 18+ declaration'
);
select is(
  (select details from public.access_audit_log
   where action = 'legal_accepted' and target_user_id = 'e6000000-0000-4000-8000-000000000001'),
  '{"termsVersion": "2026-12-22", "privacyVersion": "2026-12-22"}'::jsonb,
  'the acceptance is in the audit log'
);

select public.legal_accept('e6000000-0000-4000-8000-000000000001', '2026-12-22', '2026-12-22');
select is(
  (select count(*)::integer from public.access_audit_log
   where action = 'legal_accepted' and target_user_id = 'e6000000-0000-4000-8000-000000000001'),
  1,
  'a repeat changes nothing'
);

select is(
  public.legal_get('e6000000-0000-4000-8000-000000000001', '2027-01-10', '2026-12-22'),
  '{"accepted": false}'::jsonb,
  'a new version of the terms asks again'
);

select throws_ok(
  $$ select public.legal_accept('e6000000-0000-4000-8000-000000000001', 'v2', '2026-12-22') $$,
  '23514',
  null,
  'a version that is not a date is refused'
);
select throws_ok(
  $$ select public.legal_accept('e6000000-0000-4000-8000-000000000003', '2026-12-22', '2026-12-22') $$,
  'OGP02',
  null,
  'an inactive account cannot accept'
);
select throws_ok(
  $$ insert into public.legal_acceptances (user_id, terms_version, privacy_version, adult)
     values ('e6000000-0000-4000-8000-000000000001', '2027-02-01', '2027-02-01', false) $$,
  '23514',
  null,
  'an acceptance without the 18+ declaration is refused'
);

select is(
  (public.account_export('e6000000-0000-4000-8000-000000000001') -> 'legalAcceptances' -> 0) - 'acceptedAt',
  '{"termsVersion": "2026-12-22", "privacyVersion": "2026-12-22", "adult": true}'::jsonb,
  'the export carries the acceptances'
);

delete from auth.users where id = 'e6000000-0000-4000-8000-000000000001';
select is(
  (select count(*)::integer from public.legal_acceptances where user_id = 'e6000000-0000-4000-8000-000000000001'),
  0,
  'the acceptances go with the account'
);

select * from finish();
rollback;
