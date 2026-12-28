-- «Gestão» › «Bugs»: the admins' triage of the closed beta's bug reports
-- (og-lab-fe docs/specs/beta.md, contracts/beta/v1 «Triage»,
-- docs/decisions/2026-12-28-bug-triage.md). Managing reported bugs, never a
-- conversation with the tester: nothing here writes to the tester or sends
-- anything.
--
-- A report is the symptom; a problem is the cause. Each report is linked to
-- one problem, or dismissed (not a bug, a repeat), or waits untriaged. A
-- problem keeps the layer, the area, the root cause, where else the same
-- pattern shows, its status and its pull requests. Problems hold no
-- personal data and are kept when their reports are erased after 180 days.
--
-- The admins read a report's image (media_image_readable gains that case).
--
-- Every function checks that the actor is an active admin (OGA01). OGA02:
-- the report or the problem does not exist. OGA06: invalid input.
--
-- Additive: a new table, two nullable columns, new functions and a replaced
-- media_image_readable with its signature; the Worker before this one calls
-- none of the new functions and never writes the new columns.

create table public.beta_problems (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity,
  -- P-07: what the team quotes in pull requests and the weekly review.
  reference text generated always as ('P-' || lpad(number::text, 2, '0')) stored,
  title text not null
    constraint beta_problems_title_length check (char_length(title) between 1 and 120),
  layer text not null
    constraint beta_problems_layer_known check (layer in ('front', 'backend', 'database', 'infra', 'product', 'text')),
  area text not null
    constraint beta_problems_area_length check (char_length(area) <= 60),
  root_cause text not null
    constraint beta_problems_root_cause_length check (char_length(root_cause) <= 2000),
  -- «Onde mais esse padrão aparece».
  reach text not null
    constraint beta_problems_reach_length check (char_length(reach) <= 2000),
  status text not null
    constraint beta_problems_status_known check (status in ('new', 'investigating', 'fixed', 'released', 'wont-fix')),
  pull_requests text not null
    constraint beta_problems_pull_requests_length check (char_length(pull_requests) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.beta_problems is
  'The causes behind the closed beta''s bug reports (beta v1, «Triage»): written only by beta_admin_save_problem, no personal data.';

alter table public.beta_problems enable row level security;
revoke all on table public.beta_problems from public, anon, authenticated, service_role;
grant select on table public.beta_problems to service_role;
revoke all on sequence public.beta_problems_number_seq from public, anon, authenticated, service_role;

alter table public.beta_reports
  add column problem_id uuid references public.beta_problems (id) on delete set null,
  add column dismissed_at timestamptz,
  add constraint beta_reports_one_triage check (problem_id is null or dismissed_at is null);

create index beta_reports_problem_idx on public.beta_reports (problem_id);

-- A problem as the routes answer it, with its reports counted.
create function public.beta_admin_problem_json(p_problem public.beta_problems)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_problem.id,
    'reference', p_problem.reference,
    'title', p_problem.title,
    'layer', p_problem.layer,
    'area', p_problem.area,
    'rootCause', p_problem.root_cause,
    'reach', p_problem.reach,
    'status', p_problem.status,
    'pullRequests', p_problem.pull_requests,
    'createdAt', p_problem.created_at,
    'updatedAt', p_problem.updated_at,
    'reportCount', (select count(*) from public.beta_reports r where r.problem_id = p_problem.id),
    'blockedCount', (select count(*) from public.beta_reports r where r.problem_id = p_problem.id and r.blocked),
    'lastReportAt', (select max(r.created_at) from public.beta_reports r where r.problem_id = p_problem.id)
  );
$$;

-- A report in a list: what the triage reads at a glance.
create function public.beta_admin_report_json(p_report public.beta_reports)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_report.id,
    'reference', p_report.reference,
    'createdAt', p_report.created_at,
    'kind', p_report.kind,
    'blocked', p_report.blocked,
    'text', p_report.body,
    'page', p_report.page,
    'nickname', p_report.account ->> 'nickname',
    'withAccount', p_report.user_id is not null,
    'hasImage', p_report.image_id is not null,
    'problem', (
      select jsonb_build_object('id', p.id, 'reference', p.reference, 'title', p.title)
      from public.beta_problems p
      where p.id = p_report.problem_id
    ),
    'dismissed', p_report.dismissed_at is not null,
    'similarCount', (
      select count(*) from public.beta_reports o where o.fingerprint = p_report.fingerprint and o.id <> p_report.id
    )
  );
$$;

-- A report opened: the list's fields, what the app captured, and the
-- problem its most recent linked look-alike points to.
create function public.beta_admin_report_full_json(p_report public.beta_reports)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select public.beta_admin_report_json(p_report) || jsonb_build_object(
    'fingerprint', p_report.fingerprint,
    'imageId', p_report.image_id,
    'context', p_report.context,
    'account', case when p_report.account is null then null else jsonb_build_object(
      'nickname', p_report.account ->> 'nickname',
      'roles', coalesce(p_report.account -> 'roles', '[]'::jsonb),
      'sessionStartedAt', p_report.account ->> 'sessionStartedAt'
    ) end,
    'suggestion', (
      select jsonb_build_object('id', p.id, 'reference', p.reference, 'title', p.title)
      from public.beta_reports o
      join public.beta_problems p on p.id = o.problem_id
      where o.fingerprint = p_report.fingerprint and o.id <> p_report.id
      order by o.created_at desc, o.id
      limit 1
    )
  );
$$;

-- GET /admin/beta/summary: the untriaged reports, for the counter.
create function public.beta_admin_summary(p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  return jsonb_build_object(
    'untriaged', (select count(*) from public.beta_reports r where r.problem_id is null and r.dismissed_at is null)
  );
end;
$$;

-- GET /admin/beta/reports?view=: untriaged, linked or dismissed, newest
-- first, at most 300 (the reports live 180 days), with each view's count.
create function public.beta_admin_reports(p_actor uuid, p_view text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  if p_view is null or p_view not in ('untriaged', 'linked', 'dismissed') then
    raise exception 'unknown view'
      using errcode = 'OGA06';
  end if;

  return jsonb_build_object(
    'counts', jsonb_build_object(
      'untriaged', (select count(*) from public.beta_reports r where r.problem_id is null and r.dismissed_at is null),
      'linked', (select count(*) from public.beta_reports r where r.problem_id is not null),
      'dismissed', (select count(*) from public.beta_reports r where r.dismissed_at is not null)
    ),
    'reports', coalesce((
      select jsonb_agg(public.beta_admin_report_json(x) order by x.created_at desc, x.id)
      from (
        select r.*
        from public.beta_reports r
        where case p_view
          when 'untriaged' then r.problem_id is null and r.dismissed_at is null
          when 'linked' then r.problem_id is not null
          else r.dismissed_at is not null
        end
        order by r.created_at desc, r.id
        limit 300
      ) x
    ), '[]'::jsonb)
  );
end;
$$;

-- GET /admin/beta/reports/{id}.
create function public.beta_admin_report(p_actor uuid, p_report uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_report public.beta_reports;
begin
  perform public.access_require_admin(p_actor);

  select * into v_report from public.beta_reports where id = p_report;

  if not found then
    raise exception 'no such report'
      using errcode = 'OGA02';
  end if;

  return jsonb_build_object('report', public.beta_admin_report_full_json(v_report));
end;
$$;

-- PUT /admin/beta/reports/{id}/triage: link to a problem (p_problem), dismiss
-- (p_dismissed true) or send back untriaged (neither).
create function public.beta_admin_triage_report(p_actor uuid, p_report uuid, p_problem uuid, p_dismissed boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_report public.beta_reports;
begin
  perform public.access_require_admin(p_actor);

  if p_dismissed is null or (p_dismissed and p_problem is not null) then
    raise exception 'a report is linked or dismissed, not both'
      using errcode = 'OGA06';
  end if;

  if p_problem is not null and not exists (select 1 from public.beta_problems where id = p_problem) then
    raise exception 'no such problem'
      using errcode = 'OGA02';
  end if;

  update public.beta_reports
  set problem_id = p_problem,
      dismissed_at = case when p_dismissed then coalesce(dismissed_at, now()) end
  where id = p_report
  returning * into v_report;

  if not found then
    raise exception 'no such report'
      using errcode = 'OGA02';
  end if;

  return jsonb_build_object('report', public.beta_admin_report_full_json(v_report));
end;
$$;

-- GET /admin/beta/problems: every problem, the most recently changed first.
create function public.beta_admin_problems(p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.access_require_admin(p_actor);

  return jsonb_build_object('problems', coalesce((
    select jsonb_agg(public.beta_admin_problem_json(p) order by p.updated_at desc, p.number desc)
    from public.beta_problems p
  ), '[]'::jsonb));
end;
$$;

-- GET /admin/beta/problems/{id}: the problem and its reports, newest first.
create function public.beta_admin_problem(p_actor uuid, p_problem uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_problem public.beta_problems;
begin
  perform public.access_require_admin(p_actor);

  select * into v_problem from public.beta_problems where id = p_problem;

  if not found then
    raise exception 'no such problem'
      using errcode = 'OGA02';
  end if;

  return jsonb_build_object(
    'problem', public.beta_admin_problem_json(v_problem),
    'reports', coalesce((
      select jsonb_agg(public.beta_admin_report_json(r) order by r.created_at desc, r.id)
      from public.beta_reports r
      where r.problem_id = p_problem
    ), '[]'::jsonb)
  );
end;
$$;

-- POST /admin/beta/problems (p_problem null) and PUT
-- /admin/beta/problems/{id}: the fields as the backend checked them.
create function public.beta_admin_save_problem(
  p_actor uuid,
  p_problem uuid,
  p_title text,
  p_layer text,
  p_area text,
  p_root_cause text,
  p_reach text,
  p_status text,
  p_pull_requests text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_problem public.beta_problems;
begin
  perform public.access_require_admin(p_actor);

  if p_title is null or char_length(btrim(p_title)) = 0 or char_length(p_title) > 120
    or p_layer is null or p_layer not in ('front', 'backend', 'database', 'infra', 'product', 'text')
    or p_area is null or char_length(p_area) > 60
    or p_root_cause is null or char_length(p_root_cause) > 2000
    or p_reach is null or char_length(p_reach) > 2000
    or p_status is null or p_status not in ('new', 'investigating', 'fixed', 'released', 'wont-fix')
    or p_pull_requests is null or char_length(p_pull_requests) > 500 then
    raise exception 'invalid problem'
      using errcode = 'OGA06';
  end if;

  if p_problem is null then
    insert into public.beta_problems (title, layer, area, root_cause, reach, status, pull_requests)
    values (p_title, p_layer, p_area, p_root_cause, p_reach, p_status, p_pull_requests)
    returning * into v_problem;
  else
    update public.beta_problems
    set title = p_title,
        layer = p_layer,
        area = p_area,
        root_cause = p_root_cause,
        reach = p_reach,
        status = p_status,
        pull_requests = p_pull_requests,
        updated_at = now()
    where id = p_problem
    returning * into v_problem;

    if not found then
      raise exception 'no such problem'
        using errcode = 'OGA02';
    end if;
  end if;

  return jsonb_build_object('problem', public.beta_admin_problem_json(v_problem));
end;
$$;

revoke all on function public.beta_admin_problem_json(public.beta_problems) from public, anon, authenticated, service_role;
revoke all on function public.beta_admin_report_json(public.beta_reports) from public, anon, authenticated, service_role;
revoke all on function public.beta_admin_report_full_json(public.beta_reports) from public, anon, authenticated, service_role;
revoke all on function public.beta_admin_summary(uuid) from public, anon, authenticated, service_role;
grant execute on function public.beta_admin_summary(uuid) to service_role;
revoke all on function public.beta_admin_reports(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.beta_admin_reports(uuid, text) to service_role;
revoke all on function public.beta_admin_report(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.beta_admin_report(uuid, uuid) to service_role;
revoke all on function public.beta_admin_triage_report(uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.beta_admin_triage_report(uuid, uuid, uuid, boolean) to service_role;
revoke all on function public.beta_admin_problems(uuid) from public, anon, authenticated, service_role;
grant execute on function public.beta_admin_problems(uuid) to service_role;
revoke all on function public.beta_admin_problem(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.beta_admin_problem(uuid, uuid) to service_role;
revoke all on function public.beta_admin_save_problem(uuid, uuid, text, text, text, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.beta_admin_save_problem(uuid, uuid, text, text, text, text, text, text, text) to service_role;

-- media_image_readable as 20261224010000 wrote it, plus a bug report's
-- image for the admins, before the messages' cases.
create or replace function public.media_image_readable(p_user uuid, p_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_image public.media_images;
  v_message uuid;
  v_forum text;
  v_tab text;
  v_visible boolean;
begin
  perform public.media_require_member(p_user);

  select * into v_image from public.media_images where id = p_id;

  if not found or v_image.user_id is null then
    return null;
  end if;

  if v_image.state = 'pending' and v_image.user_id = p_user and v_image.expires_at > now() then
    return v_image.content_type;
  end if;

  if v_image.state = 'attached' and (v_image.use = 'avatar' or v_image.user_id = p_user) then
    return v_image.content_type;
  end if;

  if v_image.state <> 'attached' or v_image.use <> 'message' then
    return null;
  end if;

  -- A bug report's image: the admins, who triage the reports (20261228213000).
  if exists (select 1 from public.beta_reports r where r.image_id = p_id) then
    if public.access_holds_admin(p_user) then
      return v_image.content_type;
    end if;

    return null;
  end if;

  select m.id into v_message from public.diary_messages m where m.image_id = p_id;

  if v_message is not null then
    if public.diary_allows(p_user, 'view')
      or (
        public.access_holds_admin(p_user)
        and exists (select 1 from public.diary_reports r where r.message_id = v_message and r.resolution_id is null)
      ) then
      return v_image.content_type;
    end if;

    return null;
  end if;

  select m.id, d.forum_id, m.removed_at is null and d.removed_at is null
  into v_message, v_forum, v_visible
  from public.discussion_messages m
  join public.discussions d on d.id = m.discussion_id
  where m.image_id = p_id;

  if v_message is not null and (
    (v_visible and public.discussion_allows(p_user, v_forum, 'view'))
    or (
      public.access_holds_admin(p_user)
      and exists (select 1 from public.discussion_reports r where r.message_id = v_message and r.resolution_id is null)
    )
  ) then
    return v_image.content_type;
  end if;

  if v_message is not null then
    return null;
  end if;

  select m.id, m.tab_id, m.removed_at is null
  into v_message, v_tab, v_visible
  from public.community_messages m
  where m.image_id = p_id;

  if v_message is not null and (
    (v_visible and public.community_allows(p_user, v_tab, 'view'))
    or (
      public.access_holds_admin(p_user)
      and exists (select 1 from public.community_reports r where r.message_id = v_message and r.resolution_id is null)
    )
  ) then
    return v_image.content_type;
  end if;

  if v_message is not null then
    return null;
  end if;

  select m.id, s.section_id = 'criadores' and s.published_at is not null and not s.paused
  into v_message, v_visible
  from public.partner_room_messages m
  join public.partner_spaces s on s.id = m.space_id
  where m.image_id = p_id;

  if v_message is not null and (
    (v_visible and public.partner_allows(p_user, 'criadores', 'view'))
    or (
      public.access_holds_admin(p_user)
      and exists (select 1 from public.partner_room_reports r where r.message_id = v_message and r.resolution_id is null)
    )
  ) then
    return v_image.content_type;
  end if;

  return null;
end;
$$;


revoke all on function public.media_image_readable(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.media_image_readable(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
