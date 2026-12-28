-- The closed beta's bug reports (og-lab-fe docs/specs/beta.md,
-- contracts/beta/v1, docs/decisions/2026-12-28-beta-reports.md). A report is
-- what a tester chose to send from the floating «Relatar problema» tab: the
-- kind, whether they could go on, their text, at most one image of their
-- own, the page, and the context the app read when they pressed «Enviar
-- relato» (the device, the last steps: pages, taps, request lines with
-- status and request id, errors and notices). The app never sends a typed
-- value of another field, a request or response body, a query string, a
-- token or a password; the backend checks the context's shape before it
-- reaches this function.
--
-- A report may come without an account: whoever cannot sign in is the one
-- who most needs to report. Such a report has no user_id and no image. With
-- an account, the function adds what the server knows (the @apelido, the
-- role names and when the session started); the app never sends these.
--
-- client_id is the id the app gave the report, so a report retried from the
-- device's outbox is stored once and answers the same reference.
--
-- Retention (LGPD): 180 days after it was sent, erased by the daily job
-- beta-reports-purge; an erased account takes its reports with it (on delete
-- cascade), and deleting a report deletes its image. account_export gains
-- the account's own reports under betaReports.
--
-- Additive: a new table, new functions and a replaced account_export with
-- its signature; the Worker before this one calls none of them.

create table public.beta_reports (
  id uuid primary key default gen_random_uuid(),
  -- R-0042: what the tester sees and quotes.
  number bigint generated always as identity,
  reference text generated always as ('R-' || lpad(number::text, 4, '0')) stored,
  client_id uuid not null
    constraint beta_reports_client_unique unique,
  user_id uuid
    references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  kind text not null
    constraint beta_reports_kind_known check (kind in ('broken', 'confusing', 'idea')),
  -- «Você conseguiu continuar?»: true when the tester could not; null when not answered.
  blocked boolean,
  body text not null
    constraint beta_reports_body_length check (char_length(body) between 1 and 4000),
  image_id uuid references public.media_images (id) on delete set null,
  page text not null
    constraint beta_reports_page_length check (char_length(page) between 1 and 200),
  -- What groups the same failure: computed by the backend (src/domain/beta-reports.ts).
  fingerprint text not null
    constraint beta_reports_fingerprint_length check (char_length(fingerprint) between 1 and 300),
  context jsonb not null
    constraint beta_reports_context_object check (jsonb_typeof(context) = 'object'),
  -- Filled by beta_report_create from the database, never by the app.
  account jsonb,
  constraint beta_reports_image_needs_account check (image_id is null or user_id is not null)
);

comment on table public.beta_reports is
  'Bug reports of the closed beta (beta v1): written only by beta_report_create, erased 180 days after they were sent.';

create index beta_reports_created_idx on public.beta_reports (created_at);
create index beta_reports_user_idx on public.beta_reports (user_id);
create index beta_reports_fingerprint_idx on public.beta_reports (fingerprint);
create unique index beta_reports_image_idx on public.beta_reports (image_id) where image_id is not null;

alter table public.beta_reports enable row level security;
revoke all on table public.beta_reports from public, anon, authenticated, service_role;
grant select on table public.beta_reports to service_role;
revoke all on sequence public.beta_reports_number_seq from public, anon, authenticated, service_role;

-- Deleting a report, by the purge or with its account, deletes its image.
create function public.beta_reports_forget_image()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.media_images
  set state = 'deleted', deleted_at = now()
  where id = old.image_id and state <> 'deleted';

  return null;
end;
$$;

revoke all on function public.beta_reports_forget_image() from public, anon, authenticated, service_role;

create trigger beta_reports_forget_image
  after delete on public.beta_reports
  for each row
  when (old.image_id is not null)
  execute function public.beta_reports_forget_image();

-- POST /beta/reports. p_user and p_session are null for a report sent
-- without a session. The image must be the account's own pending message
-- image (OGB01, invalid-input). A client_id already stored answers that
-- report's reference with created false, and attaches nothing.
create function public.beta_report_create(
  p_user uuid,
  p_session uuid,
  p_client uuid,
  p_kind text,
  p_blocked boolean,
  p_body text,
  p_image uuid,
  p_page text,
  p_fingerprint text,
  p_context jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_reference text;
begin
  select r.reference into v_reference from public.beta_reports r where r.client_id = p_client;

  if found then
    return jsonb_build_object('reference', v_reference, 'created', false);
  end if;

  if p_image is not null then
    if p_user is null then
      raise exception 'a report without an account takes no image'
        using errcode = 'OGB01';
    end if;

    update public.media_images
    set state = 'attached'
    where id = p_image
      and user_id = p_user
      and use = 'message'
      and state = 'pending'
      and expires_at > now();

    if not found then
      raise exception 'the image cannot be attached'
        using errcode = 'OGB01';
    end if;
  end if;

  insert into public.beta_reports (client_id, user_id, kind, blocked, body, image_id, page, fingerprint, context, account)
  values (
    p_client,
    p_user,
    p_kind,
    p_blocked,
    p_body,
    p_image,
    p_page,
    p_fingerprint,
    p_context,
    case when p_user is null then null else jsonb_build_object(
      'nickname', (select p.nickname from public.profiles p where p.user_id = p_user),
      'roles', coalesce((
        select jsonb_agg(r.name order by r.name)
        from public.user_roles ur
        join public.roles r on r.id = ur.role_id
        where ur.user_id = p_user
      ), '[]'::jsonb),
      'sessionStartedAt', (select s.started_at from public.app_sessions s where s.session_id = p_session and s.user_id = p_user),
      'remember', (select s.remember from public.app_sessions s where s.session_id = p_session and s.user_id = p_user)
    ) end
  )
  returning reference into v_reference;

  return jsonb_build_object('reference', v_reference, 'created', true);
end;
$$;

revoke all on function public.beta_report_create(uuid, uuid, uuid, text, boolean, text, uuid, text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.beta_report_create(uuid, uuid, uuid, text, boolean, text, uuid, text, text, jsonb) to service_role;

-- Retention: 180 days after the report was sent. Granted to no role: only
-- the database owner, which pg_cron runs as, calls it.
create function public.beta_reports_purge()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.beta_reports where created_at < now() - interval '180 days';
  get diagnostics v_count = row_count;

  return v_count;
end;
$$;

revoke all on function public.beta_reports_purge() from public, anon, authenticated, service_role;

select cron.schedule('beta-reports-purge', '27 6 * * *', 'select public.beta_reports_purge()');

-- The account's own reports in the export (profile v1, reading 11, which
-- lets a later version add keys): account_export as 20261228160000 wrote
-- it, with betaReports before liveClasses.
create or replace function public.account_export(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.profile_require_member(p_user);

  return jsonb_build_object(
    'format', 'oglab-export/1',
    'exportedAt', now(),
    'preferences', jsonb_build_object('activityMetrics', public.privacy_records_activity(p_user)),
    'legalAcceptances', coalesce((
      select jsonb_agg(jsonb_build_object(
        'termsVersion', l.terms_version,
        'privacyVersion', l.privacy_version,
        'adult', l.adult,
        'acceptedAt', l.accepted_at
      ) order by l.accepted_at, l.terms_version, l.privacy_version)
      from public.legal_acceptances l
      where l.user_id = p_user
    ), '[]'::jsonb),
    'account', (
      select jsonb_build_object(
        'email', u.email,
        'displayName', nullif(u.raw_app_meta_data ->> 'display_name', ''),
        'nickname', p.nickname,
        'pronoun', p.pronoun,
        'createdAt', u.created_at,
        'lastSignInAt', u.last_sign_in_at,
        'active', coalesce(s.is_active, false),
        'level', a.level_id,
        'plan', a.plan_id,
        'xp', a.xp,
        'standing', a.standing,
        'standingUntil', a.standing_until,
        'standingReason', a.standing_reason,
        'roles', coalesce((
          select jsonb_agg(jsonb_build_object('name', r.name, 'grantedAt', ur.granted_at) order by ur.granted_at, r.name)
          from public.user_roles ur
          join public.roles r on r.id = ur.role_id
          where ur.user_id = p_user
        ), '[]'::jsonb),
        'erasure', (
          select jsonb_build_object('requestedAt', e.requested_at, 'eraseAfter', e.erase_after, 'reason', e.reason)
          from public.account_erasures e
          where e.user_id = p_user
        )
      )
      from auth.users u
      left join public.profiles p on p.user_id = u.id
      left join public.account_status s on s.user_id = u.id
      left join public.account_access a on a.user_id = u.id
      where u.id = p_user
    ),
    'rulesAccepted', coalesce((
      select jsonb_agg(jsonb_build_object('version', h.version, 'acceptedAt', h.accepted_at) order by h.accepted_at)
      from public.home_rules_acceptances h
      where h.user_id = p_user
    ), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'startedAt', x.started_at,
        'endsAt', x.ends_at,
        'endedAt', x.ended_at,
        'endReason', x.end_reason,
        'remember', x.remember
      ) order by x.started_at)
      from public.app_sessions x
      where x.user_id = p_user
    ), '[]'::jsonb),
    'activityDays', coalesce((
      select jsonb_agg(d.day order by d.day)
      from public.member_activity_days d
      where d.user_id = p_user
    ), '[]'::jsonb),
    'contentViews', coalesce((
      select jsonb_agg(jsonb_build_object(
        'kind', v.kind,
        'itemId', v.item_id,
        'day', v.day,
        'firstAt', v.first_at,
        'lastAt', v.last_at,
        'progress', v.progress
      ) order by v.first_at, v.kind, v.item_id)
      from public.content_views v
      where v.user_id = p_user
    ), '[]'::jsonb),
    'xpEvents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'occurredAt', x.occurred_at,
        'source', x.source,
        'delta', x.delta,
        'reason', x.reason
      ) order by x.occurred_at, x.id)
      from public.xp_events x
      where x.user_id = p_user
    ), '[]'::jsonb),
    'accessOverrides', coalesce((
      select jsonb_agg(jsonb_build_object(
        'target', o.target_id,
        'action', o.action,
        'effect', o.effect,
        'reason', o.reason,
        'createdAt', o.created_at,
        'expiresAt', o.expires_at
      ) order by o.created_at)
      from public.account_overrides o
      where o.user_id = p_user
    ), '[]'::jsonb),
    'auditEvents', coalesce((
      select jsonb_agg(jsonb_build_object('occurredAt', l.occurred_at, 'action', l.action) order by l.occurred_at, l.id)
      from public.access_audit_log l
      where l.target_user_id = p_user or l.actor_id = p_user
    ), '[]'::jsonb),
    'diaries', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id,
        'title', d.title,
        'visibility', d.visibility,
        'strains', coalesce((
          select jsonb_agg(st.name order by st.position)
          from public.diary_strains st
          where st.diary_id = d.id
        ), '[]'::jsonb),
        'createdAt', d.created_at,
        'updatedAt', d.updated_at
      ) order by d.created_at)
      from public.diaries d
      where d.owner_id = p_user
    ), '[]'::jsonb),
    'diaryMessages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'diaryId', m.diary_id,
        'body', m.body,
        'createdAt', m.created_at,
        'editedAt', m.edited_at
      ) order by m.created_at, m.id)
      from public.diary_messages m
      where m.author_id = p_user
    ), '[]'::jsonb),
    'discussions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id,
        'forum', t.forum_id,
        'title', t.title,
        'status', t.status,
        'createdAt', t.created_at,
        'removedAt', t.removed_at,
        'removalReason', t.removal_reason
      ) order by t.created_at)
      from public.discussions t
      where t.author_id = p_user
    ), '[]'::jsonb),
    'discussionMessages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'discussionId', m.discussion_id,
        'body', m.body,
        'createdAt', m.created_at,
        'editedAt', m.edited_at,
        'removedAt', m.removed_at,
        'removalReason', m.removal_reason
      ) order by m.created_at, m.id)
      from public.discussion_messages m
      where m.author_id = p_user
    ), '[]'::jsonb),
    'partnerSpaces', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', sp.id,
        'section', sp.section_id,
        'reviewState', sp.review_state,
        'createdAt', sp.created_at,
        'publishedAt', sp.published_at
      ) order by sp.created_at)
      from public.partner_spaces sp
      where sp.owner_id = p_user
    ), '[]'::jsonb),
    'partnerRoomMessages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'spaceId', m.space_id,
        'body', m.body,
        'createdAt', m.created_at,
        'editedAt', m.edited_at
      ) order by m.created_at, m.id)
      from public.partner_room_messages m
      where m.author_id = p_user
    ), '[]'::jsonb),
    'communityMessages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'tabId', m.tab_id,
        'body', m.body,
        'createdAt', m.created_at,
        'editedAt', m.edited_at,
        'removedAt', m.removed_at,
        'removalReason', m.removal_reason
      ) order by m.created_at, m.id)
      from public.community_messages m
      where m.author_id = p_user
    ), '[]'::jsonb),
    'reportsFiled', coalesce((
      select jsonb_agg(r.item order by r.at)
      from (
        select jsonb_build_object('kind', 'diary-message', 'target', dr.message_id, 'reportedAt', dr.reported_at) as item,
               dr.reported_at as at
        from public.diary_reports dr
        where dr.reporter_id = p_user
        union all
        select jsonb_build_object('kind', 'discussion-message', 'target', xr.message_id, 'reportedAt', xr.reported_at),
               xr.reported_at
        from public.discussion_reports xr
        where xr.reporter_id = p_user
        union all
        select jsonb_build_object('kind', 'partner-room-message', 'target', pr.message_id, 'reportedAt', pr.reported_at),
               pr.reported_at
        from public.partner_room_reports pr
        where pr.reporter_id = p_user
        union all
        select jsonb_build_object('kind', 'community-message', 'target', cr.message_id, 'reportedAt', cr.reported_at),
               cr.reported_at
        from public.community_reports cr
        where cr.reporter_id = p_user
        union all
        select jsonb_build_object(
                 'kind', 'partner-space',
                 'target', ps.space_id,
                 'text', ps.text,
                 'reportedAt', ps.reported_at,
                 'resolution', ps.resolution
               ),
               ps.reported_at
        from public.partner_reports ps
        where ps.reporter_id = p_user
      ) r
    ), '[]'::jsonb),
    'pins', coalesce((
      select jsonb_agg(pn.item order by pn.at)
      from (
        select jsonb_build_object('kind', 'diary', 'target', dp.diary_id, 'pinnedAt', dp.pinned_at) as item, dp.pinned_at as at
        from public.diary_pins dp
        where dp.user_id = p_user
        union all
        select jsonb_build_object('kind', fp.kind, 'target', fp.target_id, 'pinnedAt', fp.pinned_at), fp.pinned_at
        from public.feed_pins fp
        where fp.user_id = p_user
      ) pn
    ), '[]'::jsonb),
    'reads', coalesce((
      select jsonb_agg(rd.item order by rd.at)
      from (
        select jsonb_build_object('kind', 'diary', 'target', dr.diary_id, 'readAt', dr.read_at) as item, dr.read_at as at
        from public.diary_reads dr
        where dr.user_id = p_user
        union all
        select jsonb_build_object('kind', 'discussion', 'target', xr.discussion_id, 'readAt', xr.read_at), xr.read_at
        from public.discussion_reads xr
        where xr.user_id = p_user
        union all
        select jsonb_build_object('kind', 'community-tab', 'target', cr.tab_id, 'readAt', cr.read_at), cr.read_at
        from public.community_reads cr
        where cr.user_id = p_user
      ) rd
    ), '[]'::jsonb),
    'libraryTexts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id,
        'title', t.title,
        'author', t.author,
        'topic', t.topic,
        'description', t.description,
        'source', t.source,
        'status', t.status,
        'createdAt', t.created_at,
        'updatedAt', t.updated_at,
        'publishedAt', t.published_at,
        'chapters', coalesce((
          select jsonb_agg(jsonb_build_object(
            'title', c.title,
            'status', c.status,
            'blocks', coalesce((
              select jsonb_agg(jsonb_build_object('type', b.type, 'text', b.body) order by b.position)
              from public.library_blocks b
              where b.chapter_id = c.id
            ), '[]'::jsonb)
          ) order by c.position)
          from public.library_chapters c
          where c.text_id = t.id
        ), '[]'::jsonb)
      ) order by t.created_at, t.id)
      from public.library_texts t
      where t.created_by = p_user
    ), '[]'::jsonb),
    'libraryProgress', coalesce((
      select jsonb_agg(jsonb_build_object(
        'text', g.text_id,
        'percent', g.percent,
        'updatedAt', g.updated_at
      ) order by g.updated_at, g.text_id)
      from public.library_progress g
      where g.user_id = p_user
    ), '[]'::jsonb),
    'betaReports', coalesce((
      select jsonb_agg(jsonb_build_object(
        'reference', r.reference,
        'createdAt', r.created_at,
        'kind', r.kind,
        'blocked', r.blocked,
        'text', r.body,
        'image', r.image_id,
        'page', r.page,
        'context', r.context
      ) order by r.created_at, r.id)
      from public.beta_reports r
      where r.user_id = p_user
    ), '[]'::jsonb),
    'liveClasses', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'title', c.title,
        'startsAt', c.starts_at
      ) order by c.starts_at, c.id)
      from public.live_class_registrants lr
      join public.live_classes c on c.id = lr.live_class_id
      where lr.user_id = p_user
    ), '[]'::jsonb),
    'images', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id,
        'use', i.use,
        'state', i.state,
        'contentType', i.content_type,
        'bytes', i.bytes,
        'width', i.width,
        'height', i.height,
        'createdAt', i.created_at,
        'expiresAt', i.expires_at,
        'deletedAt', i.deleted_at
      ) order by i.created_at, i.id)
      from public.media_images i
      where i.user_id = p_user
    ), '[]'::jsonb)
  );
end;
$$;


revoke all on function public.account_export(uuid) from public, anon, authenticated, service_role;
grant execute on function public.account_export(uuid) to service_role;

notify pgrst, 'reload schema';
