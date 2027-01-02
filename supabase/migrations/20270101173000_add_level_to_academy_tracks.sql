-- GET /academy/tracks answers the reader's level (contracts/academy/v1,
-- tracks.default.json: «level»: id, name and XP), and the store refuses an
-- answer without it. academy_tracks (20270101150600) never built it, so every
-- «Trilhas» tile on beta failed with 503 (Gio's test, 2027-01-01). Same
-- signature, same grants: the function only gains the key.

create or replace function public.academy_tracks(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row public.account_access;
begin
  perform public.academy_require_view(p_user);

  v_row := public.access_account_row(p_user);

  return jsonb_build_object(
    'level', jsonb_build_object(
      'id', v_row.level_id,
      'name', (select l.name from public.access_levels l where l.id = v_row.level_id),
      'xp', v_row.xp
    ),
    'continue', public.academy_continue_json(p_user),
    'tracks', coalesce(
      (select jsonb_agg(
         jsonb_build_object(
           'id', t.id,
           'title', t.title,
           'levelId', t.level_id,
           'levelName', (select l.name from public.access_levels l where l.id = t.level_id),
           'locked', public.academy_xp_missing(p_user, t.level_id) is not null,
           'xpMissing', public.academy_xp_missing(p_user, t.level_id),
           'courses', t.courses
         )
         order by t.position, t.created_at, t.id
       )
       from (
         select t0.*, (
           select jsonb_agg(public.academy_course_card(p_user, c) order by c.position, c.created_at, c.id)
           from public.academy_courses c
           where c.track_id = t0.id and public.academy_course_visible(p_user, c)
         ) as courses
         from public.academy_tracks t0
         where t0.status = 'published'
       ) t
       where t.courses is not null),
      '[]'::jsonb
    )
  );
end;
$$;

notify pgrst, 'reload schema';
