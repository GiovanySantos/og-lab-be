-- Roles (auth layer spec, decision 4, «Cargos + regra por live»): the system
-- role «admin», with a fixed id the backend names ADMIN_ROLE_ID, and the roles
-- the staff panel creates. A live class with roles is open only to holders of
-- any of them. Only the access functions write these tables.

create table public.roles (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- L5: 1 to 40 characters in NFC, with no character of the Unicode
  -- categories Cc or Cf and no leading or trailing white space. The backend
  -- normalizes to NFC, trims and checks the same before any call. Postgres
  -- regular expressions have no \p{Cf}, so the Cf ranges are listed, from
  -- Unicode 17.0 (Node 22's tables), as \x escapes of their code points.
  constraint roles_name_length check (char_length(name) between 1 and 40),
  constraint roles_name_nfc check (name is nfc normalized),
  constraint roles_name_no_control_or_format check (
    name !~ '[\x1-\x1f\x7f-\x9f\xad\x600-\x605\x61c\x6dd\x70f\x890-\x891\x8e2\x180e\x200b-\x200f\x202a-\x202e\x2060-\x2064\x2066-\x206f\xfeff\xfff9-\xfffb\x110bd\x110cd\x13430-\x1343f\x1bca0-\x1bca3\x1d173-\x1d17a\xe0001\xe0020-\xe007f]'
  ),
  -- The white space JavaScript's trim removes that is not Cc or Cf.
  constraint roles_name_trimmed check (
    name !~ '^[\x20\xa0\x1680\x2000-\x200a\x2028\x2029\x202f\x205f\x3000]'
    and name !~ '[\x20\xa0\x1680\x2000-\x200a\x2028\x2029\x202f\x205f\x3000]$'
  )
);

comment on table public.roles is
  'Roles that decide who may see and join each live class. The system role admin manages them. Written only by the access functions.';

-- Names are unique regardless of case.
create unique index roles_name_lower_key on public.roles (lower(name));

insert into public.roles (id, name, is_system)
values ('00000000-0000-4000-8000-000000000001', 'admin', true);

-- The system role cannot be renamed or deleted, no row can become or stop
-- being a system role, and no other system role can be created. Created
-- after the seed row above, so only this migration inserts one.
create function public.roles_protect_system()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.is_system then
      raise exception 'a system role is created only by its migration'
        using errcode = 'OGA08';
    end if;

    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.is_system then
      raise exception 'the system role cannot be deleted'
        using errcode = 'OGA08';
    end if;

    return old;
  end if;

  if new.is_system is distinct from old.is_system
    or (old.is_system and (new.id is distinct from old.id or new.name is distinct from old.name)) then
    raise exception 'the system role cannot be renamed or changed'
      using errcode = 'OGA08';
  end if;

  return new;
end;
$$;

revoke all on function public.roles_protect_system() from public, anon, authenticated, service_role;

create trigger roles_system_protected
  before insert or update or delete on public.roles
  for each row execute function public.roles_protect_system();

-- Each account's roles. granted_by is the admin who granted it, or null when
-- the operator's first-admin script did; it has no foreign key, so the row
-- outlives the granting account.
create table public.user_roles (
  user_id uuid not null
    references auth.users (id) on delete cascade,
  role_id uuid not null
    references public.roles (id) on delete cascade,
  granted_at timestamptz not null default now(),
  granted_by uuid,
  primary key (user_id, role_id)
);

comment on table public.user_roles is
  'The roles each account holds, read on every request. Written only by the access functions.';

create index user_roles_role_id_idx on public.user_roles (role_id);

alter table public.roles enable row level security;
alter table public.user_roles enable row level security;
revoke all on table public.roles from public, anon, authenticated, service_role;
revoke all on table public.user_roles from public, anon, authenticated, service_role;
grant select on table public.roles to service_role;
grant select on table public.user_roles to service_role;
