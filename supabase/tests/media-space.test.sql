-- The space for images (migration 20261222210000, media v1 reading 8): the
-- space in use, the decision in force with its author, a decision refused
-- when it would leave the uploads paused, the audit row, who may call each
-- function, and an erased admin's decisions kept without a name.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(20);

create function pg_temp.make_user(p_id uuid, p_email text, p_name text, p_active boolean)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (
    p_id,
    p_email,
    jsonb_build_object('provider', 'email') || coalesce(jsonb_build_object('display_name', p_name), '{}'::jsonb),
    now(),
    now(),
    now()
  );
  insert into public.account_status (user_id, is_active) values (p_id, p_active);
$$;

-- Bruno: an admin with a name. Ivo: an admin with none. Nina: a member.
-- Otto: an inactive member.
select pg_temp.make_user('e7000000-0000-4000-8000-000000000001', 'bruno.space@example.com', 'Bruno Lima', true);
select pg_temp.make_user('e7000000-0000-4000-8000-000000000002', 'ivo.space@example.com', null, true);
select pg_temp.make_user('e7000000-0000-4000-8000-000000000003', 'nina.space@example.com', 'Nina', true);
select pg_temp.make_user('e7000000-0000-4000-8000-000000000004', 'otto.space@example.com', 'Otto', false);

insert into public.user_roles (user_id, role_id) values
  ('e7000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('e7000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001');

-- Start from an empty space, whatever the seed planted.
delete from public.media_images;

select is(
  public.media_space_get('e7000000-0000-4000-8000-000000000003'),
  '{"usedBytes": 0, "decision": null}'::jsonb,
  'a member reads an empty space with no decision'
);

-- 3 images, one of them deleted: every row still listed counts.
insert into public.media_images (id, user_id, use, state, content_type, bytes, width, height, expires_at, deleted_at) values
  ('f7000000-0000-4000-8000-000000000001', 'e7000000-0000-4000-8000-000000000003', 'message', 'pending', 'image/jpeg', 5000000, 10, 10, now() + interval '1 day', null),
  ('f7000000-0000-4000-8000-000000000002', 'e7000000-0000-4000-8000-000000000003', 'message', 'deleted', 'image/jpeg', 4000000, 10, 10, now() + interval '1 day', now()),
  ('f7000000-0000-4000-8000-000000000003', 'e7000000-0000-4000-8000-000000000003', 'avatar', 'attached', 'image/png', 1000000, 10, 10, now() + interval '1 day', null);

select is(
  (public.media_space_get('e7000000-0000-4000-8000-000000000003') ->> 'usedBytes')::bigint,
  10000000::bigint,
  'the space in use sums every image the database lists, deleted ones included'
);
select is(
  public.media_space_admin_get('e7000000-0000-4000-8000-000000000001'),
  '{"usedBytes": 10000000, "decision": null}'::jsonb,
  'an admin reads the same space before any decision'
);

select throws_ok(
  $$ select public.media_space_admin_get('e7000000-0000-4000-8000-000000000003') $$,
  'OGA01',
  null,
  'a member who is not an admin cannot read the admins'' view'
);
select throws_ok(
  $$ select public.media_space_get('e7000000-0000-4000-8000-000000000004') $$,
  'OGM01',
  null,
  'an inactive account cannot read the space'
);
select throws_ok(
  $$ select public.media_space_decide('e7000000-0000-4000-8000-000000000003', 2000000000, false, 90) $$,
  'OGA01',
  null,
  'a member who is not an admin cannot decide'
);

-- Decisions.

select is(
  public.media_space_decide('e7000000-0000-4000-8000-000000000001', 5000000000, true, 90) - 'decision',
  '{"usedBytes": 10000000}'::jsonb,
  'an admin decides a ceiling and holds the uploads'
);
select is(
  (public.media_space_admin_get('e7000000-0000-4000-8000-000000000001') -> 'decision') - 'at',
  '{"by": "Bruno Lima", "ceilingBytes": 5000000000, "held": true}'::jsonb,
  'the decision in force names its admin'
);
select matches(
  public.media_space_admin_get('e7000000-0000-4000-8000-000000000001') -> 'decision' ->> 'at',
  '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$',
  'and when it was taken, in UTC with milliseconds'
);
select is(
  public.media_space_get('e7000000-0000-4000-8000-000000000003'),
  '{"usedBytes": 10000000, "decision": {"ceilingBytes": 5000000000, "held": true}}'::jsonb,
  'a member reads the decision without its author'
);
select is(
  (select count(*)::integer from public.access_audit_log
   where action = 'media.space'
     and actor_id = 'e7000000-0000-4000-8000-000000000001'
     and details = '{"ceilingBytes": 5000000000, "held": true}'::jsonb),
  1,
  'the decision is written to the audit log as media.space'
);

-- 1 GB of images against a 1 GB ceiling: 100 %.
update public.media_images set bytes = 5242880 where id = 'f7000000-0000-4000-8000-000000000001';
insert into public.media_images (id, user_id, use, content_type, bytes, width, height, expires_at)
select
  ('f7100000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
  'e7000000-0000-4000-8000-000000000003',
  'message',
  'image/jpeg',
  5242880,
  10,
  10,
  now() + interval '1 day'
from generate_series(1, 190) as n;

select is(
  public.media_space_decide('e7000000-0000-4000-8000-000000000002', 1000000000, false, 90),
  '{"ceilingTooLow": true}'::jsonb,
  'a decision that leaves the space at or over 90 % with no hold is refused'
);
select is(
  (select count(*)::integer from public.media_space_decisions),
  1,
  'and records nothing'
);
select is(
  (select count(*)::integer from public.access_audit_log where action = 'media.space'),
  1,
  'nor an audit row'
);
select is(
  (public.media_space_decide('e7000000-0000-4000-8000-000000000002', 1000000000, true, 90) -> 'decision') - 'at',
  '{"by": "", "ceilingBytes": 1000000000, "held": true}'::jsonb,
  'the same ceiling with the uploads held is recorded, by an admin with no name'
);
select is(
  (public.media_space_decide('e7000000-0000-4000-8000-000000000002', 2000000000, false, 90) -> 'decision') - 'at' - 'by',
  '{"ceilingBytes": 2000000000, "held": false}'::jsonb,
  'a ceiling that releases the uploads is recorded, and the latest is in force'
);

select throws_ok(
  $$ select public.media_space_decide('e7000000-0000-4000-8000-000000000001', 999999999, true, 90) $$,
  '23514',
  null,
  'a ceiling below 1 GB is refused by the table'
);
select throws_ok(
  $$ select public.media_space_decide('e7000000-0000-4000-8000-000000000001', 2000000000, false, 0) $$,
  'OGA06',
  null,
  'a pause threshold outside 1 to 100 is refused'
);

-- An erased admin's decisions stay, without a name.
select public.account_erase('e7000000-0000-4000-8000-000000000001');

select is(
  (select count(*)::integer from public.media_space_decisions where decided_by is null),
  1,
  'an erased admin''s decision is kept without its author'
);

select ok(
  not has_function_privilege('authenticated', 'public.media_space_get(uuid)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.media_space_decide(uuid,bigint,boolean,integer)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.media_space_json(boolean)', 'EXECUTE'),
  'the service role alone calls the backend functions, and nobody the helper'
);

select * from finish();

rollback;
