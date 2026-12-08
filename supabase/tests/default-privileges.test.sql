-- Default privileges (security audit): objects postgres creates in public
-- start with no privilege for anon, authenticated or PUBLIC, so a migration
-- that forgets its revoke lines exposes nothing through PostgREST. Runs with
-- `supabase test db` as postgres; everything rolls back.

begin;

select plan(10);

select is(
  (select count(*)::integer
   from pg_default_acl d, aclexplode(d.defaclacl) a
   where d.defaclrole = 'postgres'::regrole
     and d.defaclnamespace = 'public'::regnamespace
     and a.grantee in ('anon'::regrole, 'authenticated'::regrole)),
  0,
  'postgres''s defaults in public grant nothing to anon or authenticated'
);
select is(
  (select count(*)::integer
   from pg_default_acl d, aclexplode(d.defaclacl) a
   where d.defaclrole = 'postgres'::regrole
     and d.defaclnamespace = 0
     and d.defaclobjtype = 'f'
     and a.grantee = 0),
  0,
  'postgres''s global function default grants nothing to PUBLIC'
);

create table public.default_privileges_probe (id integer primary key);
create sequence public.default_privileges_probe_seq;
create function public.default_privileges_probe_fn() returns integer language sql as 'select 1';

select is(
  has_table_privilege('anon', 'public.default_privileges_probe', 'select,insert,update,delete'),
  false,
  'anon gets no privilege on a new table'
);
select is(
  has_table_privilege('authenticated', 'public.default_privileges_probe', 'select,insert,update,delete'),
  false,
  'authenticated gets no privilege on a new table'
);
select is(
  has_sequence_privilege('anon', 'public.default_privileges_probe_seq', 'usage,select,update'),
  false,
  'anon gets no privilege on a new sequence'
);
select is(
  has_sequence_privilege('authenticated', 'public.default_privileges_probe_seq', 'usage,select,update'),
  false,
  'authenticated gets no privilege on a new sequence'
);
select is(
  has_function_privilege('anon', 'public.default_privileges_probe_fn()', 'execute'),
  false,
  'anon cannot execute a new function'
);
select is(
  has_function_privilege('authenticated', 'public.default_privileges_probe_fn()', 'execute'),
  false,
  'authenticated cannot execute a new function, PUBLIC included'
);
select is(
  has_table_privilege('service_role', 'public.default_privileges_probe', 'select'),
  true,
  'service_role keeps its default on a new table'
);
select is(
  has_function_privilege('service_role', 'public.default_privileges_probe_fn()', 'execute'),
  true,
  'service_role keeps its default on a new function'
);

select * from finish();

rollback;
