-- Início's own data (og-lab-fe docs/specs/home.md, contracts/home/v1): the
-- notice board («Mural de avisos») and the community rules («Regras da
-- comunidade»), with each member's acceptance of each rules version.
--
-- The backend reads and writes these tables only through the SECURITY
-- DEFINER functions below, under the service role; nobody else reaches them.
-- Every write re-checks in the database that the actor is an active admin
-- (access_require_admin, OGA01), except the acceptance, which any active
-- member in standing ok makes. Accepting the rules blocks nothing (home v1,
-- reading 8; owner, 2026-12-10).

-- A notice lives 24 hours from its publication, by the database's clock. An
-- edit changes the title and the text only. Expired notices are never read
-- and are kept (home v1, reading 4 leaves that to the backend); a later
-- change may purge them.
create table public.home_notices (
  id uuid primary key default gen_random_uuid(),
  title text not null
    constraint home_notices_title_length check (char_length(title) between 1 and 80),
  body text not null
    constraint home_notices_body_length check (char_length(body) between 1 and 500),
  published_at timestamptz not null default now(),
  expires_at timestamptz not null,
  -- The admin who published it; never in an answer.
  author_id uuid,
  edited_at timestamptz,
  constraint home_notices_lifetime check (expires_at = published_at + interval '24 hours')
);

comment on table public.home_notices is
  'The notices of Início, each valid 24 hours. Read by the backend under the service role; written only by the home functions.';

create index home_notices_valid_idx on public.home_notices (expires_at);

alter table public.home_notices enable row level security;
revoke all on table public.home_notices from public, anon, authenticated, service_role;
grant select on table public.home_notices to service_role;

-- Every published version of the rules, numbered from 1; never changed.
create table public.home_rules_versions (
  version integer primary key
    constraint home_rules_versions_positive check (version > 0),
  body text not null
    constraint home_rules_versions_body_length check (char_length(body) between 1 and 10000),
  published_at timestamptz not null default now(),
  -- The admin who published it; never in an answer.
  published_by uuid
);

comment on table public.home_rules_versions is
  'The community rules, one row per published version. Read by the backend under the service role; written only by the home functions.';

alter table public.home_rules_versions enable row level security;
revoke all on table public.home_rules_versions from public, anon, authenticated, service_role;
grant select on table public.home_rules_versions to service_role;

-- Who accepted which version, and when; earlier acceptances are kept.
create table public.home_rules_acceptances (
  user_id uuid not null
    references auth.users (id) on delete cascade,
  version integer not null
    references public.home_rules_versions (version),
  accepted_at timestamptz not null default now(),
  primary key (user_id, version)
);

comment on table public.home_rules_acceptances is
  'Each member''s acceptance of each rules version. Read by the backend under the service role; written only by the home functions.';

alter table public.home_rules_acceptances enable row level security;
revoke all on table public.home_rules_acceptances from public, anon, authenticated, service_role;
grant select on table public.home_rules_acceptances to service_role;

create function public.home_notice_json(p_notice public.home_notices)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_notice.id,
    'title', p_notice.title,
    'text', p_notice.body,
    'publishedAt', p_notice.published_at,
    'expiresAt', p_notice.expires_at
  );
$$;

-- The current version and whether p_user accepted it.
create function public.home_rules_json(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select jsonb_build_object(
        'rules', jsonb_build_object('version', v.version, 'text', v.body, 'publishedAt', v.published_at),
        'accepted', exists (
          select 1 from public.home_rules_acceptances a where a.user_id = p_user and a.version = v.version
        )
      )
      from public.home_rules_versions v
      order by v.version desc
      limit 1
    ),
    jsonb_build_object('rules', null, 'accepted', false)
  );
$$;

-- An active account in standing ok; anyone else is refused (OGA01).
create function public.home_require_member(p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.account_status where user_id = p_user and is_active)
    or (public.access_account_row(p_user)).standing <> 'ok' then
    raise exception 'the account cannot use the home page'
      using errcode = 'OGA01';
  end if;
end;
$$;

-- Every notice not yet expired, newest first, then by id.
create function public.home_list_notices()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'notices',
    coalesce(
      (
        select jsonb_agg(public.home_notice_json(n) order by n.published_at desc, n.id)
        from public.home_notices n
        where n.expires_at > now()
      ),
      '[]'::jsonb
    )
  );
$$;

create function public.home_create_notice(p_actor uuid, p_title text, p_text text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_notice public.home_notices;
begin
  perform public.access_require_admin(p_actor);
  perform public.home_require_member(p_actor);

  insert into public.home_notices (title, body, published_at, expires_at, author_id)
  values (p_title, p_text, now(), now() + interval '24 hours', p_actor)
  returning * into v_notice;

  insert into public.access_audit_log (actor_id, action, details)
  values (p_actor, 'home_notice_created', jsonb_build_object('noticeId', v_notice.id, 'title', v_notice.title));

  return public.home_notice_json(v_notice);
end;
$$;

-- An unknown, deleted or expired notice raises OGA02 (not-found). The same
-- title and text change nothing and write no audit row.
create function public.home_update_notice(p_actor uuid, p_notice uuid, p_title text, p_text text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_notice public.home_notices;
begin
  perform public.access_require_admin(p_actor);
  perform public.home_require_member(p_actor);

  select * into v_notice
  from public.home_notices
  where id = p_notice
    and expires_at > now()
  for update;

  if not found then
    raise exception 'no such notice'
      using errcode = 'OGA02';
  end if;

  if v_notice.title = p_title and v_notice.body = p_text then
    return public.home_notice_json(v_notice);
  end if;

  update public.home_notices
  set title = p_title, body = p_text, edited_at = now()
  where id = p_notice
  returning * into v_notice;

  insert into public.access_audit_log (actor_id, action, details)
  values (p_actor, 'home_notice_edited', jsonb_build_object('noticeId', v_notice.id, 'title', v_notice.title));

  return public.home_notice_json(v_notice);
end;
$$;

-- An unknown, deleted or expired notice raises OGA02 (not-found).
create function public.home_delete_notice(p_actor uuid, p_notice uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_notice public.home_notices;
begin
  perform public.access_require_admin(p_actor);
  perform public.home_require_member(p_actor);

  delete from public.home_notices
  where id = p_notice
    and expires_at > now()
  returning * into v_notice;

  if not found then
    raise exception 'no such notice'
      using errcode = 'OGA02';
  end if;

  insert into public.access_audit_log (actor_id, action, details)
  values (p_actor, 'home_notice_deleted', jsonb_build_object('noticeId', v_notice.id, 'title', v_notice.title));

  return 1;
end;
$$;

create function public.home_get_rules(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.home_require_member(p_user);

  return public.home_rules_json(p_user);
end;
$$;

-- Publishes p_expected_version + 1 with the admin's own acceptance, or raises
-- OGA05 (stale) when p_expected_version is not the current version (0 for
-- none). The current text again changes nothing and writes no audit row.
-- Under a lock of its own, so two admins never publish the same version.
create function public.home_publish_rules(p_actor uuid, p_text text, p_expected_version integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_current public.home_rules_versions;
  v_version integer;
begin
  perform pg_advisory_xact_lock(1869048930, 3);
  perform public.access_require_admin(p_actor);
  perform public.home_require_member(p_actor);

  select * into v_current from public.home_rules_versions order by version desc limit 1;
  v_version := coalesce(v_current.version, 0);

  if p_expected_version is distinct from v_version then
    raise exception 'the rules changed since they were read'
      using errcode = 'OGA05';
  end if;

  if v_current.body = p_text then
    return public.home_rules_json(p_actor);
  end if;

  insert into public.home_rules_versions (version, body, published_at, published_by)
  values (v_version + 1, p_text, now(), p_actor);

  insert into public.home_rules_acceptances (user_id, version) values (p_actor, v_version + 1);

  insert into public.access_audit_log (actor_id, action, details)
  values (p_actor, 'home_rules_published', jsonb_build_object('version', v_version + 1));

  return public.home_rules_json(p_actor);
end;
$$;

-- Records p_user's acceptance of the current version, once; any other version
-- (or any while none was published) raises OGA05 (stale). An acceptance is
-- its own record, not an audit row.
create function public.home_accept_rules(p_user uuid, p_version integer)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock_shared(1869048930, 3);
  perform public.home_require_member(p_user);

  if p_version is distinct from (select max(version) from public.home_rules_versions) then
    raise exception 'the rules changed since they were read'
      using errcode = 'OGA05';
  end if;

  insert into public.home_rules_acceptances (user_id, version)
  values (p_user, p_version)
  on conflict (user_id, version) do nothing;

  return 1;
end;
$$;

revoke all on function public.home_notice_json(public.home_notices) from public, anon, authenticated, service_role;
revoke all on function public.home_rules_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.home_require_member(uuid) from public, anon, authenticated, service_role;
revoke all on function public.home_list_notices() from public, anon, authenticated, service_role;
revoke all on function public.home_create_notice(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.home_update_notice(uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.home_delete_notice(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.home_get_rules(uuid) from public, anon, authenticated, service_role;
revoke all on function public.home_publish_rules(uuid, text, integer) from public, anon, authenticated, service_role;
revoke all on function public.home_accept_rules(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.home_list_notices() to service_role;
grant execute on function public.home_create_notice(uuid, text, text) to service_role;
grant execute on function public.home_update_notice(uuid, uuid, text, text) to service_role;
grant execute on function public.home_delete_notice(uuid, uuid) to service_role;
grant execute on function public.home_get_rules(uuid) to service_role;
grant execute on function public.home_publish_rules(uuid, text, integer) to service_role;
grant execute on function public.home_accept_rules(uuid, integer) to service_role;

notify pgrst, 'reload schema';
