-- The Academia's live classes in «Dados» › «Insights» (academy metrics,
-- 2026-12-31; docs/decisions/2026-12-31-academy-metrics.md): what the rooms
-- of the period added up to, read from academy_live_classes and
-- academy_live_presence (20261231140000). Aggregates only: nobody's
-- presence is listed, the accounts that opened a camera or shared a screen
-- are counted from five on (insights_k), and hosts are named by @apelido
-- alone. Presence is erased 120 days after a class (privacy_purge), past
-- the 90 days «Insights» looks back.
--
-- Additive: one new function, called by the service role only.

create function public.insights_academy_live(p_days integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since timestamptz;
begin
  perform public.insights_check_days(p_days);
  v_since := now() - make_interval(days => p_days);

  return (
    with classes as (
      select c.id, c.host_account_id, c.peak_people
      from public.academy_live_classes c
      where c.started_at is not null and c.started_at >= v_since and c.started_at <= now()
    ),
    presence as (
      select p.class_id, p.account_id, p.opened_camera, p.shared_screen,
        extract(epoch from p.left_at - p.joined_at) as seconds
      from public.academy_live_presence p
      join classes c on c.id = p.class_id
    ),
    stays as (
      select class_id, account_id, sum(seconds) as seconds
      from presence
      group by class_id, account_id
    )
    select jsonb_build_object(
      'classes', (select count(*) from classes),
      'people', (select count(distinct account_id) from presence),
      'personHours', (select coalesce(round((sum(seconds) / 3600)::numeric, 1), 0) from presence),
      'averageMinutes', (select round(avg(seconds) / 60)::integer from stays),
      'peak', (select coalesce(max(peak_people), 0) from classes),
      'openedCamera', public.insights_k((select count(distinct account_id) from presence where opened_camera)),
      'sharedScreen', public.insights_k((select count(distinct account_id) from presence where shared_screen)),
      'teachers', (
        select coalesce(jsonb_agg(jsonb_build_object('nickname', t.nickname, 'classes', t.classes)
          order by t.classes desc, t.nickname nulls last), '[]'::jsonb)
        from (
          select p.nickname, count(*) as classes
          from classes c
          left join public.profiles p on p.user_id = c.host_account_id
          group by c.host_account_id, p.nickname
        ) t
      )
    )
  );
end;
$$;

comment on function public.insights_academy_live(integer) is
  'The Academia''s live classes whose room opened in the last p_days (7, 30 or 90): classes, distinct people, person-hours, mean stay, peak, camera and screen counts from five on, and classes per host by @apelido. «Insights», data v1.';

revoke all on function public.insights_academy_live(integer) from public, anon, authenticated, service_role;
grant execute on function public.insights_academy_live(integer) to service_role;

notify pgrst, 'reload schema';
