-- What a Professor may name as a text's readers (library v1, reading 13;
-- the owner, 2026-12-28: «quem cria o texto deve ter controle disso»). See
-- docs/decisions/2026-12-28-library-audiences.md.
--
-- library_audiences answers GET /library/audiences for whoever holds
-- biblioteca create-content: the levels and plans by rank, and every role
-- that is not a system role (admin, superadmin) by name in code point order,
-- then by id. Names only, never who holds a role. library_write_audience
-- still checks what a save names.
--
-- Additive: one new function; nothing the Worker reads changes shape.

create function public.library_audiences(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.library_allows(p_user, 'create-content') then
    raise exception 'the account does not create texts'
      using errcode = 'OGA01';
  end if;

  return jsonb_build_object(
    'levels',
    coalesce(
      (select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name) order by l.rank) from public.access_levels l),
      '[]'::jsonb
    ),
    'plans',
    coalesce(
      (select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.rank) from public.access_plans p),
      '[]'::jsonb
    ),
    'roles',
    coalesce(
      (select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name) order by r.name collate "C", r.id)
       from public.roles r
       where not r.is_system),
      '[]'::jsonb
    )
  );
end;
$$;

revoke all on function public.library_audiences(uuid) from public, anon, authenticated, service_role;
grant execute on function public.library_audiences(uuid) to service_role;

notify pgrst, 'reload schema';
