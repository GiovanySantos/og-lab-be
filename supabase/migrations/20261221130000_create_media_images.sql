-- Images (og-lab-fe docs/specs/media.md, contracts/media/v1): one row per
-- image an account sent. The bytes live in the environment's private R2
-- bucket under img/<id>, with every metadata removed by the backend before
-- they are stored; this table decides who reads an image and when its file
-- is removed.
--
-- An image is pending until an area attaches it (the profile photo, a
-- message: their own migrations), readable by its sender alone and removed
-- 24 hours after it was sent. A deleted image, an expired pending one, and
-- every image of an erased account (user_id set to null by the foreign key)
-- are unreadable at once; the backend's hourly job removes their files from
-- R2 and then their rows (media_images_due, media_image_forget).
--
-- The backend reads and writes the table only through the SECURITY DEFINER
-- functions below, under the service role; nobody else reaches it.

create table public.media_images (
  id uuid primary key,
  -- Null once the account is erased: its images are then due for removal.
  user_id uuid
    references auth.users (id) on delete set null,
  use text not null
    constraint media_images_use_known check (use in ('avatar', 'message')),
  state text not null default 'pending'
    constraint media_images_state_known check (state in ('pending', 'attached', 'deleted')),
  content_type text not null
    constraint media_images_type_known check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  -- The stored file's size, after its metadata was removed (media v1, «Limits»).
  bytes integer not null
    constraint media_images_bytes_range check (bytes between 1 and 5242880),
  width integer not null
    constraint media_images_width_range check (width between 1 and 4096),
  height integer not null
    constraint media_images_height_range check (height between 1 and 4096),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  deleted_at timestamptz,
  constraint media_images_deleted_consistent check ((state = 'deleted') = (deleted_at is not null))
);

comment on table public.media_images is
  'Each image an account sent (media v1): who sent it, its use, type, size and state. The bytes are in R2 under img/<id>. Read by the backend under the service role; written only by the media functions.';

create index media_images_user_idx on public.media_images (user_id);
create index media_images_due_idx on public.media_images (state, expires_at);

alter table public.media_images enable row level security;
revoke all on table public.media_images from public, anon, authenticated, service_role;
grant select on table public.media_images to service_role;

-- An active account in standing ok; any other is refused (OGM01), which the
-- backend answers with 503: its own gate already refused such an account.
create function public.media_require_member(p_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.account_status where user_id = p_user and is_active)
    or (public.access_account_row(p_user)).standing <> 'ok' then
    raise exception 'the account cannot use images'
      using errcode = 'OGM01';
  end if;
end;
$$;

-- Records a pending image before its bytes are stored, so a file is never in
-- R2 without a row that removes it. Answers the image as media v1 writes it.
create function public.media_image_create(
  p_user uuid,
  p_id uuid,
  p_use text,
  p_content_type text,
  p_bytes integer,
  p_width integer,
  p_height integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_image public.media_images;
begin
  perform public.media_require_member(p_user);

  insert into public.media_images (id, user_id, use, content_type, bytes, width, height, expires_at)
  values (p_id, p_user, p_use, p_content_type, p_bytes, p_width, p_height, now() + interval '24 hours')
  returning * into v_image;

  return jsonb_build_object(
    'id', v_image.id,
    'use', v_image.use,
    'contentType', v_image.content_type,
    'bytes', v_image.bytes,
    'width', v_image.width,
    'height', v_image.height,
    'expiresAt', to_char(v_image.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
end;
$$;

-- The image's type when p_user may read it now, else null (media v1,
-- readings chosen 1): a pending image by its sender before it expires; an
-- attached profile photo by any active member. An image in a message joins
-- here with the areas that attach it.
create function public.media_image_readable(p_user uuid, p_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_image public.media_images;
begin
  perform public.media_require_member(p_user);

  select * into v_image from public.media_images where id = p_id;

  if not found or v_image.user_id is null then
    return null;
  end if;

  if v_image.state = 'pending' and v_image.user_id = p_user and v_image.expires_at > now() then
    return v_image.content_type;
  end if;

  if v_image.state = 'attached' and v_image.use = 'avatar' then
    return v_image.content_type;
  end if;

  return null;
end;
$$;

-- Marks a pending image of p_user deleted, when its bytes could not be stored.
create function public.media_image_discard(p_user uuid, p_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.media_images
  set state = 'deleted', deleted_at = now()
  where id = p_id and user_id = p_user and state = 'pending';

  return 1;
end;
$$;

-- The ids whose files are due for removal, oldest first, at most p_limit: a
-- deleted image, a pending one past its expiry, and any of an erased account.
create function public.media_images_due(p_limit integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(due.id), '[]'::jsonb)
  from (
    select id
    from public.media_images
    where state = 'deleted'
      or user_id is null
      or (state = 'pending' and expires_at <= now())
    order by created_at, id
    limit greatest(least(p_limit, 1000), 0)
  ) as due;
$$;

-- Deletes the rows of removed files; only rows still due are deleted, so an
-- image attached meanwhile is kept. Answers how many rows went.
create function public.media_image_forget(p_ids uuid[])
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.media_images
  where id = any (p_ids)
    and (state = 'deleted' or user_id is null or (state = 'pending' and expires_at <= now()));

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.media_require_member(uuid) from public, anon, authenticated, service_role;
revoke all on function public.media_image_create(uuid, uuid, text, text, integer, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.media_image_readable(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.media_image_discard(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.media_images_due(integer) from public, anon, authenticated, service_role;
revoke all on function public.media_image_forget(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.media_image_create(uuid, uuid, text, text, integer, integer, integer) to service_role;
grant execute on function public.media_image_readable(uuid, uuid) to service_role;
grant execute on function public.media_image_discard(uuid, uuid) to service_role;
grant execute on function public.media_images_due(integer) to service_role;
grant execute on function public.media_image_forget(uuid[]) to service_role;

notify pgrst, 'reload schema';
