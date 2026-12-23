-- The images' removal backlog (20261222150000): an erased account's images
-- deleted from the moment the account goes, and the counts «Saúde» reads.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(7);

insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at) values
  ('c2000000-0000-4000-8000-000000000001', 'lia.cleanup@example.com', '{"provider":"email"}'::jsonb, now(), now(), now()),
  ('c2000000-0000-4000-8000-000000000002', 'teo.cleanup@example.com', '{"provider":"email"}'::jsonb, now(), now(), now());

insert into public.media_images (id, user_id, use, state, content_type, bytes, width, height, expires_at, deleted_at) values
  -- Lia's: attached, pending, and deleted earlier.
  ('d2000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000001', 'avatar', 'attached', 'image/webp', 100, 10, 10, now() + interval '1 hour', null),
  ('d2000000-0000-4000-8000-000000000002', 'c2000000-0000-4000-8000-000000000001', 'message', 'pending', 'image/jpeg', 100, 10, 10, now() + interval '1 hour', null),
  ('d2000000-0000-4000-8000-000000000003', 'c2000000-0000-4000-8000-000000000001', 'message', 'deleted', 'image/jpeg', 100, 10, 10, now(), now() - interval '1 day'),
  -- Teo's: deleted three hours ago, deleted a minute ago, pending two hours past expiry, pending just past expiry.
  ('d2000000-0000-4000-8000-000000000004', 'c2000000-0000-4000-8000-000000000002', 'message', 'deleted', 'image/png', 100, 10, 10, now(), now() - interval '3 hours'),
  ('d2000000-0000-4000-8000-000000000005', 'c2000000-0000-4000-8000-000000000002', 'message', 'deleted', 'image/png', 100, 10, 10, now(), now() - interval '1 minute'),
  ('d2000000-0000-4000-8000-000000000006', 'c2000000-0000-4000-8000-000000000002', 'message', 'pending', 'image/png', 100, 10, 10, now() - interval '2 hours', null),
  ('d2000000-0000-4000-8000-000000000007', 'c2000000-0000-4000-8000-000000000002', 'message', 'pending', 'image/png', 100, 10, 10, now() - interval '10 minutes', null);

select is(
  public.media_cleanup_counts() - 'awaitingRemoval' - 'expiredPending',
  '{}'::jsonb,
  'the counts carry the two names alone'
);
select is(
  public.media_cleanup_counts(),
  '{"awaitingRemoval":2,"expiredPending":1}'::jsonb,
  'counts the deleted images still stored after two hours and the pending ones an hour past expiry'
);

delete from auth.users where id = 'c2000000-0000-4000-8000-000000000001';

select is(
  (select count(*)::integer from public.media_images where user_id is null and state = 'deleted' and deleted_at > now() - interval '1 minute'),
  2,
  'erasing an account deletes its attached and pending images now'
);
select is(
  (select deleted_at from public.media_images where id = 'd2000000-0000-4000-8000-000000000003'),
  now() - interval '1 day',
  'and keeps the moment of an image deleted earlier'
);
select is(
  public.media_cleanup_counts(),
  '{"awaitingRemoval":2,"expiredPending":1}'::jsonb,
  'so a just-erased account is not counted as late'
);

-- Privileges.

select ok(
  has_function_privilege('service_role', 'public.media_cleanup_counts()', 'execute')
    and not has_function_privilege('authenticated', 'public.media_cleanup_counts()', 'execute')
    and not has_function_privilege('anon', 'public.media_cleanup_counts()', 'execute'),
  'only the service role reads the counts'
);
select ok(
  not has_function_privilege('service_role', 'public.media_images_forget_owner()', 'execute')
    and not has_function_privilege('authenticated', 'public.media_images_forget_owner()', 'execute'),
  'nobody calls the trigger function'
);

select * from finish();

rollback;
