-- Parceiros (20261217120000 and 20261217120100): the access by section page,
-- the fixed sections, the content limits in the tables, one space per account
-- and section, the draft and the review (save, send, approve, refuse,
-- discard), the stale write, expired coupons, the members' lists and their
-- orders, the pause and its audit rows, and the reports. Everything rolls
-- back. Runs with `supabase test db`.

begin;

select plan(100);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

-- A request's content with one coupon and one product, both new.
create function pg_temp.content(p_name text, p_percent integer, p_code text, p_valid_until text)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'name', p_name,
    'headline', 'Tendas e kits para indoor.',
    'description', 'Montamos com você.',
    'location', 'Porto Alegre, RS',
    'delivery', '',
    'tags', jsonb_build_array('Espaço de cultivo', 'Iluminação'),
    'links', jsonb_build_array(jsonb_build_object('label', 'Site', 'url', 'https://exemplo.example')),
    'coupons', jsonb_build_array(
      jsonb_build_object('id', null, 'percent', p_percent, 'code', p_code, 'scope', 'Em todo o site', 'validUntil', p_valid_until)
    ),
    'products', jsonb_build_array(jsonb_build_object('id', null, 'name', 'Tenda 80×80', 'description', 'Com janela.', 'url', 'https://exemplo.example/tenda'))
  );
$$;

-- Ana: a Novato member. Gil: Parceiro OG Lab. Edu: Empreendedor. Mara:
-- Moderador. Alice: admin.
select pg_temp.make_user('e3000000-0000-4000-8000-000000000001', 'ana.partners@example.com', 'aninha');
select pg_temp.make_user('e3000000-0000-4000-8000-000000000002', 'gil.partners@example.com', 'growboxsul');
select pg_temp.make_user('e3000000-0000-4000-8000-000000000003', 'edu.partners@example.com', 'lampadacerta');
select pg_temp.make_user('e3000000-0000-4000-8000-000000000004', 'mara.partners@example.com', 'mara');
select pg_temp.make_user('e3000000-0000-4000-8000-000000000005', 'alice.partners@example.com', 'alice');
select pg_temp.make_user('e3000000-0000-4000-8000-000000000006', 'nina.partners@example.com', null);

insert into public.user_roles (user_id, role_id) values
  ('e3000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000304'),
  ('e3000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000305'),
  ('e3000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000302'),
  ('e3000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000001'),
  ('e3000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000304');

-- The access and the sections.

select is(
  (select array_agg(id order by position) from public.partner_sections),
  array['oficiais', 'empreendedores', 'criadores'],
  'the three fixed sections, in order'
);
select is(
  (select array_agg(page_id order by position) from public.partner_sections),
  array['parceiros.oficiais', 'parceiros.empreendedores', 'parceiros.criadores'],
  'each on its catalogue page'
);
select ok(
  (public.access_decide('e3000000-0000-4000-8000-000000000001', 'parceiros.criadores', 'view') ->> 'allowed')::boolean,
  'a Novato views a section, through the area rule'
);
select ok(
  not (public.access_decide('e3000000-0000-4000-8000-000000000001', 'parceiros.oficiais', 'create-space') ->> 'allowed')::boolean
    and (public.access_decide('e3000000-0000-4000-8000-000000000002', 'parceiros.oficiais', 'create-space') ->> 'allowed')::boolean
    and not (public.access_decide('e3000000-0000-4000-8000-000000000002', 'parceiros.empreendedores', 'create-space') ->> 'allowed')::boolean,
  'create-space on a section belongs to its function alone'
);
select ok(
  (public.access_decide('e3000000-0000-4000-8000-000000000004', 'parceiros', 'moderate') ->> 'allowed')::boolean
    and not (public.access_decide('e3000000-0000-4000-8000-000000000001', 'parceiros', 'moderate') ->> 'allowed')::boolean,
  'Moderador moderates, a Novato does not'
);
select is(
  public.partner_mine('e3000000-0000-4000-8000-000000000001'),
  '{"spaces": [], "canCreateIn": []}'::jsonb,
  'a member with no function has no space and can create none'
);
select is(
  public.partner_mine('e3000000-0000-4000-8000-000000000003'),
  '{"spaces": [], "canCreateIn": [{"id": "empreendedores", "name": "Empreendedores"}]}'::jsonb,
  'an Empreendedor can create in «Empreendedores» (mine.none.json)'
);
select is(
  public.partner_overview('e3000000-0000-4000-8000-000000000001'),
  '{"sections": [
    {"id": "oficiais", "name": "Parceiros OG Lab", "partnerCount": 0, "partners": []},
    {"id": "empreendedores", "name": "Empreendedores", "partnerCount": 0, "partners": []},
    {"id": "criadores", "name": "Criadores de conteúdo", "partnerCount": 0, "partners": []}
  ], "couponCount": 0, "coupons": []}'::jsonb,
  'an empty overview lists the three sections (overview.empty.json)'
);

-- Creating.

select throws_ok(
  $$ select public.partner_create('e3000000-0000-4000-8000-000000000001', 'oficiais', pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), 'growbox sul', 'growbox sul') $$,
  'OGA01',
  null,
  'a member without the function cannot create a space'
);
select throws_ok(
  $$ select public.partner_create('e3000000-0000-4000-8000-000000000002', 'outra', pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), 'growbox sul', 'growbox sul') $$,
  'OGA06',
  null,
  'an unknown section is invalid input'
);
select throws_ok(
  $$ select public.partner_create('e3000000-0000-4000-8000-000000000006', 'oficiais', pg_temp.content('Sem Nome', 10, 'OGLAB10', null), 'sem nome', 'sem nome') $$,
  'OGD01',
  null,
  'an account without a nickname cannot create a space (nickname-required.json)'
);

create temporary table spaces (name text primary key, id uuid, body jsonb) on commit drop;
insert into spaces
select 'growbox', (b #>> '{id}')::uuid, b
from (
  select public.partner_create(
    'e3000000-0000-4000-8000-000000000002',
    'oficiais',
    pg_temp.content('Growbox Sul', 10, 'OGLAB10', null),
    'growbox sul',
    'growbox sul tendas e kits para indoor. espaco de cultivo iluminacao'
  ) as b
) x;

select is(
  (select body - '{id,updatedAt,draft}'::text[] from spaces where name = 'growbox'),
  '{"section": {"id": "oficiais", "name": "Parceiros OG Lab"}, "published": null, "reviewState": "editing",
    "submittedAt": null, "refusalReason": null, "paused": false, "pauseReason": null}'::jsonb,
  'a new space is editing and unpublished (own-space.created.json)'
);
select is(
  (select (body #> '{draft}') - '{coupons,products}'::text[] from spaces where name = 'growbox'),
  '{"name": "Growbox Sul", "headline": "Tendas e kits para indoor.", "description": "Montamos com você.",
    "location": "Porto Alegre, RS", "delivery": "", "tags": ["Espaço de cultivo", "Iluminação"], "imageUrl": null,
    "links": [{"label": "Site", "url": "https://exemplo.example"}]}'::jsonb,
  'its draft holds the content, with no image'
);
select ok(
  (select (body #>> '{draft,coupons,0,id}') is not null
      and (body #> '{draft,coupons,0}') - 'id' = '{"percent": 10, "code": "OGLAB10", "scope": "Em todo o site", "validUntil": null}'::jsonb
      and (body #> '{draft,products,0}') - 'id' = '{"name": "Tenda 80×80", "description": "Com janela.", "url": "https://exemplo.example/tenda", "photoUrl": null}'::jsonb
   from spaces where name = 'growbox'),
  'a new coupon and product get an id; the product has no price and a null photo'
);
select throws_ok(
  $$ select public.partner_create('e3000000-0000-4000-8000-000000000002', 'oficiais', pg_temp.content('Outro', 10, 'OGLAB10', null), 'outro', 'outro') $$,
  'OGP01',
  null,
  'one space per account and section (space-exists.json)'
);
select is(
  public.partner_mine('e3000000-0000-4000-8000-000000000002') -> 'canCreateIn',
  '[]'::jsonb,
  'the section where the account has a space is no longer offered'
);
select throws_ok(
  $$ select public.partner_get('e3000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox')) $$,
  'OGA02',
  null,
  'an unpublished space is not found by members'
);
select throws_ok(
  $$ select public.partner_review_get('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'growbox')) $$,
  'OGA02',
  null,
  'a space never sent is not found by the moderation'
);

-- The tables keep the contract's limits.

select throws_ok(
  $$ insert into public.partner_spaces (section_id, owner_id, review_state) values ('criadores', 'e3000000-0000-4000-8000-000000000001', 'pending') $$,
  '23514',
  null,
  'a pending space has a sending'
);
select throws_ok(
  $$ insert into public.partner_spaces (section_id, owner_id, review_state, submitted_at) values ('criadores', 'e3000000-0000-4000-8000-000000000001', 'refused', now()) $$,
  '23514',
  null,
  'a refused space has a reason'
);
select throws_ok(
  $$ insert into public.partner_spaces (section_id, owner_id, review_state, submitted_at) values ('criadores', 'e3000000-0000-4000-8000-000000000001', 'approved', now()) $$,
  '23514',
  null,
  'an approved space is published'
);
select throws_ok(
  $$ insert into public.partner_spaces (section_id, owner_id, submitted_at, paused, paused_at) values ('criadores', 'e3000000-0000-4000-8000-000000000001', now(), true, now()) $$,
  '23514',
  null,
  'a pause has a reason'
);
select throws_ok(
  $$ insert into public.partner_spaces (section_id, owner_id, paused, pause_reason, paused_at) values ('criadores', 'e3000000-0000-4000-8000-000000000001', true, 'Motivo.', now()) $$,
  '23514',
  null,
  'only a space sent can be paused'
);
select throws_ok(
  $$ insert into public.partner_spaces (section_id, owner_id, review_state, submitted_at, refusal_reason) values ('criadores', 'e3000000-0000-4000-8000-000000000001', 'refused', now(), repeat('a', 501)) $$,
  '23514',
  null,
  'a reason holds at most 500 characters'
);
select throws_ok(
  $$ insert into public.partner_spaces (section_id, owner_id, review_state) values ('criadores', 'e3000000-0000-4000-8000-000000000001', 'draft') $$,
  '23514',
  null,
  'the review states are the contract''s four'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       pg_temp.content('G', 10, 'OGLAB10', null), 'g', 'g', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23514',
  null,
  'a name holds 2 to 60 characters'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       pg_temp.content('Growbox Sul', 101, 'OGLAB10', null), 'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23514',
  null,
  'a percent runs from 1 to 100'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       pg_temp.content('Growbox Sul', 10, 'oglab10', null), 'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23514',
  null,
  'a code is A-Z and 0-9 alone'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       pg_temp.content('Growbox Sul', 10, 'OG', null), 'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23514',
  null,
  'of 3 to 20 characters'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       jsonb_set(pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), '{coupons,1}',
         '{"id": null, "percent": 5, "code": "OGLAB10", "scope": "Outro", "validUntil": null}'),
       'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23505',
  null,
  'a code is distinct in the space'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       jsonb_set(pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), '{tags}', '["a1", "a2", "a3", "a4", "a5", "a6"]'),
       'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23514',
  null,
  'at most 5 tags'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       jsonb_set(pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), '{tags}', '["Luz", "Luz"]'),
       'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23505',
  null,
  'distinct tags'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       jsonb_set(pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), '{links,0,url}', '"http://exemplo.example"'),
       'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23514',
  null,
  'a link is an https:// address'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       jsonb_set(pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), '{links}',
         (select jsonb_agg(jsonb_build_object('label', 'L' || i, 'url', 'https://l' || i || '.example')) from generate_series(1, 7) i)),
       'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23514',
  null,
  'at most 6 links'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       jsonb_set(pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), '{products,0,url}', '"http://exemplo.example/tenda"'),
       'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23514',
  null,
  'a product''s link is an https:// address'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       jsonb_set(pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), '{coupons}',
         (select jsonb_agg(jsonb_build_object('id', null, 'percent', 5, 'code', 'CODE' || i, 'scope', 'Tudo', 'validUntil', null)) from generate_series(1, 11) i)),
       'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23514',
  null,
  'at most 10 coupons'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       jsonb_set(pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), '{products}',
         (select jsonb_agg(jsonb_build_object('id', null, 'name', 'P' || i, 'description', '')) from generate_series(1, 31) i)),
       'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23514',
  null,
  'at most 30 products'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       jsonb_set(pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), '{products,0,description}', to_jsonb(repeat('a', 201))),
       'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  '23514',
  null,
  'a product''s description holds at most 200 characters'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       jsonb_set(pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), '{coupons,0,id}', '"00000000-0000-4000-8000-00000000dead"'),
       'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  'OGA06',
  null,
  'an id that names nothing of this space is invalid input'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), 'growbox sul', 'growbox sul', '2020-01-01T00:00:00Z') $$,
  'OGA05',
  null,
  'a save from an old read is stale'
);
select throws_ok(
  $$ select public.partner_save_draft('e3000000-0000-4000-8000-000000000003', (select id from spaces where name = 'growbox'),
       pg_temp.content('Growbox Sul', 10, 'OGLAB10', null), 'growbox sul', 'growbox sul', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  'OGA02',
  null,
  'another account''s space is not found'
);

-- Sending and the review.

select is(
  public.partner_submit('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'), (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) ->> 'reviewState',
  'pending',
  'sending a new space makes it pending'
);
update spaces set body = (public.partner_mine('e3000000-0000-4000-8000-000000000002') #> '{spaces,0}') where name = 'growbox';

select is(
  (select body ->> 'submittedAt' from spaces where name = 'growbox') is not null
    and (select body ->> 'submittedAt' from spaces where name = 'growbox') = (select body ->> 'updatedAt' from spaces where name = 'growbox'),
  true,
  'with the sending''s instant'
);
select is(
  public.partner_submit('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'), (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')),
  (select body from spaces where name = 'growbox'),
  'a sending while pending changes nothing'
);
select throws_ok(
  $$ select public.partner_reviews('e3000000-0000-4000-8000-000000000001', 'pending', null, null, null, 21) $$,
  'OGA01',
  null,
  'a member cannot read the review queue'
);
select is(
  public.partner_reviews('e3000000-0000-4000-8000-000000000004', 'pending', null, null, null, 21) - 'reviews',
  '{"counts": {"pending": 1, "paused": 0, "all": 1}}'::jsonb,
  'the queue counts the sending'
);
select is(
  (public.partner_reviews('e3000000-0000-4000-8000-000000000004', 'pending', null, null, null, 21) #> '{reviews,0}') - '{id,submittedAt,updatedAt,pausedAt}'::text[],
  '{"section": {"id": "oficiais", "name": "Parceiros OG Lab"}, "name": "Growbox Sul", "owner": {"nickname": "growboxsul"},
    "reviewState": "pending", "paused": false,
    "changes": {"isNew": true, "profile": false, "links": false, "coupons": {"added": 1, "changed": 0, "removed": 0}, "products": {"added": 1, "changed": 0, "removed": 0}}}'::jsonb,
  'a review item names the owner by nickname and says what the sending adds'
);
select is(
  public.partner_reviews('e3000000-0000-4000-8000-000000000004', 'pending', null, null, null, 21) #> '{reviews,0,pausedAt}',
  'null'::jsonb,
  'an entry of the queue holds pausedAt, null while the space is not paused (20261218120000)'
);
select throws_ok(
  $$ select public.partner_decide('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'growbox'), 'approve', 'Motivo.', (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  'OGA06',
  null,
  'an approval takes no reason'
);
select throws_ok(
  $$ select public.partner_decide('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'growbox'), 'refuse', null, (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  'OGA06',
  null,
  'a refusal needs one'
);
select throws_ok(
  $$ select public.partner_decide('e3000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox'), 'approve', null, (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  'OGA01',
  null,
  'a member cannot decide'
);

create temporary table decided (body jsonb) on commit drop;
insert into decided
select public.partner_decide('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'growbox'), 'approve', null, (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox'));

select is(
  (select (body #> '{review}') - '{id,section,owner,submittedAt,updatedAt,published}'::text[] from decided),
  '{"reviewState": "approved", "paused": false, "pauseReason": null, "proposed": null, "changes": null}'::jsonb,
  'an approval publishes the draft'
);
select is(
  (select body #> '{review,published}' from decided),
  (select body -> 'draft' from spaces where name = 'growbox'),
  'the published version is the draft, ids kept'
);
select is(
  (select action || ' ' || (details ->> 'section') from public.access_audit_log
   where actor_id = 'e3000000-0000-4000-8000-000000000004' and target_user_id = 'e3000000-0000-4000-8000-000000000002'),
  'partner_approved oficiais',
  'and writes an audit row'
);
select throws_ok(
  $$ select public.partner_decide('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'growbox'), 'approve', null, (select (body #>> '{review,updatedAt}')::timestamptz from decided)) $$,
  'OGP03',
  null,
  'a decision on a space not pending is refused (not-pending.json)'
);
select throws_ok(
  $$ select public.partner_decide('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'growbox'), 'approve', null, (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  'OGA05',
  null,
  'a decision from an old read is stale'
);
update spaces set body = (public.partner_mine('e3000000-0000-4000-8000-000000000002') #> '{spaces,0}') where name = 'growbox';
select throws_ok(
  $$ select public.partner_submit('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'), (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')) $$,
  'OGP02',
  null,
  'an approved draft has nothing to send (nothing-to-submit.json)'
);

-- Members read the published space.

select is(
  public.partner_get('e3000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox')) #> '{partner,can}',
  '{"report": true, "edit": false, "moderate": false}'::jsonb,
  'a member may report it'
);
select is(
  public.partner_get('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox')) #> '{partner,can}',
  '{"report": false, "edit": true, "moderate": false}'::jsonb,
  'its owner may edit it'
);
select is(
  public.partner_get('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'growbox')) #> '{partner,can,moderate}',
  'true'::jsonb,
  'the moderation may moderate it'
);

-- The owner edits again: a new coupon expired yesterday in São Paulo, the
-- old one with a new percent, a product changed and one added.
create temporary table edited (body jsonb) on commit drop;
insert into edited
select public.partner_save_draft(
  'e3000000-0000-4000-8000-000000000002',
  (select id from spaces where name = 'growbox'),
  (select jsonb_build_object(
     'name', 'Growbox Sul',
     'headline', 'Tendas, exaustores e kits.',
     'description', 'Montamos com você.',
     'location', 'Porto Alegre, RS',
     'delivery', '',
     'tags', jsonb_build_array('Espaço de cultivo', 'Iluminação'),
     'links', jsonb_build_array(jsonb_build_object('label', 'Site', 'url', 'https://exemplo.example')),
     'coupons', jsonb_build_array(
       jsonb_build_object('id', body #>> '{draft,coupons,0,id}', 'percent', 12, 'code', 'OGLAB10', 'scope', 'Em todo o site', 'validUntil', null),
       jsonb_build_object('id', null, 'percent', 50, 'code', 'VENCIDO', 'scope', 'Ontem', 'validUntil', to_char(public.partner_today() - 1, 'YYYY-MM-DD')),
       jsonb_build_object('id', null, 'percent', 30, 'code', 'HOJE30', 'scope', 'Hoje', 'validUntil', to_char(public.partner_today(), 'YYYY-MM-DD'))
     ),
     'products', jsonb_build_array(
       jsonb_build_object('id', body #>> '{draft,products,0,id}', 'name', 'Tenda 80×80', 'description', 'Com janela.', 'url', 'https://exemplo.example/tenda-80'),
       jsonb_build_object('id', null, 'name', 'Timer', 'description', '', 'url', null)
     )
   ) from spaces where name = 'growbox'),
  'growbox sul',
  'growbox sul tendas, exaustores e kits. espaco de cultivo iluminacao',
  (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'growbox')
);

select is(
  (select body ->> 'reviewState' from edited),
  'editing',
  'a save makes the space editing'
);
select is(
  public.partner_get('e3000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox')) #>> '{partner,headline}',
  'Tendas e kits para indoor.',
  'and members still see the published version'
);
select is(
  public.partner_get('e3000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox')) #>> '{partner,products,0,url}',
  'https://exemplo.example/tenda',
  'the published product keeps its link'
);
select is(
  (select jsonb_array_length(body #> '{draft,coupons}') from edited),
  3,
  'the owner''s draft keeps the expired coupon'
);
select is(
  public.partner_submit('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'), (select (body ->> 'updatedAt')::timestamptz from edited)) ->> 'reviewState',
  'pending',
  'the edited draft is sent'
);
select is(
  public.partner_review_get('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'growbox')) #> '{review,changes}',
  '{"isNew": false, "profile": true, "links": false, "coupons": {"added": 2, "changed": 1, "removed": 0}, "products": {"added": 1, "changed": 1, "removed": 0}}'::jsonb,
  'the review says what changed, matched by id, a new link counting as a change'
);
select is(
  public.partner_review_get('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'growbox')) #> '{review,proposed,products}' -> 0 ->> 'url',
  'https://exemplo.example/tenda-80',
  'the proposed product carries its new link'
);
select is(
  public.partner_review_get('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'growbox')) #>> '{review,proposed,headline}',
  'Tendas, exaustores e kits.',
  'and shows the proposed content beside the published one'
);

select is(
  public.partner_decide(
    'e3000000-0000-4000-8000-000000000004',
    (select id from spaces where name = 'growbox'),
    'refuse',
    'O cupom VENCIDO já expirou.',
    (select (public.partner_mine('e3000000-0000-4000-8000-000000000002') #>> '{spaces,0,updatedAt}')::timestamptz)
  ) #>> '{review,reviewState}',
  'refused',
  'a refusal keeps the published version'
);
select is(
  (public.partner_mine('e3000000-0000-4000-8000-000000000002') #> '{spaces,0}') - '{id,section,published,draft,submittedAt,updatedAt}'::text[],
  '{"reviewState": "refused", "refusalReason": "O cupom VENCIDO já expirou.", "paused": false, "pauseReason": null}'::jsonb,
  'the owner sees the reason, never who decided'
);
select is(
  public.partner_reviews('e3000000-0000-4000-8000-000000000004', 'all', null, null, null, 21) #>> '{reviews,0,name}',
  'Growbox Sul',
  'the queue''s «Todos» lists every space ever sent'
);

-- The owner sends again, and it is approved: members see the unexpired
-- coupons alone, and the best of them.
select is(
  public.partner_submit('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
    (select (public.partner_mine('e3000000-0000-4000-8000-000000000002') #>> '{spaces,0,updatedAt}')::timestamptz)) ->> 'reviewState',
  'pending',
  'a refused draft can be sent again'
);
select is(
  public.partner_decide('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'growbox'), 'approve', null,
    (select (public.partner_mine('e3000000-0000-4000-8000-000000000002') #>> '{spaces,0,updatedAt}')::timestamptz)) #>> '{review,reviewState}',
  'approved',
  'and approved'
);
select is(
  (select array_agg(c ->> 'code') from jsonb_array_elements(
    public.partner_get('e3000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox')) #> '{partner,coupons}') c),
  array['OGLAB10', 'HOJE30'],
  'an expired coupon leaves the members'' page; one ending today stays'
);

-- A second partner, in «Empreendedores».
insert into spaces
select 'lampada', (b #>> '{id}')::uuid, b
from (
  select public.partner_create(
    'e3000000-0000-4000-8000-000000000003',
    'empreendedores',
    pg_temp.content('Lâmpada Certa', 30, 'LUZOG30', null),
    'lampada certa',
    'lampada certa tendas e kits para indoor. espaco de cultivo iluminacao'
  ) as b
) x;
select public.partner_submit('e3000000-0000-4000-8000-000000000003', (select id from spaces where name = 'lampada'), (select (body ->> 'updatedAt')::timestamptz from spaces where name = 'lampada'));
select public.partner_decide('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'lampada'), 'approve', null,
  (select (public.partner_mine('e3000000-0000-4000-8000-000000000003') #>> '{spaces,0,updatedAt}')::timestamptz));

select is(
  public.partner_overview('e3000000-0000-4000-8000-000000000001') #> '{sections,0,partners,0,bestCoupon}',
  '{"percent": 30, "code": "HOJE30"}'::jsonb,
  'the best coupon is the unexpired one with the highest percent'
);
select is(
  (select array_agg(format('%s %s %s', s ->> 'id', s ->> 'partnerCount', jsonb_array_length(s -> 'partners')))
   from jsonb_array_elements(public.partner_overview('e3000000-0000-4000-8000-000000000001') -> 'sections') s),
  array['oficiais 1 1', 'empreendedores 1 1', 'criadores 0 0'],
  'the overview counts each section''s partners'
);
select is(
  (select array_agg(format('%s %s %s', c ->> 'percent', c #>> '{partner,name}', c ->> 'code'))
   from jsonb_array_elements(public.partner_overview('e3000000-0000-4000-8000-000000000001') -> 'coupons') c),
  array['30 Growbox Sul HOJE30', '30 Lâmpada Certa LUZOG30', '12 Growbox Sul OGLAB10'],
  'the overview''s coupons: highest percent, then the partner''s name, then the code'
);
select is(
  (public.partner_overview('e3000000-0000-4000-8000-000000000001') ->> 'couponCount')::integer,
  3,
  'and counts the unexpired ones'
);
select is(
  (select array_agg(p ->> 'name') from jsonb_array_elements(public.partner_list('e3000000-0000-4000-8000-000000000001', null, '', null, null, 21) -> 'partners') p),
  array['Growbox Sul', 'Lâmpada Certa'],
  'the partners list goes by name'
);
select is(
  (select array_agg(p ->> 'name') from jsonb_array_elements(
    public.partner_list('e3000000-0000-4000-8000-000000000001', null, '', 'growbox sul', (select id from spaces where name = 'growbox'), 21) -> 'partners') p),
  array['Lâmpada Certa'],
  'after its cursor'
);
select is(
  (select array_agg(p ->> 'name') from jsonb_array_elements(public.partner_list('e3000000-0000-4000-8000-000000000001', null, 'exaustores', null, null, 21) -> 'partners') p),
  array['Growbox Sul'],
  'the search matches the folded name, headline and tags'
);
select is(
  (select array_agg(p ->> 'name') from jsonb_array_elements(public.partner_list('e3000000-0000-4000-8000-000000000001', 'empreendedores', '', null, null, 21) -> 'partners') p),
  array['Lâmpada Certa'],
  'a section keeps its own'
);
select is(
  (select array_agg(c ->> 'code') from jsonb_array_elements(
    public.partner_list_coupons('e3000000-0000-4000-8000-000000000001', null, 30::smallint, 'growbox sul', 'HOJE30', (select id from spaces where name = 'growbox'), 21) -> 'coupons') c),
  array['LUZOG30', 'OGLAB10'],
  'the coupons list pages the same order'
);

-- The pause.

select throws_ok(
  $$ select public.partner_set_pause('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'lampada'), true, null,
       (select (public.partner_mine('e3000000-0000-4000-8000-000000000003') #>> '{spaces,0,updatedAt}')::timestamptz)) $$,
  'OGA06',
  null,
  'a pause needs a reason'
);
select is(
  public.partner_set_pause('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'lampada'), true, 'Link quebrado.',
    (select (public.partner_mine('e3000000-0000-4000-8000-000000000003') #>> '{spaces,0,updatedAt}')::timestamptz)) #> '{review}' ->> 'pauseReason',
  'Link quebrado.',
  'the moderation pauses a space with a reason'
);
select throws_ok(
  $$ select public.partner_get('e3000000-0000-4000-8000-000000000001', (select id from spaces where name = 'lampada')) $$,
  'OGA02',
  null,
  'a paused space is not found by members'
);
select is(
  (select array_agg(s ->> 'partnerCount') from jsonb_array_elements(public.partner_overview('e3000000-0000-4000-8000-000000000001') -> 'sections') s),
  array['1', '0', '0'],
  'and leaves the lists'
);
select is(
  public.partner_reviews('e3000000-0000-4000-8000-000000000004', 'paused', null, null, null, 21) -> 'counts',
  '{"pending": 0, "paused": 1, "all": 2}'::jsonb,
  'the queue counts it as paused'
);
select is(
  public.partner_reviews('e3000000-0000-4000-8000-000000000004', 'paused', null, null, null, 21) #>> '{reviews,0,pausedAt}',
  (select public.access_instant(paused_at) from public.partner_spaces where id = (select id from spaces where name = 'lampada')),
  'a paused entry holds the instant it was paused, which the cursor carries'
);
select is(
  jsonb_array_length(public.partner_reviews('e3000000-0000-4000-8000-000000000004', 'paused',
    (select paused_at from public.partner_spaces where id = (select id from spaces where name = 'lampada')), null,
    (select id from spaces where name = 'lampada'), 21) -> 'reviews'),
  0,
  'and the page after that cursor leaves it out'
);
select is(
  public.partner_set_pause('e3000000-0000-4000-8000-000000000004', (select id from spaces where name = 'lampada'), false, null,
    (select (public.partner_mine('e3000000-0000-4000-8000-000000000003') #>> '{spaces,0,updatedAt}')::timestamptz)) #> '{review,paused}',
  'false'::jsonb,
  'and unpauses it'
);
select is(
  (select array_agg(action order by id) from public.access_audit_log where action like 'partner_%'),
  array['partner_approved', 'partner_refused', 'partner_approved', 'partner_approved', 'partner_paused', 'partner_unpaused'],
  'every decision and pause wrote an audit row'
);

-- Reports.

select throws_ok(
  $$ select public.partner_report('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'), 'Meu próprio.') $$,
  'OGA01',
  null,
  'the owner cannot report their own space'
);
select throws_ok(
  $$ select public.partner_report('e3000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox'), repeat('a', 501)) $$,
  'OGA06',
  null,
  'a report holds 1 to 500 characters'
);
select public.partner_report('e3000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox'), 'O cupom não funciona.');
select public.partner_report('e3000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox'), 'De novo.');
select is(
  (select array_agg(text) from public.partner_reports),
  array['O cupom não funciona.'],
  'one open report per reader and space: a repeat changes nothing'
);

-- Discarding, and a lost function.

select is(
  (public.partner_save_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
     pg_temp.content('Growbox Norte', 10, 'NORTE10', null), 'growbox norte', 'growbox norte',
     (select (public.partner_mine('e3000000-0000-4000-8000-000000000002') #>> '{spaces,0,updatedAt}')::timestamptz)) #>> '{draft,name}'),
  'Growbox Norte',
  'the owner saves another draft'
);
select public.partner_discard_draft('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'));
select is(
  (select format('%s %s', s ->> 'reviewState', (s -> 'draft') = (s -> 'published'))
   from jsonb_array_elements(public.partner_mine('e3000000-0000-4000-8000-000000000002') -> 'spaces') s),
  'approved t',
  'discarding goes back to the published version'
);

delete from public.user_roles where user_id = 'e3000000-0000-4000-8000-000000000002';
select throws_ok(
  $$ select public.partner_submit('e3000000-0000-4000-8000-000000000002', (select id from spaces where name = 'growbox'),
       (select (public.partner_mine('e3000000-0000-4000-8000-000000000002') #>> '{spaces,0,updatedAt}')::timestamptz)) $$,
  'OGA01',
  null,
  'an owner who lost the function cannot write'
);
select is(
  jsonb_array_length(public.partner_mine('e3000000-0000-4000-8000-000000000002') -> 'spaces'),
  1,
  'but still reads the space'
);

insert into spaces
select 'criador', (b #>> '{id}')::uuid, b
from (
  select public.partner_create('e3000000-0000-4000-8000-000000000005', 'criadores', pg_temp.content('Lupa Botânica', 10, 'LUPA10', null) || '{"coupons": [], "products": []}'::jsonb, 'lupa botanica', 'lupa botanica') as b
) x;
select public.partner_discard_draft('e3000000-0000-4000-8000-000000000005', (select id from spaces where name = 'criador'));
select is(
  (select count(*)::integer from public.partner_spaces where owner_id = 'e3000000-0000-4000-8000-000000000005'),
  0,
  'discarding a space never published deletes it'
);

select * from finish();

rollback;
