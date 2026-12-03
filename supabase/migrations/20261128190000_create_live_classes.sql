-- The live class catalogue (live class spec, backend item 4). The backend is
-- the single status source: it reads this table only under the service role
-- and derives each class's status from the clock. The team writes the rows
-- (in this MVP through the Supabase dashboard; there is no admin screen).

create table public.live_classes (
  id text primary key
    constraint live_classes_id_format check (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  title text not null
    constraint live_classes_title_not_blank check (btrim(title) <> ''),
  starts_at timestamptz not null,
  -- The planned end the team registers: the class is live until then.
  ends_at timestamptz not null,
  -- The class's IANA time zone, such as America/Sao_Paulo, checked by the
  -- trigger below. The list's startsAt carries this zone's offset at the
  -- start, never Z.
  time_zone text not null,
  -- Zoom meeting ids are int64 and can pass 10 digits, so the number stays
  -- text. One scheduled, non-recurring meeting per class, never reused.
  meeting_number text not null
    constraint live_classes_meeting_number_format check (meeting_number ~ '^[0-9]{9,}$'),
  created_at timestamptz not null default now(),
  constraint live_classes_meeting_number_unique unique (meeting_number),
  constraint live_classes_ends_after_start check (ends_at > starts_at)
);

comment on table public.live_classes is
  'Live classes and their Zoom meetings. Read only by the backend, under the service role.';

-- The list reads the classes that have not ended yet.
create index live_classes_ends_at_idx on public.live_classes (ends_at);

-- A misspelt zone would hide the class from the backend's list and fail its
-- join, so it is refused here instead. Only a zone name Postgres lists in
-- pg_timezone_names passes: AT TIME ZONE would also take an abbreviation or
-- a POSIX spec such as 'UTC+3', which the backend's Intl rejects.
create function public.live_classes_check_time_zone()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
    select 1 from pg_catalog.pg_timezone_names where name = new.time_zone
  ) then
    raise exception 'live_classes.time_zone is not a known time zone name'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

-- Only the trigger runs it; it is no API function.
revoke execute on function public.live_classes_check_time_zone() from public, anon, authenticated;

create trigger live_classes_time_zone_known
  before insert or update of time_zone on public.live_classes
  for each row execute function public.live_classes_check_time_zone();

-- Row level security with no policy: anon and authenticated read nothing.
-- The service role bypasses it, so its privileges are cut to what the
-- backend does with them: it only reads the catalogue.
alter table public.live_classes enable row level security;
revoke all on table public.live_classes from anon, authenticated;
revoke all on table public.live_classes from service_role;
grant select on table public.live_classes to service_role;
