-- A Zoom e-mail is held only by who can still use it (review of the live
-- class schedule, 2026-12-13). Until here a teacher who left kept the e-mail
-- of the Zoom user they last taught in for good, so the paid user could not
-- be given to another teacher: every class in it was refused as OGL04.
--
-- live_schedule_check_zoom_email now counts a remembered e-mail only while
-- its teacher may schedule or has a class that has not ended, as it already
-- did for a sign-in e-mail. live_schedule_finish then takes the e-mail from
-- its former teacher in the transaction that schedules the class: the table
-- keeps one teacher per e-mail. Should they return, they start again from
-- their sign-in e-mail.
--
-- Additive: both functions keep their signature, their privileges and what
-- they answer.

create or replace function public.live_schedule_check_zoom_email(p_host uuid, p_email text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
      select 1 from public.live_class_hosts h
      where h.zoom_email = p_email
        and h.user_id <> p_host
        and (
          public.live_schedule_may(h.user_id)
          or exists (
            select 1 from public.live_classes c
            where c.host_id = h.user_id and c.ends_at > clock_timestamp()
          )
        )
    )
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

-- As in 20261213150100, and the e-mail leaves the former teacher who held it.
create or replace function public.live_schedule_finish(p_reservation uuid, p_meeting_number text)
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
    delete from public.live_class_hosts
    where zoom_email = v_reservation.zoom_email
      and user_id <> v_reservation.host_id;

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

notify pgrst, 'reload schema';
