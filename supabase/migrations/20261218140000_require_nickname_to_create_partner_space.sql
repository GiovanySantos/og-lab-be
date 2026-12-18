-- Parceiros (docs/decisions.md, 2026-12-18, «A partner space needs a
-- nickname»): only an account with a nickname creates a space
-- (contracts/partners/v1, reading 2). This migration replaces partner_create,
-- with the same signature, checks and grants, so that it raises OGD01
-- (nickname-required, diary_require_nickname, as POST /diaries and POST
-- /discussions do) after the access check and before the insert that answers
-- OGP01 (space-exists). A Worker before this one maps OGD01 to no partner
-- refusal and answers 503 for that account alone; every other answer is
-- unchanged.

create or replace function public.partner_create(
  p_user uuid,
  p_section text,
  p_content jsonb,
  p_name_sort text,
  p_search_text text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_space public.partner_spaces;
begin
  if not exists (select 1 from public.partner_sections where id = p_section) then
    raise exception 'no such section'
      using errcode = 'OGA06';
  end if;

  if not public.partner_allows(p_user, p_section, 'create-space') then
    raise exception 'the account cannot keep a space in this section'
      using errcode = 'OGA01';
  end if;

  perform public.diary_require_nickname(p_user);

  begin
    insert into public.partner_spaces (section_id, owner_id)
    values (p_section, p_user)
    returning * into v_space;
  exception
    when unique_violation then
      raise exception 'the account already has a space in this section'
        using errcode = 'OGP01';
  end;

  perform public.partner_write_content(v_space.id, 'draft', p_content, p_name_sort, p_search_text);

  return public.partner_own_json(v_space);
end;
$$;
