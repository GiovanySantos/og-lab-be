-- Access by area (og-lab-fe decision "Roles, plans and access by area",
-- 2026-12-08; contract contracts/access/v1). The catalogue is fixed here, by
-- migration, never edited from a screen: the levels and plans, the areas and
-- pages with their actions, and the rules «Acesso» edits. The six functions
-- are seeded as ordinary roles with fixed ids. Only the access functions
-- write these tables.

-- Levels: one per account, ordered by rank; min_xp is the XP progression
-- needs to reach it, 0 for the first.
create table public.access_levels (
  id text primary key
    constraint access_levels_id_slug check (id ~ '^[a-z]+(-[a-z]+)*$'),
  name text not null
    constraint access_levels_name_length check (char_length(name) between 1 and 40),
  rank smallint not null unique
    constraint access_levels_rank_positive check (rank >= 1),
  min_xp integer not null
    constraint access_levels_min_xp_range check (min_xp between 0 and 10000000),
  constraint access_levels_first_from_zero check (rank <> 1 or min_xp = 0)
);

comment on table public.access_levels is
  'The progression levels, Novato to Breeder, and the XP each needs. Written only by the access functions.';

insert into public.access_levels (id, name, rank, min_xp) values
  ('novato', 'Novato', 1, 0),
  ('aluno', 'Aluno', 2, 100),
  ('grower', 'Grower', 3, 300),
  ('crosser', 'Crosser', 4, 700),
  ('polen-chucker', 'Pólen Chucker', 5, 1500),
  ('breeder', 'Breeder', 6, 3000);

-- Plans: one per account, ordered by rank.
create table public.access_plans (
  id text primary key
    constraint access_plans_id_slug check (id ~ '^[a-z]+(-[a-z]+)*$'),
  name text not null
    constraint access_plans_name_length check (char_length(name) between 1 and 40),
  rank smallint not null unique
    constraint access_plans_rank_positive check (rank >= 1)
);

comment on table public.access_plans is
  'The subscription plans, básico to avançado. Written only by migrations.';

insert into public.access_plans (id, name, rank) values
  ('basic', 'Básico', 1),
  ('intermediate', 'Médio', 2),
  ('advanced', 'Avançado', 3);

-- Areas and pages, in menu order (position), each with the actions it has.
create table public.access_areas (
  id text primary key
    constraint access_areas_id_slug check (id ~ '^[a-z]+(-[a-z]+)*$'),
  name text not null
    constraint access_areas_name_length check (char_length(name) between 1 and 40),
  position smallint not null unique,
  actions text[] not null
    constraint access_areas_actions_known check (
      cardinality(actions) > 0
      and actions <@ array['view', 'participate', 'create-content', 'create-space', 'moderate']
    )
);

comment on table public.access_areas is
  'The app''s areas and the actions each has. Written only by migrations.';

insert into public.access_areas (id, name, position, actions) values
  ('inicio', 'Início', 1, array['view']),
  ('academia', 'Academia OG', 2, array['view', 'create-content', 'moderate']),
  ('discussoes', 'Discussões', 3, array['view', 'participate', 'moderate']),
  ('diarios', 'Diários', 4, array['view', 'participate', 'moderate']),
  ('comunidade', 'Comunidade', 5, array['view', 'participate', 'moderate']),
  ('biblioteca', 'Biblioteca', 6, array['view']),
  ('parceiros', 'Parceiros', 7, array['view', 'create-space', 'moderate']);

-- A page outside every area has the gate public, signed-in or admin and the
-- single action view; a page in an area follows the rules, with a subset of
-- its area's actions.
create table public.access_pages (
  id text primary key
    constraint access_pages_id_form check (id ~ '^[a-z]+(-[a-z]+)*(\.[a-z]+(-[a-z]+)*)?$' and char_length(id) <= 80),
  area_id text
    references public.access_areas (id),
  name text not null
    constraint access_pages_name_length check (char_length(name) between 1 and 40),
  gate text not null
    constraint access_pages_gate_known check (gate in ('public', 'signed-in', 'admin', 'rules')),
  position smallint not null unique,
  actions text[] not null
    constraint access_pages_actions_known check (
      cardinality(actions) > 0
      and actions <@ array['view', 'participate', 'create-content', 'create-space', 'moderate']
    ),
  constraint access_pages_gate_fits_area check ((area_id is null) = (gate <> 'rules')),
  constraint access_pages_outside_view_only check (gate = 'rules' or actions = array['view']),
  constraint access_pages_id_in_area check (area_id is null or id = area_id or id like area_id || '.%')
);

comment on table public.access_pages is
  'The app''s pages, their gate and the actions each has. Written only by migrations.';

insert into public.access_pages (id, area_id, name, gate, position, actions) values
  ('entrar', null, 'Entrar', 'public', 1, array['view']),
  ('trocar-senha', null, 'Trocar senha', 'signed-in', 2, array['view']),
  ('gestao', null, 'Gestão', 'admin', 3, array['view']),
  ('inicio', 'inicio', 'Início', 'rules', 4, array['view']),
  ('academia', 'academia', 'Academia OG', 'rules', 5, array['view', 'create-content', 'moderate']),
  ('academia.aula-ao-vivo', 'academia', 'Aula ao vivo', 'rules', 6, array['view']),
  ('discussoes', 'discussoes', 'Discussões', 'rules', 7, array['view', 'participate', 'moderate']),
  ('diarios', 'diarios', 'Diários', 'rules', 8, array['view', 'participate', 'moderate']),
  ('comunidade', 'comunidade', 'Comunidade', 'rules', 9, array['view', 'participate', 'moderate']),
  ('biblioteca', 'biblioteca', 'Biblioteca', 'rules', 10, array['view']),
  ('parceiros', 'parceiros', 'Parceiros', 'rules', 11, array['view', 'moderate']),
  ('parceiros.oficiais', 'parceiros', 'Parceiros OG Lab', 'rules', 12, array['view', 'create-space']),
  ('parceiros.empreendedores', 'parceiros', 'Empreendedores', 'rules', 13, array['view', 'create-space']),
  ('parceiros.criadores', 'parceiros', 'Criadores de conteúdo', 'rules', 14, array['view', 'create-space']);

-- The six functions: ordinary roles (not system roles), renamed in «Cargos»
-- like any role. A role with one of these names under another id makes this
-- migration fail, on purpose: the operator renames it first.
insert into public.roles (id, name, is_system) values
  ('00000000-0000-4000-8000-000000000301', 'Mestre', false),
  ('00000000-0000-4000-8000-000000000302', 'Moderador', false),
  ('00000000-0000-4000-8000-000000000303', 'COOP', false),
  ('00000000-0000-4000-8000-000000000304', 'Parceiro OG Lab', false),
  ('00000000-0000-4000-8000-000000000305', 'Empreendedor', false),
  ('00000000-0000-4000-8000-000000000306', 'Criador de conteúdo', false);

-- A rule for one target (an area, or a page whose gate is rules) and one
-- action: a minimum level and plan, both or neither, and the functions in
-- access_rule_roles. The target is checked by the access functions, the only
-- writers, since it names a row of either catalogue table.
create table public.access_rules (
  target_id text not null,
  action text not null
    constraint access_rules_action_known check (
      action in ('view', 'participate', 'create-content', 'create-space', 'moderate')
    ),
  min_level_id text
    references public.access_levels (id),
  min_plan_id text
    references public.access_plans (id),
  updated_at timestamptz not null default now(),
  primary key (target_id, action),
  constraint access_rules_level_and_plan_together check ((min_level_id is null) = (min_plan_id is null))
);

comment on table public.access_rules is
  'Who may take each action on each area or page: a minimum level and plan, and the functions in access_rule_roles. Written only by the access functions.';

-- Deleting a role removes it from every rule; a rule left allowing no one is
-- then removed by the trigger below, so its page follows its area again.
create table public.access_rule_roles (
  target_id text not null,
  action text not null,
  role_id uuid not null
    references public.roles (id) on delete cascade,
  primary key (target_id, action, role_id),
  foreign key (target_id, action)
    references public.access_rules (target_id, action) on delete cascade
);

comment on table public.access_rule_roles is
  'The functions that also allow a rule''s action, whatever the level and plan. Written only by the access functions.';

create index access_rule_roles_role_id_idx on public.access_rule_roles (role_id);

create function public.access_rules_drop_empty()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  delete from public.access_rules r
  where r.target_id = old.target_id
    and r.action = old.action
    and r.min_level_id is null
    and not exists (
      select 1 from public.access_rule_roles x
      where x.target_id = r.target_id and x.action = r.action
    );

  return old;
end;
$$;

revoke all on function public.access_rules_drop_empty() from public, anon, authenticated, service_role;

create trigger access_rule_roles_drop_empty_rule
  after delete on public.access_rule_roles
  for each row execute function public.access_rules_drop_empty();

-- The rules that keep today's access: Início and the Academia OG for every
-- account from Novato on Básico, teaching content for Mestre, moderation of
-- the Academia OG for Moderador. Every other target starts closed.
insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values
  ('inicio', 'view', 'novato', 'basic'),
  ('academia', 'view', 'novato', 'basic'),
  ('academia', 'create-content', null, null),
  ('academia', 'moderate', null, null);

insert into public.access_rule_roles (target_id, action, role_id) values
  ('academia', 'create-content', '00000000-0000-4000-8000-000000000301'),
  ('academia', 'moderate', '00000000-0000-4000-8000-000000000302');

alter table public.access_levels enable row level security;
alter table public.access_plans enable row level security;
alter table public.access_areas enable row level security;
alter table public.access_pages enable row level security;
alter table public.access_rules enable row level security;
alter table public.access_rule_roles enable row level security;
revoke all on table public.access_levels from public, anon, authenticated, service_role;
revoke all on table public.access_plans from public, anon, authenticated, service_role;
revoke all on table public.access_areas from public, anon, authenticated, service_role;
revoke all on table public.access_pages from public, anon, authenticated, service_role;
revoke all on table public.access_rules from public, anon, authenticated, service_role;
revoke all on table public.access_rule_roles from public, anon, authenticated, service_role;
grant select on table public.access_levels to service_role;
grant select on table public.access_plans to service_role;
grant select on table public.access_areas to service_role;
grant select on table public.access_pages to service_role;
grant select on table public.access_rules to service_role;
grant select on table public.access_rule_roles to service_role;
