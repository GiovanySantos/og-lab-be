-- Default privileges (security audit). Supabase's defaults grant anon and
-- authenticated every privilege on the future tables, functions and
-- sequences that postgres and supabase_admin create in public, and Postgres
-- grants EXECUTE on every new function to PUBLIC. Each migration so far
-- revoked those grants by hand right after creating an object; one that
-- forgot would expose its object to the browser's keys through PostgREST.
--
-- From here on, objects postgres creates in public start with no privilege
-- for anon, authenticated or PUBLIC; service_role keeps its default, and
-- migrations still revoke and grant explicitly (src/__tests__/migrations.test.ts
-- pins those lines). The function grant to PUBLIC is a global default, not a
-- per-schema one, so it is revoked without "in schema".
--
-- supabase_admin's defaults stay: the migration role (postgres) is not a
-- member of supabase_admin and may not alter them, and only Supabase's own
-- tooling creates objects as supabase_admin. docs/infra.md records this.
-- Existing objects are unchanged.

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated;
alter default privileges for role postgres
  revoke execute on functions from public;
