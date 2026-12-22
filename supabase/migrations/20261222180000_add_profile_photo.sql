-- The profile photo (profile v1, reading 13; owner, 2026-12-22, from the
-- approved prototype). The app sends the photo as a media v1 `avatar` image,
-- then names it here: only the account's own pending avatar image, before it
-- expires, can become the photo. It is attached at once, so any active member
-- reads it (media_image_readable), and the previous photo is deleted at once:
-- unreadable, and its file removed by the hourly removal. Additive: a new
-- nullable column and two functions; the Worker before this one calls
-- neither.

alter table public.profiles
  add column photo_id uuid references public.media_images (id) on delete set null;

-- GET /profile/photo.
create function public.profile_photo_get(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.profile_require_member(p_user);

  return jsonb_build_object(
    'imageId',
    (select photo_id from public.profiles where user_id = p_user)
  );
end;
$$;

-- PUT /profile/photo: p_image null removes the photo. Answers the photo as
-- saved, or {"unusable": true} when p_image is not the account's own pending
-- avatar image (another account's, a message image, expired, deleted or
-- unknown alike). The current photo's id again changes nothing.
create function public.profile_photo_set(p_user uuid, p_image uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_current uuid;
begin
  perform public.profile_require_member(p_user);

  insert into public.profiles (user_id) values (p_user) on conflict (user_id) do nothing;

  select photo_id into v_current from public.profiles where user_id = p_user for update;

  if p_image is not distinct from v_current then
    return jsonb_build_object('imageId', v_current);
  end if;

  if p_image is not null then
    update public.media_images
    set state = 'attached'
    where id = p_image
      and user_id = p_user
      and use = 'avatar'
      and state = 'pending'
      and expires_at > now();

    if not found then
      return jsonb_build_object('unusable', true);
    end if;
  end if;

  if v_current is not null then
    update public.media_images
    set state = 'deleted', deleted_at = now()
    where id = v_current and state <> 'deleted';
  end if;

  update public.profiles
  set photo_id = p_image, updated_at = now()
  where user_id = p_user;

  return jsonb_build_object('imageId', p_image);
end;
$$;

revoke all on function public.profile_photo_get(uuid) from public, anon, authenticated, service_role;
revoke all on function public.profile_photo_set(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.profile_photo_get(uuid) to service_role;
grant execute on function public.profile_photo_set(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
