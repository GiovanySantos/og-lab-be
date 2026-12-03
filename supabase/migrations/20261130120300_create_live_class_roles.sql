-- The live-class rule (auth layer spec, decision 4): a class with no row here
-- is open to every active account; a class with rows only to holders of any
-- of those roles. The catalogue reads this table embedded in its live_classes
-- call, and a missing embed fails closed (M2).
--
-- role_id restricts deletion: deleting a role a class still names fails, so
-- no path, the Supabase dashboard included, silently opens a restricted
-- class. admin_delete_role removes these rows itself after its own
-- role-guards-live check.

create table public.live_class_roles (
  live_class_id text not null
    references public.live_classes (id) on delete cascade,
  role_id uuid not null
    references public.roles (id) on delete restrict,
  primary key (live_class_id, role_id)
);

comment on table public.live_class_roles is
  'The roles that may see and join each live class; none means open to every active account. Written only by the access functions.';

create index live_class_roles_role_id_idx on public.live_class_roles (role_id);

alter table public.live_class_roles enable row level security;
revoke all on table public.live_class_roles from public, anon, authenticated, service_role;
grant select on table public.live_class_roles to service_role;
