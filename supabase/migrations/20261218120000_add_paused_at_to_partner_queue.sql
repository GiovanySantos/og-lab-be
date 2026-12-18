-- Parceiros, round 3 (docs/decisions.md, 2026-12-18): the moderation's queue
-- pages its «Pausados» filter by the instant each space was paused, most
-- recent first (contracts/partners/v1, reading 6), and the next page's cursor
-- is that instant and the id of the page's last space. A review item does not
-- carry the instant, so the backend could not write that cursor. This
-- migration replaces partner_reviews, with the same signature, filters and
-- orders, so that each entry of `reviews` also holds `pausedAt` (the instant
-- as access_instant writes it, or null when the space is not paused). The
-- backend reads it for the cursor and never answers it: the contract's review
-- item stays as it is. No route called the function before this migration.

create or replace function public.partner_reviews(
  p_user uuid,
  p_filter text,
  p_after_at timestamptz,
  p_after_name text,
  p_after_id uuid,
  p_limit integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.partner_require_moderate(p_user);
  perform public.partner_check_limit(p_limit);

  if p_filter is null
    or p_filter not in ('pending', 'paused', 'all')
    or (p_after_id is not null and p_filter in ('pending', 'paused') and (p_after_at is null or p_after_name is not null))
    or (p_after_id is not null and p_filter = 'all' and (p_after_name is null or p_after_at is not null))
    or (p_after_id is null and (p_after_at is not null or p_after_name is not null)) then
    raise exception 'the list request is invalid'
      using errcode = 'OGA06';
  end if;

  return jsonb_build_object(
    'reviews',
    coalesce(
      (
        select jsonb_agg(
          public.partner_review_item_json(page.s) || jsonb_build_object(
            'pausedAt', case when (page.s).paused then public.access_instant((page.s).paused_at) end
          )
          order by page.ordinal
        )
        from (
          select s, row_number() over (
            order by
              case when p_filter = 'pending' then s.submitted_at end,
              case when p_filter = 'pending' then s.id end,
              case when p_filter = 'paused' then s.paused_at end desc,
              case when p_filter = 'paused' then s.id end desc,
              case when p_filter = 'all' then (public.partner_review_name(s)).name_sort end,
              case when p_filter = 'all' then s.id end
          ) as ordinal
          from public.partner_spaces s
          where s.submitted_at is not null
            and (p_filter <> 'pending' or s.review_state = 'pending')
            and (p_filter <> 'paused' or s.paused)
            and (
              p_after_id is null
              or (p_filter = 'pending' and (s.submitted_at, s.id) > (p_after_at, p_after_id))
              or (p_filter = 'paused' and (s.paused_at, s.id) < (p_after_at, p_after_id))
              or (p_filter = 'all' and ((public.partner_review_name(s)).name_sort, s.id) > (p_after_name, p_after_id))
            )
          order by ordinal
          limit p_limit
        ) page
      ),
      '[]'::jsonb
    ),
    'counts', jsonb_build_object(
      'pending', (select count(*) from public.partner_spaces where review_state = 'pending'),
      'paused', (select count(*) from public.partner_spaces where paused),
      'all', (select count(*) from public.partner_spaces where submitted_at is not null)
    )
  );
end;
$$;

revoke all on function public.partner_reviews(uuid, text, timestamptz, text, uuid, integer) from public, anon, authenticated, service_role;

grant execute on function public.partner_reviews(uuid, text, timestamptz, text, uuid, integer) to service_role;
