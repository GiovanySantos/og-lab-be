-- The access audit log (auth layer spec, decision 4 and M11): one row for
-- every write by the staff panel or the operator's script that changes
-- something; a refused write or a repeat that changes nothing writes none.
-- Rows are written only inside the access functions and never change: the
-- service role may only read them, and the triggers below refuse update,
-- delete and truncate, the table owner included.
--
-- No foreign keys, so a row outlives the account, role or class it names.
-- details holds names and ids, never a password or an e-mail.

create table public.access_audit_log (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  -- The admin who acted; null for the operator's first-admin script.
  actor_id uuid,
  action text not null
    constraint access_audit_log_action_known check (
      action in (
        'account_created',
        'account_renamed',
        'account_deactivated',
        'account_reactivated',
        'password_reset',
        'account_roles_changed',
        'role_created',
        'role_renamed',
        'role_deleted',
        'live_class_roles_changed',
        'operator_grant_admin'
      )
    ),
  target_user_id uuid,
  role_id uuid,
  live_class_id text,
  details jsonb not null default '{}'::jsonb
);

comment on table public.access_audit_log is
  'Every change to accounts, roles and live-class access. Written only by the access functions; never updated or deleted.';

create function public.access_audit_log_refuse_change()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  raise exception 'access_audit_log rows are never changed or removed'
    using errcode = 'OGA10';
end;
$$;

revoke all on function public.access_audit_log_refuse_change() from public, anon, authenticated, service_role;

create trigger access_audit_log_no_update_or_delete
  before update or delete on public.access_audit_log
  for each row execute function public.access_audit_log_refuse_change();

create trigger access_audit_log_no_truncate
  before truncate on public.access_audit_log
  for each statement execute function public.access_audit_log_refuse_change();

alter table public.access_audit_log enable row level security;
revoke all on table public.access_audit_log from public, anon, authenticated, service_role;
revoke all on sequence public.access_audit_log_id_seq from public, anon, authenticated, service_role;
grant select on table public.access_audit_log to service_role;
