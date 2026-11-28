-- The registrant store (live class spec, backend item 6): one row per class
-- and Supabase user, used only by the backend under the service role. It maps
-- a student to the Zoom registrant created under their pseudonymous e-mail,
-- so it is the only place that ties Zoom's participant report to a student.

create table public.live_class_registrants (
  live_class_id text not null
    references public.live_classes (id) on delete cascade,
  user_id uuid not null
    references auth.users (id) on delete cascade,
  -- Zoom's registrant id; null while a registration is pending, that is,
  -- while a POST whose outcome is unknown may have registered the student.
  registrant_id text
    constraint live_class_registrants_registrant_id_not_blank check (btrim(registrant_id) <> ''),
  -- Zoom allows 3 registrant POSTs per registrant and meeting per UTC day:
  -- posts_count counts the POSTs of the UTC day in posts_day.
  posts_day date not null,
  posts_count integer not null default 0
    constraint live_class_registrants_posts_count_not_negative check (posts_count >= 0),
  primary key (live_class_id, user_id)
);

comment on table public.live_class_registrants is
  'Zoom registrants of live classes, by class and Supabase user. Used only by the backend, under the service role.';

-- Row level security with no policy: anon and authenticated reach nothing.
-- The service role bypasses it, so its privileges are cut to what the
-- backend does with them: it reads, inserts and updates rows (the upsert
-- needs insert and update), and never deletes one; a row goes only with its
-- class or its user, through the cascades.
alter table public.live_class_registrants enable row level security;
revoke all on table public.live_class_registrants from anon, authenticated;
revoke all on table public.live_class_registrants from service_role;
grant select, insert, update on table public.live_class_registrants to service_role;
