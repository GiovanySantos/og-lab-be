-- The database backup (docs/backup.md,
-- docs/decisions/2027-01-02-database-backup.md): a daily encrypted copy of
-- each database, kept 30 days in prod and 7 in beta. An erased account is
-- gone from the database but still in the copies taken before, so a restore
-- must not bring it back.
--
-- Most erasures are scheduled (account_erasures: 7 days for 'self' and
-- 'banned', 30 for 'inactive'), and the pending row is in every copy taken
-- before the erasure, so privacy_purge erases the account again after a
-- restore. The superadmin's immediate erasure (admin_erase_account) leaves
-- no such row. account_erasure_log keeps, for 31 days, only the id of every
-- GoTrue user that was deleted and when: no e-mail, no name, nothing else of
-- the account. account_erasure_log_replay, run once after a restore, erases
-- again every logged account that the restored copy still holds.
--
-- The log fills from an AFTER DELETE trigger on auth.users, so every path
-- that deletes a user (account_erase, GoTrue's admin API) is covered without
-- touching account_erase. The daily job account-erasure-log-purge removes
-- rows older than 31 days, one day past the longest retention of a copy.
--
-- Additive: a new table, a trigger and two new functions; the Worker calls
-- none of them.

create table public.account_erasure_log (
  user_id uuid primary key,
  erased_at timestamptz not null default now()
);

comment on table public.account_erasure_log is
  'Ids of the GoTrue users deleted in the last 31 days, and when, so a restored backup can erase them again (account_erasure_log_replay). Nothing else of the account.';

create index account_erasure_log_erased_at_idx on public.account_erasure_log (erased_at);

alter table public.account_erasure_log enable row level security;
revoke all on table public.account_erasure_log from public, anon, authenticated, service_role;

create function public.account_erasure_log_record()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  insert into public.account_erasure_log (user_id)
  values (old.id)
  on conflict (user_id) do update set erased_at = excluded.erased_at;

  return old;
end;
$$;

revoke all on function public.account_erasure_log_record() from public, anon, authenticated, service_role;

create trigger account_erasure_log_record
after delete on auth.users
for each row execute function public.account_erasure_log_record();

-- After a restore (docs/backup.md): erases again every account the log
-- names that the database still holds, through account_erase, and answers
-- how many. Run by the operator only.
create function public.account_erasure_log_replay()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_count integer := 0;
begin
  for v_user in
    select l.user_id
    from public.account_erasure_log l
    where exists (select 1 from auth.users u where u.id = l.user_id)
    order by l.erased_at
  loop
    delete from public.account_erasures where user_id = v_user;
    perform public.account_erase(v_user);
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function public.account_erasure_log_replay() from public, anon, authenticated, service_role;

create function public.account_erasure_log_purge()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.account_erasure_log where erased_at < now() - interval '31 days';
  get diagnostics v_count = row_count;

  return v_count;
end;
$$;

revoke all on function public.account_erasure_log_purge() from public, anon, authenticated, service_role;

select cron.schedule('account-erasure-log-purge', '37 6 * * *', 'select public.account_erasure_log_purge()');
