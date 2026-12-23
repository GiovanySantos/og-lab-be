-- Partner reports in the admins' report queue (20261218130000; diaries v1,
-- readings chosen 17): report_admin_list holds the message entries and one
-- entry per published partner space with open reports; ignore and pause close
-- them, each with its audit row, and pause pauses the space unless it is
-- already paused; report_admin_queue stays as it was for the Worker before.
-- Everything rolls back. Runs with `supabase test db`.

begin;

select plan(42);

create function pg_temp.make_user(p_id uuid, p_email text, p_nickname text)
returns void
language sql
as $$
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  values (p_id, p_email, '{"provider":"email","display_name":"Pessoa"}'::jsonb, now(), now(), now());
  insert into public.account_status (user_id, is_active) values (p_id, true);
  insert into public.profiles (user_id, nickname) select p_id, p_nickname where p_nickname is not null;
$$;

-- Creates, sends and approves a space (Mara moderates); returns its id.
create function pg_temp.publish(p_owner uuid, p_section text, p_name text)
returns uuid
language plpgsql
as $$
declare
  v_body jsonb;
  v_id uuid;
begin
  v_body := public.partner_create(
    p_owner,
    p_section,
    jsonb_build_object(
      'name', p_name,
      'headline', 'Tudo para o cultivo.',
      'description', 'Atendemos todo o Brasil.',
      'location', '',
      'delivery', '',
      'tags', jsonb_build_array('Cultivo'),
      'links', jsonb_build_array(jsonb_build_object('label', 'Site', 'url', 'https://exemplo.example')),
      'coupons', jsonb_build_array(),
      'products', jsonb_build_array()
    ),
    lower(p_name),
    lower(p_name)
  );
  v_id := (v_body ->> 'id')::uuid;
  v_body := public.partner_submit(p_owner, v_id, (v_body ->> 'updatedAt')::timestamptz);
  perform public.partner_decide('f4000000-0000-4000-8000-000000000004', v_id, 'approve', null, (v_body ->> 'updatedAt')::timestamptz);

  return v_id;
end;
$$;

-- Alice: admin. Gil: Parceiro OG Lab. Edu: Empreendedor, whose nickname is
-- gone once his space exists (below). Mara:
-- Moderador. Ana and Zé (no nickname): Novato members.
select pg_temp.make_user('f4000000-0000-4000-8000-000000000001', 'alice.preports@example.com', 'alice');
select pg_temp.make_user('f4000000-0000-4000-8000-000000000002', 'gil.preports@example.com', 'growboxsul');
select pg_temp.make_user('f4000000-0000-4000-8000-000000000003', 'edu.preports@example.com', 'tabacaria.ponto');
select pg_temp.make_user('f4000000-0000-4000-8000-000000000004', 'mara.preports@example.com', 'mara');
select pg_temp.make_user('f4000000-0000-4000-8000-000000000005', 'ana.preports@example.com', 'aninha');
select pg_temp.make_user('f4000000-0000-4000-8000-000000000006', 'ze.preports@example.com', null);

insert into public.user_roles (user_id, role_id) values
  ('f4000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001'),
  ('f4000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000304'),
  ('f4000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000305'),
  ('f4000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000302');

create temporary table spaces (name text primary key, id uuid) on commit drop;
insert into spaces values
  ('growbox', pg_temp.publish('f4000000-0000-4000-8000-000000000002', 'oficiais', 'Growbox Sul')),
  ('ponto', pg_temp.publish('f4000000-0000-4000-8000-000000000003', 'empreendedores', 'Tabacaria Ponto'));

-- A space needs a nickname to be created (20261218140000); Edu's profile is
-- removed afterwards, as for a space created before that rule, so the queue
-- still shows how it names an owner without one.
delete from public.profiles where user_id = 'f4000000-0000-4000-8000-000000000003';

-- A diary message, reported too, now (the newest).
create temporary table diary (id uuid) on commit drop;
insert into diary
select (public.diary_create('f4000000-0000-4000-8000-000000000005', 'Indoor', array['Skunk'], 'members', E'indoor\nskunk') ->> 'id')::uuid;
create temporary table diary_message (id uuid) on commit drop;
insert into diary_message
select (public.diary_post_message('f4000000-0000-4000-8000-000000000005', (select id from diary), 'Que vigor!') ->> 'id')::uuid;
select public.diary_report_message('f4000000-0000-4000-8000-000000000002', (select id from diary), (select id from diary_message));

select public.partner_report('f4000000-0000-4000-8000-000000000005', (select id from spaces where name = 'growbox'), 'O cupom não funciona.');
select public.partner_report('f4000000-0000-4000-8000-000000000006', (select id from spaces where name = 'growbox'), 'O link leva a uma página que não existe.');
select public.partner_report('f4000000-0000-4000-8000-000000000005', (select id from spaces where name = 'ponto'), 'Ninguém responde.');

-- Fixed instants, since now() is the transaction's: Growbox Sul's two
-- reports, then Tabacaria Ponto's, all before the diary message's.
update public.partner_reports set reported_at = '2026-12-04T15:20:00Z'
where space_id = (select id from spaces where name = 'growbox') and reporter_id = 'f4000000-0000-4000-8000-000000000005';
update public.partner_reports set reported_at = '2026-12-04T18:05:00Z'
where space_id = (select id from spaces where name = 'growbox') and reporter_id = 'f4000000-0000-4000-8000-000000000006';
update public.partner_reports set reported_at = '2026-12-03T09:00:00Z'
where space_id = (select id from spaces where name = 'ponto');

-- The queue.

select throws_ok(
  $$ select public.report_admin_list('f4000000-0000-4000-8000-000000000004') $$,
  'OGA01',
  null,
  'a moderator who is not an admin may not read the queue'
);
select is(
  (
    select array_agg(coalesce(e ->> 'messageId', e #>> '{partner,id}') order by n)
    from jsonb_array_elements(public.report_admin_list('f4000000-0000-4000-8000-000000000001') -> 'reports') with ordinality as x(e, n)
  ),
  array[
    (select id::text from diary_message),
    (select id::text from spaces where name = 'growbox'),
    (select id::text from spaces where name = 'ponto')
  ],
  'one entry per reported message and per reported space, the most recently reported first'
);
select is(
  (
    select e
    from jsonb_array_elements(public.report_admin_list('f4000000-0000-4000-8000-000000000001') -> 'reports') e
    where e #>> '{partner,id}' = (select id::text from spaces where name = 'growbox')
  ),
  jsonb_build_object(
    'source', 'partner',
    'partner', jsonb_build_object(
      'id', (select id from spaces where name = 'growbox'),
      'name', 'Growbox Sul',
      'section', jsonb_build_object('id', 'oficiais', 'name', 'Parceiros OG Lab'),
      'paused', false
    ),
    'owner', jsonb_build_object('nickname', 'growboxsul'),
    'firstReportedAt', '2026-12-04T15:20:00.000Z',
    'lastReportedAt', '2026-12-04T18:05:00.000Z',
    'reports', jsonb_build_array(
      jsonb_build_object('reporter', 'aninha', 'text', 'O cupom não funciona.', 'reportedAt', '2026-12-04T15:20:00.000Z'),
      jsonb_build_object('reporter', null, 'text', 'O link leva a uma página que não existe.', 'reportedAt', '2026-12-04T18:05:00.000Z')
    )
  ),
  'a partner entry names the space, its section, its owner and every report, oldest first; a reporter without a nickname is null'
);
select is(
  (
    select e -> 'owner'
    from jsonb_array_elements(public.report_admin_list('f4000000-0000-4000-8000-000000000001') -> 'reports') e
    where e #>> '{partner,id}' = (select id::text from spaces where name = 'ponto')
  ),
  '{"nickname": null}'::jsonb,
  'an owner without a nickname is null'
);
select is(
  (
    select e ->> 'source'
    from jsonb_array_elements(public.report_admin_list('f4000000-0000-4000-8000-000000000001') -> 'reports') e
    where e ? 'messageId'
  ),
  'diary',
  'a message entry is as report_admin_queue writes it'
);
select is(
  (select array_agg(e ->> 'source') from jsonb_array_elements(public.report_admin_queue('f4000000-0000-4000-8000-000000000001') -> 'reports') e),
  array['diary'],
  'report_admin_queue, now a helper of report_admin_list, lists messages alone'
);

-- Actions that do not apply.

select throws_ok(
  $$ select public.report_admin_delete_message('f4000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox')) $$,
  'OGA02',
  null,
  'delete-message on a partner space is not found'
);
select throws_ok(
  $$ select public.report_admin_suspend('f4000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox'), '7d', 'Golpe.', false) $$,
  'OGA02',
  null,
  'suspend on a partner space is not found'
);
select throws_ok(
  $$ select public.report_admin_pause('f4000000-0000-4000-8000-000000000001', (select id from diary_message), 'Golpe.') $$,
  'OGA02',
  null,
  'pause on a message is not found'
);
select throws_ok(
  $$ select public.report_admin_pause('f4000000-0000-4000-8000-000000000001', 'f4000000-0000-4000-8000-0000000000ff', 'Golpe.') $$,
  'OGA02',
  null,
  'pause on an unknown id is not found'
);
select throws_ok(
  $$ select public.report_admin_pause('f4000000-0000-4000-8000-000000000004', (select id from spaces where name = 'growbox'), 'Golpe.') $$,
  'OGA01',
  null,
  'a moderator who is not an admin may not pause from the queue'
);
select throws_ok(
  $$ select public.report_admin_ignore('f4000000-0000-4000-8000-000000000005', (select id from spaces where name = 'growbox')) $$,
  'OGA01',
  null,
  'nor may a member ignore'
);
select throws_ok(
  $$ select public.report_admin_pause('f4000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox'), '') $$,
  'OGA06',
  null,
  'an empty reason is refused'
);
select throws_ok(
  $$ select public.report_admin_pause('f4000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox'), repeat('a', 501)) $$,
  'OGA06',
  null,
  'and so is one past 500 characters'
);
select is(
  (select count(*)::integer from public.partner_reports where resolved_at is null),
  3,
  'nothing was closed'
);

-- Pausing.

select is(
  public.report_admin_pause('f4000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox'), 'Cupom vencido.'),
  1,
  'an admin pauses a reported space'
);
select is(
  (select paused and pause_reason = 'Cupom vencido.' and paused_at is not null from public.partner_spaces where id = (select id from spaces where name = 'growbox')),
  true,
  'the space is paused with the reason'
);
select is(
  (
    select details
    from public.access_audit_log
    where action = 'partner_paused' and actor_id = 'f4000000-0000-4000-8000-000000000001'
  ),
  jsonb_build_object('spaceId', (select id from spaces where name = 'growbox'), 'section', 'oficiais', 'reason', 'Cupom vencido.'),
  'the pause writes partner_paused with the admin and the reason'
);
select is(
  (
    select array_agg(distinct resolution || ' ' || resolved_by::text)
    from public.partner_reports
    where space_id = (select id from spaces where name = 'growbox')
  ),
  array['space-paused f4000000-0000-4000-8000-000000000001'],
  'its reports close as space-paused, by the admin'
);
select is(
  (
    select target_user_id::text || ' ' || details::text
    from public.access_audit_log
    where action = 'partner_report_paused'
  ),
  'f4000000-0000-4000-8000-000000000002 ' || jsonb_build_object(
    'spaceId', (select id from spaces where name = 'growbox'), 'section', 'oficiais', 'reports', 2, 'alreadyPaused', false
  )::text,
  'and the resolution writes partner_report_paused'
);
select ok(
  not exists (
    select 1 from jsonb_array_elements(public.report_admin_list('f4000000-0000-4000-8000-000000000001') -> 'reports') e
    where e #>> '{partner,id}' = (select id::text from spaces where name = 'growbox')
  ),
  'the space leaves the queue'
);
select throws_ok(
  $$ select public.report_admin_pause('f4000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox'), 'Outra vez.') $$,
  'OGA02',
  null,
  'a space with no open report is not found'
);
select throws_ok(
  $$ select public.partner_report('f4000000-0000-4000-8000-000000000005', (select id from spaces where name = 'growbox'), 'De novo.') $$,
  'OGA02',
  null,
  'members no longer see the paused space'
);

-- A report left open from before the moderation paused the space.

insert into public.partner_reports (space_id, reporter_id, text, reported_at)
values ((select id from spaces where name = 'growbox'), 'f4000000-0000-4000-8000-000000000005', 'Ainda não funciona.', '2026-12-05T10:00:00Z');

select is(
  (
    select e #> '{partner,paused}'
    from jsonb_array_elements(public.report_admin_list('f4000000-0000-4000-8000-000000000001') -> 'reports') e
    where e #>> '{partner,id}' = (select id::text from spaces where name = 'growbox')
  ),
  'true'::jsonb,
  'a paused space in the queue says so'
);
select is(
  public.report_admin_pause('f4000000-0000-4000-8000-000000000001', (select id from spaces where name = 'growbox'), 'Outro motivo.'),
  1,
  'pause on a space already paused succeeds'
);
select is(
  (select pause_reason from public.partner_spaces where id = (select id from spaces where name = 'growbox')),
  'Cupom vencido.',
  'and keeps its pause and its reason'
);
select is(
  (select count(*)::integer from public.access_audit_log where action = 'partner_paused'),
  1,
  'with no second partner_paused row'
);
select is(
  (
    select (details ->> 'alreadyPaused') || ' ' || (details ->> 'reports')
    from public.access_audit_log
    where action = 'partner_report_paused'
    order by (details ->> 'alreadyPaused')::boolean desc
    limit 1
  ),
  'true 1',
  'only closing its reports, with their audit row'
);
select is(
  (select count(*)::integer from public.partner_reports where space_id = (select id from spaces where name = 'growbox') and resolved_at is null),
  0,
  'no report of the space is open'
);

-- Ignoring.

select is(
  public.report_admin_ignore('f4000000-0000-4000-8000-000000000001', (select id from spaces where name = 'ponto')),
  1,
  'an admin ignores a reported space'
);
select is(
  (select paused from public.partner_spaces where id = (select id from spaces where name = 'ponto')),
  false,
  'the space stays as it is'
);
select is(
  (select resolution || ' ' || resolved_by::text from public.partner_reports where space_id = (select id from spaces where name = 'ponto')),
  'ignored f4000000-0000-4000-8000-000000000001',
  'its report closes as ignored, by the admin'
);
select is(
  (select target_user_id::text || ' ' || (details ->> 'reports') from public.access_audit_log where action = 'partner_report_ignored'),
  'f4000000-0000-4000-8000-000000000003 1',
  'and writes partner_report_ignored'
);
select throws_ok(
  $$ select public.report_admin_ignore('f4000000-0000-4000-8000-000000000001', (select id from spaces where name = 'ponto')) $$,
  'OGA02',
  null,
  'a space with no open report is not found'
);
select lives_ok(
  $$ select public.partner_report('f4000000-0000-4000-8000-000000000005', (select id from spaces where name = 'ponto'), 'Continua sem resposta.') $$,
  'a member may report the space again once their report is closed'
);
select is(
  (
    select jsonb_array_length(e -> 'reports')
    from jsonb_array_elements(public.report_admin_list('f4000000-0000-4000-8000-000000000001') -> 'reports') e
    where e #>> '{partner,id}' = (select id::text from spaces where name = 'ponto')
  ),
  1,
  'and the space is back in the queue with the open report alone'
);

-- The diary message still goes through the diary functions.

select is(public.report_admin_ignore('f4000000-0000-4000-8000-000000000001', (select id from diary_message)), 1, 'a diary message is ignored');
select is(public.report_admin_ignore('f4000000-0000-4000-8000-000000000001', (select id from spaces where name = 'ponto')), 1, 'and the space again');
select is(
  public.report_admin_list('f4000000-0000-4000-8000-000000000001'),
  '{"reports":[]}'::jsonb,
  'the queue is empty'
);

-- The table keeps a closed report's resolution.

select throws_ok(
  $$ update public.partner_reports set resolution = null where resolved_at is not null $$,
  '23514',
  null,
  'a closed report has its resolution'
);
select throws_ok(
  $$ update public.partner_reports set resolution = 'removed' where resolved_at is not null $$,
  '23514',
  null,
  'one of the two'
);
select throws_ok(
  $$ insert into public.partner_reports (space_id, reporter_id, text, resolution)
     values ((select id from spaces where name = 'ponto'), 'f4000000-0000-4000-8000-000000000006', 'Aberta.', 'ignored') $$,
  '23514',
  null,
  'and an open report has none'
);

select * from finish();

rollback;
