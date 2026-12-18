-- Parceiros (docs/decisions.md, 2026-12-18, «A space per section, by
-- function»; contracts/partners/v1, reading 11): a showcase product gets an
-- optional link, the creators' «Em destaque», and a space takes up to 6 links
-- (4 before). Additive (expand/contract): the column is nullable, so a Worker
-- before this one keeps writing products without a link and reading the
-- content (it ignores the new key); the four functions keep their signatures
-- and grants, and only carry the new column.

alter table public.partner_products
  add column url text
    constraint partner_products_url_form check (url is null or (url like 'https://_%' and char_length(url) <= 300));

comment on column public.partner_products.url is
  'The product''s optional https link (up to 300 characters), checked by the backend; null when it has none.';

alter table public.partner_links
  drop constraint partner_links_position_range,
  add constraint partner_links_position_range check (position between 1 and 6);

create or replace function public.partner_content_json(p_space uuid, p_version text, p_unexpired boolean)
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
          jsonb_build_object('id', p.id, 'name', p.name, 'description', p.description, 'url', p.url, 'photoUrl', null)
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


create or replace function public.partner_changes_json(p_space uuid)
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
        where (dp.position, dp.name, dp.description, dp.url) is distinct from (pp.position, pp.name, pp.description, pp.url)
      ),
      'removed', (select count(*) from pp where not exists (select 1 from dp where dp.id = pp.id))
    )
  );
$$;


create or replace function public.partner_write_content(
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

  insert into public.partner_products (space_id, version, id, position, name, description, url)
  select
    p_space,
    p_version,
    coalesce((x.product ->> 'id')::uuid, gen_random_uuid()),
    x.position,
    x.product ->> 'name',
    x.product ->> 'description',
    x.product ->> 'url'
  from jsonb_array_elements(p_content -> 'products') with ordinality as x (product, position);
end;
$$;


create or replace function public.partner_copy_content(p_space uuid, p_from text, p_to text)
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

  insert into public.partner_products (space_id, version, id, position, name, description, url)
  select space_id, p_to, id, position, name, description, url
  from public.partner_products where space_id = p_space and version = p_from;
end;
$$;

