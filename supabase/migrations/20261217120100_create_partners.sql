-- Parceiros v1 (og-lab-fe docs/specs/partners.md, contracts/partners/v1,
-- og-lab-fe 30a94d1, PR #62): the three fixed sections, each account's
-- partner spaces with their draft and published content (profile, tags,
-- links, coupons and the showcase's products), the moderation's review and
-- pause, and the members' reports.
--
-- The backend reads and writes these tables only through the SECURITY
-- DEFINER functions below, under the service role; nobody else reaches them.
-- Every function decides the access again on each call through access_decide
-- (no cache): view and create-space on the section's page
-- parceiros.<section>, whose view rule falls back to the area parceiros, and
-- moderate on the page parceiros. Errors use the codes the backend already
-- maps: OGA01 forbidden, OGA02 not-found, OGA05 stale, OGA06 invalid-input;
-- and OGP01 space-exists, OGP02 nothing-to-submit, OGP03 not-pending.
--
-- Draft and published content (docs/decisions.md, 2026-12-17): a space has
-- two content versions, 'draft' and 'published', each a row of
-- partner_contents with its own tag, link, coupon and product rows, keyed by
-- (space_id, version). The draft always exists; the published version exists
-- from the first approval. Approving copies the draft over the published
-- version; discarding copies the published version back over the draft. A
-- coupon or product keeps its id in both versions, so what a sending changes
-- is matched by id. No photo or image column exists until image storage
-- does: the answers write null. Instants are kept to the millisecond, as the
-- contract writes them.

-- Sections: fixed, written only by migrations (reading 1). -------------------

create table public.partner_sections (
  id text primary key
    constraint partner_sections_id_known check (id in ('oficiais', 'empreendedores', 'criadores')),
  page_id text not null unique
    references public.access_pages (id),
  name text not null
    constraint partner_sections_name_length check (char_length(name) between 1 and 60),
  position smallint not null unique
);

comment on table public.partner_sections is
  'The fixed sections of Parceiros, each on its catalogue page. Written only by migrations.';

insert into public.partner_sections (id, page_id, name, position) values
  ('oficiais', 'parceiros.oficiais', 'Parceiros OG Lab', 1),
  ('empreendedores', 'parceiros.empreendedores', 'Empreendedores', 2),
  ('criadores', 'parceiros.criadores', 'Criadores de conteúdo', 3);

alter table public.partner_sections enable row level security;
revoke all on table public.partner_sections from public, anon, authenticated, service_role;
grant select on table public.partner_sections to service_role;

-- Spaces: one per account and section (reading 2). ---------------------------

create table public.partner_spaces (
  id uuid primary key default gen_random_uuid(),
  section_id text not null
    references public.partner_sections (id),
  owner_id uuid not null
    references auth.users (id) on delete cascade,
  review_state text not null default 'editing'
    constraint partner_spaces_review_state_known check (review_state in ('editing', 'pending', 'refused', 'approved')),
  -- The last sending, null until the first.
  submitted_at timestamptz,
  refusal_reason text
    constraint partner_spaces_refusal_reason_length check (char_length(refusal_reason) between 1 and 500),
  paused boolean not null default false,
  pause_reason text
    constraint partner_spaces_pause_reason_length check (char_length(pause_reason) between 1 and 500),
  paused_at timestamptz,
  -- The last approval, null until the first: the published version exists
  -- exactly when this is set.
  published_at timestamptz,
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  -- The last change of the space by anyone: the next write's expectedUpdatedAt.
  updated_at timestamptz not null default date_trunc('milliseconds', now()),
  constraint partner_spaces_one_per_section unique (owner_id, section_id),
  constraint partner_spaces_refusal_when_refused check ((refusal_reason is not null) = (review_state = 'refused')),
  constraint partner_spaces_pause_whole check (
    (pause_reason is not null) = paused and (paused_at is not null) = paused
  ),
  constraint partner_spaces_sent_unless_editing check (review_state = 'editing' or submitted_at is not null),
  constraint partner_spaces_approved_is_published check (review_state <> 'approved' or published_at is not null),
  -- Only a space sent at least once reaches the moderation, so only it can be
  -- paused.
  constraint partner_spaces_paused_was_sent check (not paused or submitted_at is not null)
);

comment on table public.partner_spaces is
  'Each account''s partner space per section and its review state. Read by the backend under the service role; written only by the partner functions.';

create index partner_spaces_listed_idx on public.partner_spaces (section_id, published_at desc, id desc)
  where published_at is not null and not paused;
create index partner_spaces_pending_idx on public.partner_spaces (submitted_at, id) where review_state = 'pending';
create index partner_spaces_paused_idx on public.partner_spaces (paused_at desc, id desc) where paused;

alter table public.partner_spaces enable row level security;
revoke all on table public.partner_spaces from public, anon, authenticated, service_role;
grant select on table public.partner_spaces to service_role;

-- Content: the draft and the published version of each space. ---------------

create table public.partner_contents (
  space_id uuid not null
    references public.partner_spaces (id) on delete cascade,
  version text not null
    constraint partner_contents_version_known check (version in ('draft', 'published')),
  name text not null
    constraint partner_contents_name_length check (char_length(name) between 2 and 60),
  headline text not null
    constraint partner_contents_headline_length check (char_length(headline) between 2 and 80),
  description text not null
    constraint partner_contents_description_length check (char_length(description) between 1 and 600),
  location text not null
    constraint partner_contents_location_length check (char_length(location) <= 60),
  delivery text not null
    constraint partner_contents_delivery_length check (char_length(delivery) <= 60),
  -- The name, lower-cased and without accents, written by the backend with
  -- the name: the lists' order (reading 5). Never in an answer.
  name_sort text not null
    constraint partner_contents_name_sort_length check (char_length(name_sort) between 1 and 240),
  -- The name, headline and tags folded the same way, for the search
  -- (reading 5). Never in an answer.
  search_text text not null
    constraint partner_contents_search_text_length check (char_length(search_text) between 1 and 2000),
  primary key (space_id, version)
);

comment on table public.partner_contents is
  'The draft and published profile of each partner space. Read by the backend under the service role; written only by the partner functions.';

create index partner_contents_published_name_idx on public.partner_contents (name_sort, space_id)
  where version = 'published';

alter table public.partner_contents enable row level security;
revoke all on table public.partner_contents from public, anon, authenticated, service_role;
grant select on table public.partner_contents to service_role;

-- 0 to 5 distinct tags, in order: a position from 1 to 5 caps them.
create table public.partner_tags (
  space_id uuid not null,
  version text not null,
  position smallint not null
    constraint partner_tags_position_range check (position between 1 and 5),
  tag text not null
    constraint partner_tags_tag_length check (char_length(tag) between 2 and 30),
  primary key (space_id, version, position),
  constraint partner_tags_distinct unique (space_id, version, tag),
  foreign key (space_id, version)
    references public.partner_contents (space_id, version) on delete cascade
);

comment on table public.partner_tags is
  'The tags of each partner content version. Read by the backend under the service role; written only by the partner functions.';

alter table public.partner_tags enable row level security;
revoke all on table public.partner_tags from public, anon, authenticated, service_role;
grant select on table public.partner_tags to service_role;

-- 0 to 4 links, in order, each an https:// address.
create table public.partner_links (
  space_id uuid not null,
  version text not null,
  position smallint not null
    constraint partner_links_position_range check (position between 1 and 4),
  label text not null
    constraint partner_links_label_length check (char_length(label) between 1 and 30),
  url text not null
    constraint partner_links_url_form check (url like 'https://_%' and char_length(url) <= 300),
  primary key (space_id, version, position),
  foreign key (space_id, version)
    references public.partner_contents (space_id, version) on delete cascade
);

comment on table public.partner_links is
  'The links of each partner content version. Read by the backend under the service role; written only by the partner functions.';

alter table public.partner_links enable row level security;
revoke all on table public.partner_links from public, anon, authenticated, service_role;
grant select on table public.partner_links to service_role;

-- 0 to 10 coupons, in order, each code distinct within its version. A coupon
-- keeps its id in the draft and the published version.
create table public.partner_coupons (
  space_id uuid not null,
  version text not null,
  id uuid not null,
  position smallint not null
    constraint partner_coupons_position_range check (position between 1 and 10),
  percent smallint not null
    constraint partner_coupons_percent_range check (percent between 1 and 100),
  code text not null
    constraint partner_coupons_code_form check (code ~ '^[A-Z0-9]{3,20}$'),
  scope text not null
    constraint partner_coupons_scope_length check (char_length(scope) between 1 and 80),
  -- The last day it works, in São Paulo time; null when it never expires
  -- (reading 4).
  valid_until date,
  primary key (space_id, version, id),
  constraint partner_coupons_position_distinct unique (space_id, version, position),
  constraint partner_coupons_code_distinct unique (space_id, version, code),
  foreign key (space_id, version)
    references public.partner_contents (space_id, version) on delete cascade
);

comment on table public.partner_coupons is
  'The coupons of each partner content version. Read by the backend under the service role; written only by the partner functions.';

create index partner_coupons_published_idx on public.partner_coupons (percent desc, code)
  where version = 'published';

alter table public.partner_coupons enable row level security;
revoke all on table public.partner_coupons from public, anon, authenticated, service_role;
grant select on table public.partner_coupons to service_role;

-- The showcase: 0 to 30 products, in the owner's order, with no price and no
-- photo until image storage exists. A product keeps its id in both versions.
create table public.partner_products (
  space_id uuid not null,
  version text not null,
  id uuid not null,
  position smallint not null
    constraint partner_products_position_range check (position between 1 and 30),
  name text not null
    constraint partner_products_name_length check (char_length(name) between 1 and 60),
  description text not null
    constraint partner_products_description_length check (char_length(description) <= 200),
  primary key (space_id, version, id),
  constraint partner_products_position_distinct unique (space_id, version, position),
  foreign key (space_id, version)
    references public.partner_contents (space_id, version) on delete cascade
);

comment on table public.partner_products is
  'The showcase products of each partner content version. Read by the backend under the service role; written only by the partner functions.';

alter table public.partner_products enable row level security;
revoke all on table public.partner_products from public, anon, authenticated, service_role;
grant select on table public.partner_products to service_role;

-- Reports: at most one open per reader and space (reading 7). Their place in
-- «Gestão» › «Denúncias» comes in a later round, which closes them.
create table public.partner_reports (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null
    references public.partner_spaces (id) on delete cascade,
  reporter_id uuid not null
    references auth.users (id) on delete cascade,
  text text not null
    constraint partner_reports_text_length check (char_length(text) between 1 and 500),
  reported_at timestamptz not null default date_trunc('milliseconds', now()),
  resolved_at timestamptz,
  resolved_by uuid,
  constraint partner_reports_resolution_whole check ((resolved_at is null) = (resolved_by is null))
);

comment on table public.partner_reports is
  'The members'' reports of partner spaces. Read by the backend under the service role; written only by the partner functions.';

create unique index partner_reports_one_open_idx on public.partner_reports (space_id, reporter_id)
  where resolved_at is null;
create index partner_reports_reporter_idx on public.partner_reports (reporter_id);

alter table public.partner_reports enable row level security;
revoke all on table public.partner_reports from public, anon, authenticated, service_role;
grant select on table public.partner_reports to service_role;

-- Helpers --------------------------------------------------------------------

-- Whether the account may take this action on the section's page now.
create function public.partner_allows(p_user uuid, p_section text, p_action text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select (public.access_decide(p_user, s.page_id, p_action) ->> 'allowed')::boolean
      from public.partner_sections s
      where s.id = p_section
    ),
    false
  );
$$;

-- Whether the account holds moderate on the page parceiros now.
create function public.partner_moderates(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((public.access_decide(p_user, 'parceiros', 'moderate') ->> 'allowed')::boolean, false);
$$;

create function public.partner_require_moderate(p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.partner_moderates(p_user) then
    raise exception 'the account cannot moderate partners'
      using errcode = 'OGA01';
  end if;
end;
$$;

-- A section the account may view, or OGA02: a hidden section reads as one
-- that does not exist (reading 1).
create function public.partner_require_section(p_user uuid, p_section text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_section is null or not public.partner_allows(p_user, p_section, 'view') then
    raise exception 'no such section'
      using errcode = 'OGA02';
  end if;
end;
$$;

create function public.partner_check_limit(p_limit integer)
returns void
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit not between 1 and 101 then
    raise exception 'the page size is invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

-- A report's text or a moderation reason: 1 to 500 characters, else OGA06
-- (the backend checks the rest of its form).
create function public.partner_check_reason(p_reason text)
returns void
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if p_reason is null or char_length(p_reason) not between 1 and 500 then
    raise exception 'the reason is invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

-- Today in São Paulo: a coupon works through its valid_until (reading 4).
create function public.partner_today()
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select (now() at time zone 'America/Sao_Paulo')::date;
$$;

-- The next updatedAt: now, and always after the last one.
create function public.partner_next_updated_at(p_previous timestamptz)
returns timestamptz
language sql
volatile
security definer
set search_path = ''
as $$
  select greatest(date_trunc('milliseconds', now()), p_previous + interval '1 millisecond');
$$;

create function public.partner_section_json(p_section text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', s.id, 'name', s.name) from public.partner_sections s where s.id = p_section;
$$;

create function public.partner_coupon_json(p_coupon public.partner_coupons)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_coupon.id,
    'percent', p_coupon.percent,
    'code', p_coupon.code,
    'scope', p_coupon.scope,
    'validUntil', to_char(p_coupon.valid_until, 'YYYY-MM-DD')
  );
$$;

-- A content version as the contract writes it, or null when the space has
-- none; p_unexpired leaves out the coupons past their last day (members).
create function public.partner_content_json(p_space uuid, p_version text, p_unexpired boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'name', c.name,
    'headline', c.headline,
    'description', c.description,
    'location', c.location,
    'delivery', c.delivery,
    'tags', coalesce(
      (
        select jsonb_agg(t.tag order by t.position)
        from public.partner_tags t
        where t.space_id = c.space_id and t.version = c.version
      ),
      '[]'::jsonb
    ),
    'imageUrl', null,
    'links', coalesce(
      (
        select jsonb_agg(jsonb_build_object('label', l.label, 'url', l.url) order by l.position)
        from public.partner_links l
        where l.space_id = c.space_id and l.version = c.version
      ),
      '[]'::jsonb
    ),
    'coupons', coalesce(
      (
        select jsonb_agg(public.partner_coupon_json(x) order by x.position)
        from public.partner_coupons x
        where x.space_id = c.space_id
          and x.version = c.version
          and (not p_unexpired or x.valid_until is null or x.valid_until >= public.partner_today())
      ),
      '[]'::jsonb
    ),
    'products', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object('id', p.id, 'name', p.name, 'description', p.description, 'photoUrl', null)
          order by p.position
        )
        from public.partner_products p
        where p.space_id = c.space_id and p.version = c.version
      ),
      '[]'::jsonb
    )
  )
  from public.partner_contents c
  where c.space_id = p_space and c.version = p_version;
$$;

-- What the draft changes against the published version (the contract's
-- changes): coupons and products matched by id, a change of any field or of
-- the position counting as changed.
create function public.partner_changes_json(p_space uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with
    d as (select * from public.partner_contents where space_id = p_space and version = 'draft'),
    p as (select * from public.partner_contents where space_id = p_space and version = 'published'),
    dc as (select * from public.partner_coupons where space_id = p_space and version = 'draft'),
    pc as (select * from public.partner_coupons where space_id = p_space and version = 'published'),
    dp as (select * from public.partner_products where space_id = p_space and version = 'draft'),
    pp as (select * from public.partner_products where space_id = p_space and version = 'published')
  select jsonb_build_object(
    'isNew', not exists (select 1 from p),
    'profile', exists (select 1 from p)
      and (
        exists (
          select 1 from d, p
          where (d.name, d.headline, d.description, d.location, d.delivery)
            is distinct from (p.name, p.headline, p.description, p.location, p.delivery)
        )
        or array(select tag from public.partner_tags where space_id = p_space and version = 'draft' order by position)
          is distinct from array(select tag from public.partner_tags where space_id = p_space and version = 'published' order by position)
      ),
    'links', exists (select 1 from p)
      and array(select row(label, url)::text from public.partner_links where space_id = p_space and version = 'draft' order by position)
        is distinct from array(select row(label, url)::text from public.partner_links where space_id = p_space and version = 'published' order by position),
    'coupons', jsonb_build_object(
      'added', (select count(*) from dc where not exists (select 1 from pc where pc.id = dc.id)),
      'changed', (
        select count(*) from dc join pc on pc.id = dc.id
        where (dc.position, dc.percent, dc.code, dc.scope, dc.valid_until)
          is distinct from (pc.position, pc.percent, pc.code, pc.scope, pc.valid_until)
      ),
      'removed', (select count(*) from pc where not exists (select 1 from dc where dc.id = pc.id))
    ),
    'products', jsonb_build_object(
      'added', (select count(*) from dp where not exists (select 1 from pp where pp.id = dp.id)),
      'changed', (
        select count(*) from dp join pp on pp.id = dp.id
        where (dp.position, dp.name, dp.description) is distinct from (pp.position, pp.name, pp.description)
      ),
      'removed', (select count(*) from pp where not exists (select 1 from dp where dp.id = pp.id))
    )
  );
$$;

-- Whether the draft differs from the published version in anything a
-- sending would change (reading 3, nothing-to-submit).
create function public.partner_has_changes(p_space uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (c ->> 'isNew')::boolean
    or (c ->> 'profile')::boolean
    or (c ->> 'links')::boolean
    or (c #>> '{coupons,added}')::integer + (c #>> '{coupons,changed}')::integer + (c #>> '{coupons,removed}')::integer > 0
    or (c #>> '{products,added}')::integer + (c #>> '{products,changed}')::integer + (c #>> '{products,removed}')::integer > 0
  from (select public.partner_changes_json(p_space) as c) x;
$$;

-- A partner in a list (the contract's summary): bestCoupon is its unexpired
-- published coupon with the highest percent, then the first in its order.
create function public.partner_summary_json(p_space public.partner_spaces)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_space.id,
    'section', public.partner_section_json(p_space.section_id),
    'name', c.name,
    'headline', c.headline,
    'imageUrl', null,
    'bestCoupon', (
      select jsonb_build_object('percent', x.percent, 'code', x.code)
      from public.partner_coupons x
      where x.space_id = p_space.id
        and x.version = 'published'
        and (x.valid_until is null or x.valid_until >= public.partner_today())
      order by x.percent desc, x.position
      limit 1
    )
  )
  from public.partner_contents c
  where c.space_id = p_space.id and c.version = 'published';
$$;

-- A coupon in the coupons list: the coupon and its partner.
create function public.partner_coupon_listing_json(p_coupon public.partner_coupons)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select public.partner_coupon_json(p_coupon) || jsonb_build_object(
    'partner',
    jsonb_build_object('id', s.id, 'name', c.name, 'section', public.partner_section_json(s.section_id))
  )
  from public.partner_spaces s
  join public.partner_contents c on c.space_id = s.id and c.version = 'published'
  where s.id = p_coupon.space_id;
$$;

-- The owner's view of a space (the contract's own space).
create function public.partner_own_json(p_space public.partner_spaces)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_space.id,
    'section', public.partner_section_json(p_space.section_id),
    'published', public.partner_content_json(p_space.id, 'published', false),
    'draft', public.partner_content_json(p_space.id, 'draft', false),
    'reviewState', p_space.review_state,
    'submittedAt', case when p_space.submitted_at is null then null else public.access_instant(p_space.submitted_at) end,
    'refusalReason', p_space.refusal_reason,
    'paused', p_space.paused,
    'pauseReason', p_space.pause_reason,
    'updatedAt', public.access_instant(p_space.updated_at)
  );
$$;

-- The name the moderation lists a space by: the draft's while pending, else
-- the published one's, else the draft's (refused before any approval).
create function public.partner_review_name(p_space public.partner_spaces)
returns public.partner_contents
language sql
stable
security definer
set search_path = ''
as $$
  select c.*
  from public.partner_contents c
  where c.space_id = p_space.id
  order by (c.version = 'draft') = (p_space.review_state = 'pending') desc
  limit 1;
$$;

create function public.partner_owner_json(p_owner uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('nickname', (select p.nickname from public.profiles p where p.user_id = p_owner));
$$;

-- A space in the moderation's queue (the contract's review item).
create function public.partner_review_item_json(p_space public.partner_spaces)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_space.id,
    'section', public.partner_section_json(p_space.section_id),
    'name', (public.partner_review_name(p_space)).name,
    'owner', public.partner_owner_json(p_space.owner_id),
    'reviewState', p_space.review_state,
    'submittedAt', public.access_instant(p_space.submitted_at),
    'paused', p_space.paused,
    'updatedAt', public.access_instant(p_space.updated_at),
    'changes', case when p_space.review_state = 'pending' then public.partner_changes_json(p_space.id) end
  );
$$;

-- The moderation's view of one space (the contract's review).
create function public.partner_review_json(p_space public.partner_spaces)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_space.id,
    'section', public.partner_section_json(p_space.section_id),
    'owner', public.partner_owner_json(p_space.owner_id),
    'reviewState', p_space.review_state,
    'submittedAt', public.access_instant(p_space.submitted_at),
    'paused', p_space.paused,
    'pauseReason', p_space.pause_reason,
    'updatedAt', public.access_instant(p_space.updated_at),
    'published', public.partner_content_json(p_space.id, 'published', false),
    'proposed', case when p_space.review_state = 'pending' then public.partner_content_json(p_space.id, 'draft', false) end,
    'changes', case when p_space.review_state = 'pending' then public.partner_changes_json(p_space.id) end
  );
$$;

-- A published, unpaused space in a section the account may view, or OGA02:
-- unknown, hidden, unpublished and paused read alike (members).
create function public.partner_find_listed(p_user uuid, p_space uuid)
returns public.partner_spaces
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
begin
  select * into v_space from public.partner_spaces
  where id = p_space and published_at is not null and not paused;

  if not found or not public.partner_allows(p_user, v_space.section_id, 'view') then
    raise exception 'no such partner'
      using errcode = 'OGA02';
  end if;

  return v_space;
end;
$$;

-- The account's own space, locked for an update, or OGA02.
create function public.partner_find_own_for_update(p_user uuid, p_space uuid)
returns public.partner_spaces
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
begin
  select * into v_space from public.partner_spaces where id = p_space and owner_id = p_user for update;

  if not found then
    raise exception 'no such space of the account'
      using errcode = 'OGA02';
  end if;

  return v_space;
end;
$$;

-- A space sent at least once, for the moderation, or OGA02 (p_lock takes
-- the row for an update).
create function public.partner_find_sent(p_space uuid, p_lock boolean)
returns public.partner_spaces
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
begin
  if p_lock then
    select * into v_space from public.partner_spaces where id = p_space and submitted_at is not null for update;
  else
    select * into v_space from public.partner_spaces where id = p_space and submitted_at is not null;
  end if;

  if not found then
    raise exception 'no such space in the review'
      using errcode = 'OGA02';
  end if;

  return v_space;
end;
$$;

-- Replaces one content version of a space with p_content, the request's
-- content (contracts/partners/v1, «Requests»), already checked by the
-- backend; p_name_sort and p_search_text are its folded forms. A coupon or
-- product with a null id is new and gets one; an id that names nothing of
-- this space, or names two items, is OGA06. The tables check every length.
create function public.partner_write_content(
  p_space uuid,
  p_version text,
  p_content jsonb,
  p_name_sort text,
  p_search_text text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if jsonb_typeof(p_content) is distinct from 'object'
    or jsonb_typeof(p_content -> 'tags') is distinct from 'array'
    or jsonb_typeof(p_content -> 'links') is distinct from 'array'
    or jsonb_typeof(p_content -> 'coupons') is distinct from 'array'
    or jsonb_typeof(p_content -> 'products') is distinct from 'array' then
    raise exception 'the content is invalid'
      using errcode = 'OGA06';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_content -> 'coupons') x
    where x ->> 'id' is not null
      and not exists (
        select 1 from public.partner_coupons c where c.space_id = p_space and c.id = (x ->> 'id')::uuid
      )
  ) or exists (
    select 1
    from jsonb_array_elements(p_content -> 'products') x
    where x ->> 'id' is not null
      and not exists (
        select 1 from public.partner_products p where p.space_id = p_space and p.id = (x ->> 'id')::uuid
      )
  ) or exists (
    select 1
    from jsonb_array_elements(p_content -> 'coupons') x
    where x ->> 'id' is not null
    group by x ->> 'id'
    having count(*) > 1
  ) or exists (
    select 1
    from jsonb_array_elements(p_content -> 'products') x
    where x ->> 'id' is not null
    group by x ->> 'id'
    having count(*) > 1
  ) then
    raise exception 'an item id is unknown or repeated'
      using errcode = 'OGA06';
  end if;

  delete from public.partner_contents where space_id = p_space and version = p_version;

  insert into public.partner_contents (space_id, version, name, headline, description, location, delivery, name_sort, search_text)
  values (
    p_space,
    p_version,
    p_content ->> 'name',
    p_content ->> 'headline',
    p_content ->> 'description',
    p_content ->> 'location',
    p_content ->> 'delivery',
    p_name_sort,
    p_search_text
  );

  insert into public.partner_tags (space_id, version, position, tag)
  select p_space, p_version, t.position, t.tag
  from jsonb_array_elements_text(p_content -> 'tags') with ordinality as t (tag, position);

  insert into public.partner_links (space_id, version, position, label, url)
  select p_space, p_version, l.position, l.link ->> 'label', l.link ->> 'url'
  from jsonb_array_elements(p_content -> 'links') with ordinality as l (link, position);

  insert into public.partner_coupons (space_id, version, id, position, percent, code, scope, valid_until)
  select
    p_space,
    p_version,
    coalesce((x.coupon ->> 'id')::uuid, gen_random_uuid()),
    x.position,
    (x.coupon ->> 'percent')::smallint,
    x.coupon ->> 'code',
    x.coupon ->> 'scope',
    (x.coupon ->> 'validUntil')::date
  from jsonb_array_elements(p_content -> 'coupons') with ordinality as x (coupon, position);

  insert into public.partner_products (space_id, version, id, position, name, description)
  select
    p_space,
    p_version,
    coalesce((x.product ->> 'id')::uuid, gen_random_uuid()),
    x.position,
    x.product ->> 'name',
    x.product ->> 'description'
  from jsonb_array_elements(p_content -> 'products') with ordinality as x (product, position);
end;
$$;

-- Copies one content version of a space over the other.
create function public.partner_copy_content(p_space uuid, p_from text, p_to text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  delete from public.partner_contents where space_id = p_space and version = p_to;

  insert into public.partner_contents (space_id, version, name, headline, description, location, delivery, name_sort, search_text)
  select space_id, p_to, name, headline, description, location, delivery, name_sort, search_text
  from public.partner_contents where space_id = p_space and version = p_from;

  insert into public.partner_tags (space_id, version, position, tag)
  select space_id, p_to, position, tag from public.partner_tags where space_id = p_space and version = p_from;

  insert into public.partner_links (space_id, version, position, label, url)
  select space_id, p_to, position, label, url from public.partner_links where space_id = p_space and version = p_from;

  insert into public.partner_coupons (space_id, version, id, position, percent, code, scope, valid_until)
  select space_id, p_to, id, position, percent, code, scope, valid_until
  from public.partner_coupons where space_id = p_space and version = p_from;

  insert into public.partner_products (space_id, version, id, position, name, description)
  select space_id, p_to, id, position, name, description
  from public.partner_products where space_id = p_space and version = p_from;
end;
$$;

-- Members --------------------------------------------------------------------

-- The listed spaces of a section, newest publishedAt first, then id.
create function public.partner_listed(p_section text)
returns setof public.partner_spaces
language sql
stable
security definer
set search_path = ''
as $$
  select s.*
  from public.partner_spaces s
  where s.section_id = p_section and s.published_at is not null and not s.paused
  order by s.published_at desc, s.id desc;
$$;

-- GET /partners/overview (reading 5): each section p_user may view, with its
-- partner count and up to 4 partners; the coupon count and up to 4 coupon
-- listings over those sections.
create function public.partner_overview(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with
    viewable as (
      select s.id, s.name, s.position
      from public.partner_sections s
      where public.partner_allows(p_user, s.id, 'view')
    ),
    coupons as (
      select x, c.name_sort
      from public.partner_coupons x
      join public.partner_spaces s on s.id = x.space_id
      join public.partner_contents c on c.space_id = s.id and c.version = 'published'
      where x.version = 'published'
        and s.published_at is not null
        and not s.paused
        and s.section_id in (select id from viewable)
        and (x.valid_until is null or x.valid_until >= public.partner_today())
    )
  select jsonb_build_object(
    'sections', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', v.id,
            'name', v.name,
            'partnerCount', (select count(*) from public.partner_listed(v.id)),
            'partners', coalesce(
              (
                select jsonb_agg(public.partner_summary_json(l) order by l.published_at desc, l.id desc)
                from (select * from public.partner_listed(v.id) limit 4) l
              ),
              '[]'::jsonb
            )
          )
          order by v.position
        )
        from viewable v
      ),
      '[]'::jsonb
    ),
    'couponCount', (select count(*) from coupons),
    'coupons', coalesce(
      (
        select jsonb_agg(public.partner_coupon_listing_json(top.x) order by (top.x).percent desc, top.name_sort, (top.x).code, (top.x).space_id)
        from (
          select * from coupons
          order by (x).percent desc, name_sort, (x).code, (x).space_id
          limit 4
        ) top
      ),
      '[]'::jsonb
    )
  );
$$;

-- GET /partners (reading 5): the listed spaces of p_section, or of every
-- section p_user may view, matching p_query (already folded by the backend;
-- '' matches all), by name then id, after the cursor (p_after_name,
-- p_after_id). p_limit is a page plus one.
create function public.partner_list(
  p_user uuid,
  p_section text,
  p_query text,
  p_after_name text,
  p_after_id uuid,
  p_limit integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.partner_check_limit(p_limit);

  if p_query is null or (p_after_name is null) <> (p_after_id is null) then
    raise exception 'the list request is invalid'
      using errcode = 'OGA06';
  end if;

  if p_section is not null then
    perform public.partner_require_section(p_user, p_section);
  end if;

  return jsonb_build_object(
    'partners',
    coalesce(
      (
        select jsonb_agg(public.partner_summary_json(page.s) order by page.name_sort, (page.s).id)
        from (
          select s, c.name_sort
          from public.partner_spaces s
          join public.partner_contents c on c.space_id = s.id and c.version = 'published'
          where s.published_at is not null
            and not s.paused
            and (p_section is null or s.section_id = p_section)
            and (p_section is not null or public.partner_allows(p_user, s.section_id, 'view'))
            and (p_query = '' or strpos(c.search_text, p_query) > 0)
            and (p_after_name is null or (c.name_sort, s.id) > (p_after_name, p_after_id))
          order by c.name_sort, s.id
          limit p_limit
        ) page
      ),
      '[]'::jsonb
    )
  );
end;
$$;

-- GET /partners/coupons (reading 5): the unexpired coupons of the listed
-- spaces of p_section, or of every section p_user may view, by percent
-- (highest first), then the partner's name, the code and the partner's id,
-- after the cursor. p_limit is a page plus one.
create function public.partner_list_coupons(
  p_user uuid,
  p_section text,
  p_after_percent smallint,
  p_after_name text,
  p_after_code text,
  p_after_space uuid,
  p_limit integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.partner_check_limit(p_limit);

  if (p_after_percent is null) <> (p_after_name is null)
    or (p_after_percent is null) <> (p_after_code is null)
    or (p_after_percent is null) <> (p_after_space is null) then
    raise exception 'the list request is invalid'
      using errcode = 'OGA06';
  end if;

  if p_section is not null then
    perform public.partner_require_section(p_user, p_section);
  end if;

  return jsonb_build_object(
    'coupons',
    coalesce(
      (
        select jsonb_agg(
          public.partner_coupon_listing_json(page.x)
          order by (page.x).percent desc, page.name_sort, (page.x).code, (page.x).space_id
        )
        from (
          select x, c.name_sort
          from public.partner_coupons x
          join public.partner_spaces s on s.id = x.space_id
          join public.partner_contents c on c.space_id = s.id and c.version = 'published'
          where x.version = 'published'
            and s.published_at is not null
            and not s.paused
            and (x.valid_until is null or x.valid_until >= public.partner_today())
            and (p_section is null or s.section_id = p_section)
            and (p_section is not null or public.partner_allows(p_user, s.section_id, 'view'))
            and (
              p_after_percent is null
              or (-x.percent, c.name_sort, x.code, x.space_id) > (-p_after_percent, p_after_name, p_after_code, p_after_space)
            )
          order by x.percent desc, c.name_sort, x.code, x.space_id
          limit p_limit
        ) page
      ),
      '[]'::jsonb
    )
  );
end;
$$;

-- GET /partners/{id}: a listed space as p_user reads it (the contract's
-- partner), its expired coupons left out.
create function public.partner_get(p_user uuid, p_space uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces := public.partner_find_listed(p_user, p_space);
begin
  return jsonb_build_object(
    'partner',
    public.partner_content_json(v_space.id, 'published', true) || jsonb_build_object(
      'id', v_space.id,
      'section', public.partner_section_json(v_space.section_id),
      'publishedAt', public.access_instant(v_space.published_at),
      'can', jsonb_build_object(
        'report', v_space.owner_id <> p_user,
        'edit', v_space.owner_id = p_user,
        'moderate', public.partner_moderates(p_user)
      )
    )
  );
end;
$$;

-- POST /partners/{id}/reports (reading 7): view on its section, not the
-- owner; a repeat while one is open changes nothing.
create function public.partner_report(p_user uuid, p_space uuid, p_text text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces := public.partner_find_listed(p_user, p_space);
begin
  perform public.partner_check_reason(p_text);

  if v_space.owner_id = p_user then
    raise exception 'the owner cannot report their own space'
      using errcode = 'OGA01';
  end if;

  insert into public.partner_reports (space_id, reporter_id, text)
  values (p_space, p_user, p_text)
  on conflict (space_id, reporter_id) where resolved_at is null do nothing;
end;
$$;

-- Owners -----------------------------------------------------------------------

-- GET /partners/mine (reading 2): the account's spaces in section order, and
-- the sections where it holds create-space and has none.
create function public.partner_mine(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'spaces', coalesce(
      (
        select jsonb_agg(public.partner_own_json(s) order by x.position)
        from public.partner_spaces s
        join public.partner_sections x on x.id = s.section_id
        where s.owner_id = p_user
      ),
      '[]'::jsonb
    ),
    'canCreateIn', coalesce(
      (
        select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.position)
        from public.partner_sections x
        where public.partner_allows(p_user, x.id, 'create-space')
          and not exists (select 1 from public.partner_spaces s where s.owner_id = p_user and s.section_id = x.id)
      ),
      '[]'::jsonb
    )
  );
$$;

-- POST /partners/mine (reading 3): create-space on the section; the content
-- becomes the draft, editing and unpublished.
create function public.partner_create(
  p_user uuid,
  p_section text,
  p_content jsonb,
  p_name_sort text,
  p_search_text text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
begin
  if not exists (select 1 from public.partner_sections where id = p_section) then
    raise exception 'no such section'
      using errcode = 'OGA06';
  end if;

  if not public.partner_allows(p_user, p_section, 'create-space') then
    raise exception 'the account cannot keep a space in this section'
      using errcode = 'OGA01';
  end if;

  begin
    insert into public.partner_spaces (section_id, owner_id)
    values (p_section, p_user)
    returning * into v_space;
  exception
    when unique_violation then
      raise exception 'the account already has a space in this section'
        using errcode = 'OGP01';
  end;

  perform public.partner_write_content(v_space.id, 'draft', p_content, p_name_sort, p_search_text);

  return public.partner_own_json(v_space);
end;
$$;

-- The account's own space, locked, while it holds create-space on its
-- section (reading 2), with the updatedAt it read (OGA05 otherwise).
create function public.partner_find_own_writable(p_user uuid, p_space uuid, p_expected timestamptz)
returns public.partner_spaces
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces := public.partner_find_own_for_update(p_user, p_space);
begin
  if not public.partner_allows(p_user, v_space.section_id, 'create-space') then
    raise exception 'the account cannot keep a space in this section'
      using errcode = 'OGA01';
  end if;

  if p_expected is distinct from v_space.updated_at then
    raise exception 'the space changed since it was read'
      using errcode = 'OGA05';
  end if;

  return v_space;
end;
$$;

-- PUT /partners/mine/{id} (reading 3): replaces the draft and makes it
-- editing; a save while pending takes the sending out of the queue.
create function public.partner_save_draft(
  p_user uuid,
  p_space uuid,
  p_content jsonb,
  p_name_sort text,
  p_search_text text,
  p_expected timestamptz
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces := public.partner_find_own_writable(p_user, p_space, p_expected);
begin
  perform public.partner_write_content(p_space, 'draft', p_content, p_name_sort, p_search_text);

  update public.partner_spaces
  set review_state = 'editing',
    refusal_reason = null,
    updated_at = public.partner_next_updated_at(updated_at)
  where id = p_space
  returning * into v_space;

  return public.partner_own_json(v_space);
end;
$$;

-- POST /partners/mine/{id}/submission (reading 3): sends the draft; while
-- pending it changes nothing, and a draft equal to the published version is
-- OGP02.
create function public.partner_submit(p_user uuid, p_space uuid, p_expected timestamptz)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces := public.partner_find_own_writable(p_user, p_space, p_expected);
begin
  if v_space.review_state = 'pending' then
    return public.partner_own_json(v_space);
  end if;

  if not public.partner_has_changes(p_space) then
    raise exception 'the draft has no change to send'
      using errcode = 'OGP02';
  end if;

  update public.partner_spaces
  set review_state = 'pending',
    refusal_reason = null,
    submitted_at = public.partner_next_updated_at(updated_at),
    updated_at = public.partner_next_updated_at(updated_at)
  where id = p_space
  returning * into v_space;

  return public.partner_own_json(v_space);
end;
$$;

-- DELETE /partners/mine/{id}/draft (reading 3): the owner drops the draft's
-- changes, back to the published version and approved; a space never
-- published is deleted, with its reports.
create function public.partner_discard_draft(p_user uuid, p_space uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces := public.partner_find_own_for_update(p_user, p_space);
begin
  if v_space.published_at is null then
    delete from public.partner_spaces where id = p_space;

    return;
  end if;

  perform public.partner_copy_content(p_space, 'published', 'draft');

  update public.partner_spaces
  set review_state = 'approved',
    refusal_reason = null,
    updated_at = public.partner_next_updated_at(updated_at)
  where id = p_space;
end;
$$;

-- Moderation -------------------------------------------------------------------

-- GET /partners/reviews (reading 6): p_filter pending (oldest sending
-- first), paused (most recently paused first) or all (every space ever
-- sent, by name), after the cursor: p_after_at for pending and paused,
-- p_after_name for all, with p_after_id. p_limit is a page plus one.
create function public.partner_reviews(
  p_user uuid,
  p_filter text,
  p_after_at timestamptz,
  p_after_name text,
  p_after_id uuid,
  p_limit integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.partner_require_moderate(p_user);
  perform public.partner_check_limit(p_limit);

  if p_filter is null
    or p_filter not in ('pending', 'paused', 'all')
    or (p_after_id is not null and p_filter in ('pending', 'paused') and (p_after_at is null or p_after_name is not null))
    or (p_after_id is not null and p_filter = 'all' and (p_after_name is null or p_after_at is not null))
    or (p_after_id is null and (p_after_at is not null or p_after_name is not null)) then
    raise exception 'the list request is invalid'
      using errcode = 'OGA06';
  end if;

  return jsonb_build_object(
    'reviews',
    coalesce(
      (
        select jsonb_agg(public.partner_review_item_json(page.s) order by page.ordinal)
        from (
          select s, row_number() over (
            order by
              case when p_filter = 'pending' then s.submitted_at end,
              case when p_filter = 'pending' then s.id end,
              case when p_filter = 'paused' then s.paused_at end desc,
              case when p_filter = 'paused' then s.id end desc,
              case when p_filter = 'all' then (public.partner_review_name(s)).name_sort end,
              case when p_filter = 'all' then s.id end
          ) as ordinal
          from public.partner_spaces s
          where s.submitted_at is not null
            and (p_filter <> 'pending' or s.review_state = 'pending')
            and (p_filter <> 'paused' or s.paused)
            and (
              p_after_id is null
              or (p_filter = 'pending' and (s.submitted_at, s.id) > (p_after_at, p_after_id))
              or (p_filter = 'paused' and (s.paused_at, s.id) < (p_after_at, p_after_id))
              or (p_filter = 'all' and ((public.partner_review_name(s)).name_sort, s.id) > (p_after_name, p_after_id))
            )
          order by ordinal
          limit p_limit
        ) page
      ),
      '[]'::jsonb
    ),
    'counts', jsonb_build_object(
      'pending', (select count(*) from public.partner_spaces where review_state = 'pending'),
      'paused', (select count(*) from public.partner_spaces where paused),
      'all', (select count(*) from public.partner_spaces where submitted_at is not null)
    )
  );
end;
$$;

-- GET /partners/reviews/{id}: a space sent at least once.
create function public.partner_review_get(p_user uuid, p_space uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.partner_require_moderate(p_user);

  return jsonb_build_object('review', public.partner_review_json(public.partner_find_sent(p_space, false)));
end;
$$;

-- POST /partners/reviews/{id}/decision (reading 6): approve publishes the
-- draft, now; refuse keeps the published version and records the reason.
-- Each writes an audit row; the owner never learns who decided (reading 8).
create function public.partner_decide(
  p_user uuid,
  p_space uuid,
  p_decision text,
  p_reason text,
  p_expected timestamptz
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
begin
  perform public.partner_require_moderate(p_user);
  v_space := public.partner_find_sent(p_space, true);

  if p_decision is null
    or p_decision not in ('approve', 'refuse')
    or (p_decision = 'approve' and p_reason is not null) then
    raise exception 'the decision is invalid'
      using errcode = 'OGA06';
  end if;

  if p_decision = 'refuse' then
    perform public.partner_check_reason(p_reason);
  end if;

  if p_expected is distinct from v_space.updated_at then
    raise exception 'the space changed since it was read'
      using errcode = 'OGA05';
  end if;

  if v_space.review_state <> 'pending' then
    raise exception 'the space is not waiting for a decision'
      using errcode = 'OGP03';
  end if;

  if p_decision = 'approve' then
    perform public.partner_copy_content(p_space, 'draft', 'published');

    update public.partner_spaces
    set review_state = 'approved',
      published_at = date_trunc('milliseconds', now()),
      updated_at = public.partner_next_updated_at(updated_at)
    where id = p_space
    returning * into v_space;
  else
    update public.partner_spaces
    set review_state = 'refused',
      refusal_reason = p_reason,
      updated_at = public.partner_next_updated_at(updated_at)
    where id = p_space
    returning * into v_space;
  end if;

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_user,
    case when p_decision = 'approve' then 'partner_approved' else 'partner_refused' end,
    v_space.owner_id,
    jsonb_build_object('spaceId', p_space, 'section', v_space.section_id, 'reason', p_reason)
  );

  return jsonb_build_object('review', public.partner_review_json(v_space));
end;
$$;

-- PUT /partners/reviews/{id}/pause (reading 6): pauses with a reason, or
-- unpauses (no reason). Asking for the state the space is already in
-- changes nothing; each change writes an audit row.
create function public.partner_set_pause(
  p_user uuid,
  p_space uuid,
  p_paused boolean,
  p_reason text,
  p_expected timestamptz
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
begin
  perform public.partner_require_moderate(p_user);
  v_space := public.partner_find_sent(p_space, true);

  if p_paused is null or (not p_paused and p_reason is not null) then
    raise exception 'the pause is invalid'
      using errcode = 'OGA06';
  end if;

  if p_paused then
    perform public.partner_check_reason(p_reason);
  end if;

  if p_expected is distinct from v_space.updated_at then
    raise exception 'the space changed since it was read'
      using errcode = 'OGA05';
  end if;

  if p_paused = v_space.paused then
    return jsonb_build_object('review', public.partner_review_json(v_space));
  end if;

  update public.partner_spaces
  set paused = p_paused,
    pause_reason = p_reason,
    paused_at = case when p_paused then date_trunc('milliseconds', now()) end,
    updated_at = public.partner_next_updated_at(updated_at)
  where id = p_space
  returning * into v_space;

  insert into public.access_audit_log (actor_id, action, target_user_id, details)
  values (
    p_user,
    case when p_paused then 'partner_paused' else 'partner_unpaused' end,
    v_space.owner_id,
    jsonb_build_object('spaceId', p_space, 'section', v_space.section_id, 'reason', p_reason)
  );

  return jsonb_build_object('review', public.partner_review_json(v_space));
end;
$$;

-- Privileges -------------------------------------------------------------------

revoke all on function public.partner_allows(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.partner_moderates(uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_require_moderate(uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_require_section(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.partner_check_limit(integer) from public, anon, authenticated, service_role;
revoke all on function public.partner_check_reason(text) from public, anon, authenticated, service_role;
revoke all on function public.partner_today() from public, anon, authenticated, service_role;
revoke all on function public.partner_next_updated_at(timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.partner_section_json(text) from public, anon, authenticated, service_role;
revoke all on function public.partner_coupon_json(public.partner_coupons) from public, anon, authenticated, service_role;
revoke all on function public.partner_content_json(uuid, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.partner_changes_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_has_changes(uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_summary_json(public.partner_spaces) from public, anon, authenticated, service_role;
revoke all on function public.partner_coupon_listing_json(public.partner_coupons) from public, anon, authenticated, service_role;
revoke all on function public.partner_own_json(public.partner_spaces) from public, anon, authenticated, service_role;
revoke all on function public.partner_review_name(public.partner_spaces) from public, anon, authenticated, service_role;
revoke all on function public.partner_owner_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_review_item_json(public.partner_spaces) from public, anon, authenticated, service_role;
revoke all on function public.partner_review_json(public.partner_spaces) from public, anon, authenticated, service_role;
revoke all on function public.partner_find_listed(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_find_own_for_update(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_find_sent(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.partner_write_content(uuid, text, jsonb, text, text) from public, anon, authenticated, service_role;
revoke all on function public.partner_copy_content(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.partner_listed(text) from public, anon, authenticated, service_role;
revoke all on function public.partner_find_own_writable(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.partner_overview(uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_list(uuid, text, text, text, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.partner_list_coupons(uuid, text, smallint, text, text, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.partner_get(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_report(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.partner_mine(uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_create(uuid, text, jsonb, text, text) from public, anon, authenticated, service_role;
revoke all on function public.partner_save_draft(uuid, uuid, jsonb, text, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.partner_submit(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.partner_discard_draft(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_reviews(uuid, text, timestamptz, text, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.partner_review_get(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.partner_decide(uuid, uuid, text, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.partner_set_pause(uuid, uuid, boolean, text, timestamptz) from public, anon, authenticated, service_role;

grant execute on function public.partner_overview(uuid) to service_role;
grant execute on function public.partner_list(uuid, text, text, text, uuid, integer) to service_role;
grant execute on function public.partner_list_coupons(uuid, text, smallint, text, text, uuid, integer) to service_role;
grant execute on function public.partner_get(uuid, uuid) to service_role;
grant execute on function public.partner_report(uuid, uuid, text) to service_role;
grant execute on function public.partner_mine(uuid) to service_role;
grant execute on function public.partner_create(uuid, text, jsonb, text, text) to service_role;
grant execute on function public.partner_save_draft(uuid, uuid, jsonb, text, text, timestamptz) to service_role;
grant execute on function public.partner_submit(uuid, uuid, timestamptz) to service_role;
grant execute on function public.partner_discard_draft(uuid, uuid) to service_role;
grant execute on function public.partner_reviews(uuid, text, timestamptz, text, uuid, integer) to service_role;
grant execute on function public.partner_review_get(uuid, uuid) to service_role;
grant execute on function public.partner_decide(uuid, uuid, text, text, timestamptz) to service_role;
grant execute on function public.partner_set_pause(uuid, uuid, boolean, text, timestamptz) to service_role;
