-- GET /admin/academy answers the teachers by nickname (contracts/academy/v1,
-- admin-academy.default.json: «teachers»: id and nickname, both text), and
-- the app refuses an answer with a nickname that is not text. On beta an
-- admin account with no profile nickname came back as «nickname»: null, so
-- «Pedidos de vídeo» and «Trilhas e cursos», which read that one answer,
-- both failed (Gio's test, 2027-01-02). An account with no nickname cannot
-- be chosen by name, so the list leaves it out. Same signature, same
-- grants: the function only gains the filter.

create or replace function public.academy_teachers_json()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(public.academy_person_json(t.user_id) order by public.discussion_nickname(t.user_id) collate "C", t.user_id),
    '[]'::jsonb
  )
  from (
    select distinct u.user_id
    from public.user_roles u
    join public.account_status s on s.user_id = u.user_id and s.is_active
  ) t
  where (public.access_holds_admin(t.user_id) or public.academy_allows(t.user_id, 'create-content'))
    and public.discussion_nickname(t.user_id) is not null;
$$;

notify pgrst, 'reload schema';
