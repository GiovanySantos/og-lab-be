-- OG Lab removes a lesson video's metadata itself, as it does a photo's,
-- and never refuses a video for it (the owner, 2027-01-01;
-- docs/decisions/2027-01-01-academy-video-metadata.md). The Worker cleans
-- each part before it reaches R2: from the first part, which holds the
-- file's whole index, it computes a cleaning plan (where the one mdat
-- starts, and the byte ranges to zero after it) that every later part
-- follows. The plan is kept here, with the first part's ETag:
--
--   - academy_videos.clean_plan, `{ "mediaAt": n, "zero": [[start, end], …] }`,
--     at most 4096 ranges, written only by academy_upload_first_part_done;
--   - academy_upload_part_target answers what academy_upload_part answers
--     plus where the part lies (offsetBytes), the file's size (fileBytes) and,
--     after the first part, the plan; a later part before the first is stored
--     is OGK10 (parts-missing);
--   - academy_upload_first_part_done records part 1 with its plan; a plan
--     other than the one stored (the first part sent again with other bytes)
--     forgets the later parts, cleaned by the old one;
--   - academy_upload_part_done no longer takes part 1, nor a later part
--     before the plan;
--   - academy_complete_upload refuses an upload with no plan (OGK10), so a
--     file whose parts were not cleaned is never joined.
--
-- Additive: one column, two functions, and two functions replaced with their
-- signatures, their grants kept. academy_upload_part stays for the Worker
-- before this one.

alter table public.academy_videos
  add column clean_plan jsonb
    constraint academy_videos_clean_plan_form check (
      clean_plan is null
      or (
        jsonb_typeof(clean_plan) = 'object'
        and jsonb_typeof(clean_plan -> 'mediaAt') = 'number'
        and jsonb_typeof(clean_plan -> 'zero') = 'array'
        and jsonb_array_length(clean_plan -> 'zero') <= 4096
      )
    );

comment on column public.academy_videos.clean_plan is
  'How the Worker cleans the parts after the first of the upload: where the one mdat starts and the byte ranges to zero. Written only by academy_upload_first_part_done.';

-- PUT /academy/uploads/{videoId}/parts/{n}: what that part must be, where it
-- lies, and the plan that cleans it.
create function public.academy_upload_part_target(p_user uuid, p_video uuid, p_part integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos := public.academy_find_upload(p_user, p_video, false);
begin
  if v_video.state <> 'uploading' or v_video.r2_upload_id is null or v_video.lesson_id is null then
    raise exception 'the upload is not running'
      using errcode = 'OGK09';
  end if;

  if p_part is null or p_part not between 1 and v_video.part_count then
    raise exception 'no such part'
      using errcode = 'OGA06';
  end if;

  if p_part > 1 and v_video.clean_plan is null then
    raise exception 'the first part is not stored'
      using errcode = 'OGK10';
  end if;

  return jsonb_build_object(
    'objectKey', v_video.object_key,
    'uploadId', v_video.r2_upload_id,
    'partNumber', p_part,
    'sizeBytes', case
      when p_part < v_video.part_count then v_video.part_size::bigint
      else v_video.reserved_bytes - v_video.part_size::bigint * (v_video.part_count - 1)
    end,
    'offsetBytes', v_video.part_size::bigint * (p_part - 1),
    'fileBytes', v_video.reserved_bytes,
    'plan', case when p_part = 1 then null else v_video.clean_plan end
  );
end;
$$;

-- After R2 accepted the cleaned first part: keeps its ETag and the plan.
create function public.academy_upload_first_part_done(p_user uuid, p_video uuid, p_etag text, p_plan jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos := public.academy_find_upload(p_user, p_video, true);
begin
  if v_video.state <> 'uploading' or v_video.r2_upload_id is null then
    raise exception 'the upload is not running'
      using errcode = 'OGK09';
  end if;

  if p_etag is null or char_length(p_etag) not between 1 and 200
    or p_plan is null or jsonb_typeof(p_plan) <> 'object'
    or jsonb_typeof(p_plan -> 'mediaAt') is distinct from 'number'
    or jsonb_typeof(p_plan -> 'zero') is distinct from 'array'
    or jsonb_array_length(p_plan -> 'zero') > 4096 then
    raise exception 'the part is invalid'
      using errcode = 'OGA06';
  end if;

  if v_video.clean_plan is distinct from p_plan then
    delete from public.academy_video_parts where video_id = p_video and part_number > 1;
  end if;

  update public.academy_videos set clean_plan = p_plan where id = p_video returning * into v_video;

  insert into public.academy_video_parts (video_id, part_number, etag)
  values (p_video, 1, p_etag)
  on conflict (video_id, part_number) do update set etag = excluded.etag, uploaded_at = now();

  return public.academy_upload_json(v_video);
end;
$$;

-- After R2 accepted a later part: keeps its ETag (a part sent again
-- replaces it). Part 1 goes through academy_upload_first_part_done.
create or replace function public.academy_upload_part_done(p_user uuid, p_video uuid, p_part integer, p_etag text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos := public.academy_find_upload(p_user, p_video, true);
begin
  if v_video.state <> 'uploading' or v_video.r2_upload_id is null then
    raise exception 'the upload is not running'
      using errcode = 'OGK09';
  end if;

  if p_part is null or p_part not between 2 and v_video.part_count
    or p_etag is null or char_length(p_etag) not between 1 and 200 then
    raise exception 'the part is invalid'
      using errcode = 'OGA06';
  end if;

  if v_video.clean_plan is null then
    raise exception 'the first part is not stored'
      using errcode = 'OGK10';
  end if;

  insert into public.academy_video_parts (video_id, part_number, etag)
  values (p_video, p_part, p_etag)
  on conflict (video_id, part_number) do update set etag = excluded.etag, uploaded_at = now();

  return public.academy_upload_json(v_video);
end;
$$;

-- POST /academy/uploads/{videoId}/complete, first step: every part is in,
-- cleaned by a plan; the video goes to checking and the Worker completes
-- the multipart upload.
create or replace function public.academy_complete_upload(p_user uuid, p_video uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_video public.academy_videos := public.academy_find_upload(p_user, p_video, true);
begin
  if v_video.state <> 'uploading' or v_video.r2_upload_id is null or v_video.lesson_id is null then
    raise exception 'the upload is not running'
      using errcode = 'OGK09';
  end if;

  if v_video.clean_plan is null
    or (select count(*) from public.academy_video_parts where video_id = p_video) <> v_video.part_count then
    raise exception 'a part is missing'
      using errcode = 'OGK10';
  end if;

  update public.academy_videos set state = 'checking' where id = p_video;

  return jsonb_build_object(
    'videoId', v_video.id,
    'objectKey', v_video.object_key,
    'uploadId', v_video.r2_upload_id,
    'sizeBytes', v_video.reserved_bytes,
    'durationSeconds', v_video.duration_seconds,
    'width', v_video.width,
    'height', v_video.height,
    'parts', (
      select jsonb_agg(jsonb_build_object('partNumber', x.part_number, 'etag', x.etag) order by x.part_number)
      from public.academy_video_parts x
      where x.video_id = p_video
    )
  );
end;
$$;

revoke all on function public.academy_upload_part_target(uuid, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.academy_upload_first_part_done(uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.academy_upload_part_target(uuid, uuid, integer) to service_role;
grant execute on function public.academy_upload_first_part_done(uuid, uuid, text, jsonb) to service_role;

notify pgrst, 'reload schema';
