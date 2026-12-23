-- LGPD plan, export (owner, 2026-12-22: the export carries the image files
-- too). media v1, reading 9: an account always reads its own attached images,
-- whatever area attached them, so «Baixar meus dados» can fetch each file
-- under GET /media/images/{id}. Everything else stays as 20261223140516 set
-- it: a pending image by its sender before it expires, an attached profile
-- photo by any active member, an attached message image by whoever may view
-- the diaries (and an admin while it is reported), nothing deleted, expired or
-- of an erased account.
create or replace function public.media_image_readable(p_user uuid, p_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_image public.media_images;
  v_message uuid;
begin
  perform public.media_require_member(p_user);

  select * into v_image from public.media_images where id = p_id;

  if not found or v_image.user_id is null then
    return null;
  end if;

  if v_image.state = 'pending' and v_image.user_id = p_user and v_image.expires_at > now() then
    return v_image.content_type;
  end if;

  if v_image.state = 'attached' and (v_image.use = 'avatar' or v_image.user_id = p_user) then
    return v_image.content_type;
  end if;

  if v_image.state = 'attached' and v_image.use = 'message' then
    select m.id into v_message from public.diary_messages m where m.image_id = p_id;

    if v_message is not null and (
      public.diary_allows(p_user, 'view')
      or (
        public.access_holds_admin(p_user)
        and exists (select 1 from public.diary_reports r where r.message_id = v_message and r.resolution_id is null)
      )
    ) then
      return v_image.content_type;
    end if;
  end if;

  return null;
end;
$$;

revoke all on function public.media_image_readable(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.media_image_readable(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
