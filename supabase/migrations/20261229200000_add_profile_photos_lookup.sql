-- The profile photos of other members by nickname (profile v1, reading 15;
-- owner, 2026-12-29: the photo shows wherever a person's avatar shows). The
-- app asks for the nicknames on screen and draws each photo in the avatar;
-- any active member already reads an attached avatar image
-- (media_image_readable), so this tells nothing a member could not read.
-- Additive: one new function; the Worker before this one does not call it.

-- GET /profile/photos: one {nickname, imageId} per distinct nickname asked,
-- in the order asked; imageId is null for a nickname with no photo and for
-- one no account holds, so the answer never tells which.
create function public.profile_photos_of(p_user uuid, p_nicknames text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.profile_require_member(p_user);

  return coalesce(
    (
      select jsonb_agg(
        jsonb_build_object('nickname', asked.nickname, 'imageId', p.photo_id)
        order by asked.position
      )
      from (
        select n.nickname, min(n.position) as position
        from unnest(p_nicknames) with ordinality as n(nickname, position)
        group by n.nickname
      ) asked
      left join public.profiles p on p.nickname = asked.nickname
    ),
    '[]'::jsonb
  );
end;
$$;

revoke all on function public.profile_photos_of(uuid, text[]) from public, anon, authenticated, service_role;
grant execute on function public.profile_photos_of(uuid, text[]) to service_role;

notify pgrst, 'reload schema';
