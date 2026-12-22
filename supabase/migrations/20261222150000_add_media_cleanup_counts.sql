-- The images' removal backlog for «Saúde» (data v1, `storage.cleanup`,
-- owner 2026-12-21), and an erased account's images marked deleted when the
-- foreign key sets their owner to null, so they count from that moment.
-- Additive: one trigger and one function; the Worker before this one calls
-- neither.

-- When erasing an account sets an image's user_id to null, the image is
-- deleted now: its deleted_at is when the account went.
create function public.media_images_forget_owner()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if new.user_id is null and old.user_id is not null and new.state <> 'deleted' then
    new.state := 'deleted';
    new.deleted_at := now();
  end if;

  return new;
end;
$$;

create trigger media_images_forget_owner
before update of user_id on public.media_images
for each row execute function public.media_images_forget_owner();

-- Images of accounts erased before this migration.
update public.media_images
set state = 'deleted', deleted_at = now()
where user_id is null and state <> 'deleted';

-- How far the hourly removal is behind: deleted images still stored two
-- hours after their deletion, and pending images still stored more than an
-- hour past their expiry. Either above zero means the removal has stopped.
create function public.media_cleanup_counts()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'awaitingRemoval',
    (select count(*) from public.media_images where state = 'deleted' and deleted_at < now() - interval '2 hours'),
    'expiredPending',
    (select count(*) from public.media_images where state = 'pending' and expires_at < now() - interval '1 hour')
  );
$$;

revoke all on function public.media_images_forget_owner() from public, anon, authenticated, service_role;
revoke all on function public.media_cleanup_counts() from public, anon, authenticated, service_role;
grant execute on function public.media_cleanup_counts() to service_role;

notify pgrst, 'reload schema';
