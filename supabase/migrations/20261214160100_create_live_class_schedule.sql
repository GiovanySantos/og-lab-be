-- Scheduling live classes (og-lab-fe docs/specs/live-class-scheduling.md,
-- contracts/academy/v1; owner, 2026-12-13): each class's teacher and version,
-- each teacher's e-mail in OG Lab's Zoom account, and the reservation that
-- surrounds every call to Zoom.
--
-- Zoom and this database cannot commit together, so a creation or an edit is
-- two writes here with the Zoom call between them: begin decides everything
-- (the right, the version, the start, the overlap) and takes a reservation
-- of 2 minutes; finish turns it into the class, deciding nothing again;
-- abandon drops it and says whether a class exists, since only a meeting
-- with no class may be deleted at Zoom. Cancelling deletes the class first.
--
-- Every function that writes takes pg_advisory_xact_lock(1869048930, 2)
-- first: the first key is the one of the access functions, the second names
-- the live class schedule. One lock for the whole schedule, not one per
-- teacher, because a Zoom e-mail is unique among teachers too, and these
-- writes are few and short.
--
-- Refusals: OGA01 forbidden, OGA02 not found, OGA05 stale, OGA06 invalid,
-- OGL01 the teacher is busy at that time, OGL02 the class started or is
-- about to, OGL03 another write on the class is under way, OGL04 the Zoom
-- e-mail belongs to another teacher, OGL05 it cannot change while the
-- teacher has a class.
--
-- Additive: the columns have defaults, the classes from before keep no
-- teacher and never meet the constraint, and the API now in production
-- reads the columns it names.

create extension if not exists btree_gist with schema extensions;

alter table public.live_classes
  -- Null for a class from before, and once its teacher's account is deleted:
  -- only admins manage it then.
  add column host_id uuid
    references auth.users (id) on delete set null,
  add column version integer not null default 1
    constraint live_classes_version_positive check (version >= 1),
  -- A Zoom license hosts one meeting at a time.
  add constraint live_classes_one_at_a_time_per_host exclude using gist (
    host_id extensions.gist_uuid_ops with =,
    tstzrange(starts_at, ends_at) with &&
  );

create index live_classes_host_id_ends_at_idx on public.live_classes (host_id, ends_at);

-- Each teacher's user in OG Lab's Zoom account, as last used.
create table public.live_class_hosts (
  user_id uuid primary key
    references auth.users (id) on delete cascade,
  zoom_email text not null
    constraint live_class_hosts_zoom_email_form check (
      zoom_email = lower(zoom_email)
      and char_length(zoom_email) <= 254
      and zoom_email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
    ),
  constraint live_class_hosts_zoom_email_unique unique (zoom_email)
);

comment on table public.live_class_hosts is
  'Each teacher''s e-mail in OG Lab''s Zoom account. Read by the backend under the service role; written only by the schedule''s functions.';

-- One write on its way to Zoom. An expired row counts for nothing, and the
-- next begin or cancellation removes it.
create table public.live_class_reservations (
  id uuid primary key default gen_random_uuid(),
  -- The class being edited, or the id a new one will have.
  live_class_id text not null
    constraint live_class_reservations_live_class_id_unique unique,
  actor_id uuid not null
    references auth.users (id) on delete cascade,
  host_id uuid
    references auth.users (id) on delete cascade,
  -- Set on a creation alone.
  zoom_email text,
  title text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  expires_at timestamptz not null,
  constraint live_class_reservations_ends_after_start check (ends_at > starts_at),
  constraint live_class_reservations_creation_has_host check (zoom_email is null or host_id is not null)
);

comment on table public.live_class_reservations is
  'Live class writes waiting for Zoom, for 2 minutes each. Read by the backend under the service role; written only by the schedule''s functions.';

create index live_class_reservations_actor_id_idx on public.live_class_reservations (actor_id);
create index live_class_reservations_host_id_idx on public.live_class_reservations (host_id);

alter table public.live_class_hosts enable row level security;
alter table public.live_class_reservations enable row level security;
revoke all on table public.live_class_hosts from public, anon, authenticated, service_role;
grant select on table public.live_class_hosts to service_role;
revoke all on table public.live_class_reservations from public, anon, authenticated, service_role;
grant select on table public.live_class_reservations to service_role;

-- Helpers: no grant, so only the functions below run them.

-- Whether the account may schedule: by the page's own rule, an exception or
-- the admin role. The area's rule never counts.
create function public.live_schedule_may(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (d ->> 'allowed')::boolean and d ->> 'layer' <> 'area-rule'
  from public.access_decide(p_user, 'academia.aula-ao-vivo', 'create-content') as d;
$$;

create function public.live_schedule_require(p_actor uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.live_schedule_may(p_actor) then
    raise exception 'the account cannot schedule live classes'
      using errcode = 'OGA01';
  end if;
end;
$$;

-- Waits for the write before this one and drops the reservations it left to
-- expire. The checks that follow read the clock, not now(), which stopped
-- when the transaction began.
create function public.live_schedule_lock()
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(1869048930, 2);

  delete from public.live_class_reservations where expires_at <= clock_timestamp();
end;
$$;

create function public.live_schedule_account_name(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select nullif(raw_app_meta_data ->> 'display_name', '') from auth.users where id = p_user;
$$;

-- The teacher's e-mail in Zoom: the one last used, or the sign-in one.
create function public.live_schedule_zoom_email(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(h.zoom_email, lower(u.email))
  from auth.users u
  left join public.live_class_hosts h on h.user_id = u.id
  where u.id = p_user;
$$;

create function public.live_schedule_class_json(p_class public.live_classes)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_class.id,
    'title', p_class.title,
    'startsAt', p_class.starts_at,
    'endsAt', p_class.ends_at,
    'timeZone', p_class.time_zone,
    'version', p_class.version,
    'host', case when p_class.host_id is null then null
      else jsonb_build_object('id', p_class.host_id, 'name', public.live_schedule_account_name(p_class.host_id)) end,
    'meetingNumber', p_class.meeting_number
  );
$$;

-- The class the actor may manage, locked: any that has not ended for an
-- admin, their own for anyone else, or OGA02 (not-found).
create function public.live_schedule_find(p_actor uuid, p_class text)
returns public.live_classes
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_class public.live_classes;
begin
  select * into v_class
  from public.live_classes
  where id = p_class
    and ends_at > clock_timestamp()
    and (host_id = p_actor or public.access_holds_admin(p_actor))
  for update;

  if not found then
    raise exception 'no such live class'
      using errcode = 'OGA02';
  end if;

  return v_class;
end;
$$;

create function public.live_schedule_refuse_reserved(p_class text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.live_class_reservations where live_class_id = p_class) then
    raise exception 'another write on this live class is under way'
      using errcode = 'OGL03';
  end if;
end;
$$;

create function public.live_schedule_check_title(p_title text)
returns void
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if p_title is null or p_title <> btrim(p_title) or char_length(p_title) not between 1 and 80 then
    raise exception 'the title is invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

-- From 10 minutes to 180 days ahead.
create function public.live_schedule_check_start(p_starts_at timestamptz)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_starts_at is null
    or p_starts_at < clock_timestamp() + interval '10 minutes'
    or p_starts_at > clock_timestamp() + interval '180 days' then
    raise exception 'the start is invalid'
      using errcode = 'OGA06';
  end if;
end;
$$;

create function public.live_schedule_is_length(p_minutes integer)
returns boolean
language sql
immutable
security definer
set search_path = ''
as $$
  select coalesce(p_minutes in (30, 45, 60, 90, 120, 150, 180), false);
$$;

-- Refuses a time over another class of the teacher, or over a write of
-- theirs under way. p_class is the class being edited, if any.
create function public.live_schedule_refuse_overlap(
  p_host uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_class text
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.live_classes
    where host_id = p_host
      and id is distinct from p_class
      and tstzrange(starts_at, ends_at) && tstzrange(p_starts_at, p_ends_at)
  ) or exists (
    select 1 from public.live_class_reservations
    where host_id = p_host
      and tstzrange(starts_at, ends_at) && tstzrange(p_starts_at, p_ends_at)
  ) then
    raise exception 'the teacher has another live class at that time'
      using errcode = 'OGL01';
  end if;
end;
$$;

-- One Zoom user belongs to one teacher: refuses an e-mail another teacher
-- uses in Zoom, is about to use, or signs in with. It also refuses a change
-- while the teacher has a class, which is in the Zoom user they have now.
create function public.live_schedule_check_zoom_email(p_host uuid, p_email text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.live_class_hosts where zoom_email = p_email and user_id <> p_host)
    or exists (select 1 from public.live_class_reservations where zoom_email = p_email and host_id <> p_host)
    or exists (
      select 1 from auth.users
      where lower(email) = p_email and id <> p_host and public.live_schedule_may(id)
    ) then
    raise exception 'the Zoom e-mail belongs to another teacher'
      using errcode = 'OGL04';
  end if;

  if exists (
    select 1
    from public.live_classes c
    join public.live_class_hosts h on h.user_id = c.host_id
    where c.host_id = p_host and c.ends_at > clock_timestamp() and h.zoom_email <> p_email
  ) or exists (
    select 1 from public.live_class_reservations where host_id = p_host and zoom_email <> p_email
  ) then
    raise exception 'the Zoom e-mail cannot change while the teacher has a live class'
      using errcode = 'OGL05';
  end if;
end;
$$;

-- What an audit row keeps of a class: never an e-mail.
create function public.live_schedule_audit(p_actor uuid, p_action text, p_class public.live_classes)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.access_audit_log (actor_id, action, target_user_id, live_class_id, details)
  values (
    p_actor, p_action, p_class.host_id, p_class.id,
    jsonb_build_object('title', p_class.title, 'startsAt', p_class.starts_at, 'endsAt', p_class.ends_at, 'version', p_class.version)
  );
$$;

-- Who may be given a class: the accounts an admin role, a function, a level
-- or an exception may open the agenda to, each then decided for real. Only
-- a rule with a minimum level makes every account a candidate.
create function public.live_schedule_teachers()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with candidates as (
    select user_id from public.user_roles where role_id = '00000000-0000-4000-8000-000000000001'
    union
    select u.user_id
    from public.user_roles u
    join public.access_rule_roles x on x.role_id = u.role_id
    where x.target_id = 'academia.aula-ao-vivo' and x.action = 'create-content'
    union
    select user_id
    from public.account_overrides
    where target_id in ('academia', 'academia.aula-ao-vivo') and action = 'create-content' and effect = 'allow'
    union
    select s.user_id
    from public.account_status s
    where exists (
      select 1 from public.access_rules
      where target_id = 'academia.aula-ao-vivo' and action = 'create-content' and min_level_id is not null
    )
  )
  select user_id from candidates where public.live_schedule_may(user_id);
$$;

-- What the backend calls.

-- The classes that have not ended and who may be given one: everything for
-- an admin, only the account's own for anyone else.
create function public.live_schedule_list(p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin boolean := public.access_holds_admin(p_actor);
begin
  perform public.live_schedule_require(p_actor);

  return jsonb_build_object(
    'liveClasses', (
      select coalesce(jsonb_agg(public.live_schedule_class_json(c) order by c.starts_at, c.id), '[]'::jsonb)
      from public.live_classes c
      where c.ends_at > now() and (v_admin or c.host_id = p_actor)
    ),
    'teachers', (
      select coalesce(
        jsonb_agg(
          jsonb_build_object('id', t.id, 'name', t.name, 'zoomEmail', public.live_schedule_zoom_email(t.id))
          order by t.name nulls last, t.id
        ),
        '[]'::jsonb
      )
      from (
        select id, public.live_schedule_account_name(id) as name
        from (
          select id from public.live_schedule_teachers() as id where v_admin
          union all
          select p_actor where not v_admin
        ) who
        order by name nulls last, id
        limit 200
      ) t
    )
  );
end;
$$;

-- Reserves a new class. Only an admin names the teacher and their e-mail in
-- Zoom; for anyone else they are the account itself and its own.
create function public.live_schedule_begin_creation(
  p_actor uuid,
  p_title text,
  p_starts_at timestamptz,
  p_duration_minutes integer,
  p_host uuid,
  p_zoom_email text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_host uuid := p_host;
  v_email text := lower(btrim(p_zoom_email));
  v_ends_at timestamptz := p_starts_at + make_interval(mins => p_duration_minutes);
  v_reservation public.live_class_reservations;
begin
  perform public.live_schedule_require(p_actor);

  if not public.access_holds_admin(p_actor) then
    if p_host is not null or p_zoom_email is not null then
      raise exception 'only an admin names the teacher'
        using errcode = 'OGA06';
    end if;

    v_host := p_actor;
  elsif p_host is null or p_zoom_email is null or not public.live_schedule_may(p_host) then
    raise exception 'the teacher is invalid'
      using errcode = 'OGA06';
  end if;

  perform public.live_schedule_check_title(p_title);

  if not public.live_schedule_is_length(p_duration_minutes) then
    raise exception 'the length is invalid'
      using errcode = 'OGA06';
  end if;

  perform public.live_schedule_lock();
  perform public.live_schedule_check_start(p_starts_at);

  v_email := coalesce(v_email, public.live_schedule_zoom_email(v_host));

  perform public.live_schedule_check_zoom_email(v_host, v_email);
  perform public.live_schedule_refuse_overlap(v_host, p_starts_at, v_ends_at, null);

  insert into public.live_class_reservations
    (live_class_id, actor_id, host_id, zoom_email, title, starts_at, ends_at, expires_at)
  values
    (gen_random_uuid()::text, p_actor, v_host, v_email, p_title, p_starts_at, v_ends_at, clock_timestamp() + interval '2 minutes')
  returning * into v_reservation;

  return jsonb_build_object(
    'reservationId', v_reservation.id,
    'liveClassId', v_reservation.live_class_id,
    'hostId', v_host,
    'zoomEmail', v_email
  );
end;
$$;

-- Reserves an edit: the class keeps its teacher, and its old time stays
-- taken until the edit ends.
create function public.live_schedule_begin_edit(
  p_actor uuid,
  p_class text,
  p_title text,
  p_starts_at timestamptz,
  p_duration_minutes integer,
  p_expected_version integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_class public.live_classes;
  v_ends_at timestamptz := p_starts_at + make_interval(mins => p_duration_minutes);
  v_reservation uuid;
begin
  perform public.live_schedule_require(p_actor);
  perform public.live_schedule_check_title(p_title);
  perform public.live_schedule_lock();

  v_class := public.live_schedule_find(p_actor, p_class);

  perform public.live_schedule_refuse_reserved(p_class);

  if v_class.version is distinct from p_expected_version then
    raise exception 'the live class changed since it was read'
      using errcode = 'OGA05';
  end if;

  if v_class.starts_at <= clock_timestamp() + interval '2 minutes' then
    raise exception 'the live class has started or is about to'
      using errcode = 'OGL02';
  end if;

  if not public.live_schedule_is_length(p_duration_minutes)
    and p_duration_minutes is distinct from public.live_schedule_minutes(v_class.starts_at, v_class.ends_at) then
    raise exception 'the length is invalid'
      using errcode = 'OGA06';
  end if;

  if date_trunc('minute', v_class.starts_at) is distinct from date_trunc('minute', p_starts_at) then
    perform public.live_schedule_check_start(p_starts_at);
  end if;

  perform public.live_schedule_refuse_overlap(v_class.host_id, p_starts_at, v_ends_at, p_class);

  insert into public.live_class_reservations
    (live_class_id, actor_id, host_id, title, starts_at, ends_at, expires_at)
  values
    (p_class, p_actor, v_class.host_id, p_title, p_starts_at, v_ends_at, clock_timestamp() + interval '2 minutes')
  returning id into v_reservation;

  return jsonb_build_object(
    'reservationId', v_reservation,
    'liveClassId', p_class,
    'hostId', v_class.host_id,
    'meetingNumber', v_class.meeting_number
  );
end;
$$;

-- The length as the contract shows it: whole minutes, at least 1.
create function public.live_schedule_minutes(p_starts_at timestamptz, p_ends_at timestamptz)
returns integer
language sql
immutable
security definer
set search_path = ''
as $$
  select greatest(1, round(extract(epoch from p_ends_at - p_starts_at) / 60))::integer;
$$;

-- Turns a reservation into the class or the edit it holds. It decides
-- nothing again: one that expired still finishes while no other begin
-- removed it, since nothing was decided after it.
create function public.live_schedule_finish(p_reservation uuid, p_meeting_number text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_reservation public.live_class_reservations;
  v_class public.live_classes;
begin
  perform pg_advisory_xact_lock(1869048930, 2);

  delete from public.live_class_reservations where id = p_reservation returning * into v_reservation;

  if not found then
    raise exception 'no such reservation'
      using errcode = 'OGA02';
  end if;

  if v_reservation.zoom_email is null then
    update public.live_classes
    set title = v_reservation.title,
        starts_at = v_reservation.starts_at,
        ends_at = v_reservation.ends_at,
        version = version + 1
    where id = v_reservation.live_class_id
    returning * into v_class;

    if not found then
      raise exception 'no such live class'
        using errcode = 'OGA02';
    end if;

    perform public.live_schedule_audit(v_reservation.actor_id, 'live_class_edited', v_class);
  else
    insert into public.live_class_hosts (user_id, zoom_email)
    values (v_reservation.host_id, v_reservation.zoom_email)
    on conflict (user_id) do update set zoom_email = excluded.zoom_email;

    insert into public.live_classes (id, title, starts_at, ends_at, time_zone, meeting_number, host_id)
    values (
      v_reservation.live_class_id, v_reservation.title, v_reservation.starts_at, v_reservation.ends_at,
      'America/Sao_Paulo', p_meeting_number, v_reservation.host_id
    )
    returning * into v_class;

    perform public.live_schedule_audit(v_reservation.actor_id, 'live_class_scheduled', v_class);
  end if;

  return public.live_schedule_class_json(v_class);
end;
$$;

-- Drops a reservation after a failure. «abandoned» means no class has this
-- id and none will, so its meeting may be deleted at Zoom; «finished» means
-- one does, as when finish committed and its answer was lost.
create function public.live_schedule_abandon(p_reservation uuid, p_class text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_class public.live_classes;
begin
  perform pg_advisory_xact_lock(1869048930, 2);

  delete from public.live_class_reservations where id = p_reservation;

  select * into v_class from public.live_classes where id = p_class;

  if not found then
    return jsonb_build_object('outcome', 'abandoned', 'liveClass', null);
  end if;

  return jsonb_build_object('outcome', 'finished', 'liveClass', public.live_schedule_class_json(v_class));
end;
$$;

-- Cancels a class until it starts: its roles and registrants go with it.
-- The answer is the meeting to delete at Zoom.
create function public.live_schedule_cancel(p_actor uuid, p_class text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_class public.live_classes;
begin
  perform public.live_schedule_require(p_actor);
  perform public.live_schedule_lock();

  v_class := public.live_schedule_find(p_actor, p_class);

  perform public.live_schedule_refuse_reserved(p_class);

  if v_class.starts_at <= clock_timestamp() then
    raise exception 'the live class has started'
      using errcode = 'OGL02';
  end if;

  delete from public.live_classes where id = p_class;

  perform public.live_schedule_audit(p_actor, 'live_class_cancelled', v_class);

  return jsonb_build_object('meetingNumber', v_class.meeting_number);
end;
$$;

revoke all on function public.live_schedule_may(uuid) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_require(uuid) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_lock() from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_account_name(uuid) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_zoom_email(uuid) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_class_json(public.live_classes) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_find(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_refuse_reserved(text) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_check_title(text) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_check_start(timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_is_length(integer) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_minutes(timestamptz, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_refuse_overlap(uuid, timestamptz, timestamptz, text) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_check_zoom_email(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_audit(uuid, text, public.live_classes) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_teachers() from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_list(uuid) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_begin_creation(uuid, text, timestamptz, integer, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_begin_edit(uuid, text, text, timestamptz, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_finish(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_abandon(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.live_schedule_cancel(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.live_schedule_list(uuid) to service_role;
grant execute on function public.live_schedule_begin_creation(uuid, text, timestamptz, integer, uuid, text) to service_role;
grant execute on function public.live_schedule_begin_edit(uuid, text, text, timestamptz, integer, integer) to service_role;
grant execute on function public.live_schedule_finish(uuid, text) to service_role;
grant execute on function public.live_schedule_abandon(uuid, text) to service_role;
grant execute on function public.live_schedule_cancel(uuid, text) to service_role;

notify pgrst, 'reload schema';
