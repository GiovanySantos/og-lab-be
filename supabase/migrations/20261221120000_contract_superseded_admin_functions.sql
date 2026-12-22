-- Contract step (expand/contract, docs/workflow.md) for functions that earlier
-- migrations kept only "for the Worker version before this one". Every
-- deployed Worker is at og-lab-be #53 or later, and none of them calls these
-- functions any more:
--
-- - admin_confirm_password_reset (20261130120500, replaced in
--   20261208120100): the last caller went in #25, when the admin's reset
--   moved to a random password nobody sees plus a recovery e-mail. Dropped.
-- - diary_admin_reports (20261211120100): the Worker stopped reading it in
--   #45, when Diários and Discussões moved to one report queue, and no SQL
--   function calls it. Dropped.
-- - diary_admin_ignore, diary_admin_delete_message and diary_admin_suspend
--   (20261211120100): called since #45 only from report_admin_ignore,
--   report_admin_delete_message and report_admin_suspend. They stay as
--   helpers; the service role loses EXECUTE, as the partner_room_admin_*
--   helpers of 20261220120000 never had it.
-- - report_admin_queue (20261214130000) and report_admin_list
--   (20261218130000): the Worker reads report_admin_entries since #53, which
--   calls report_admin_list, which calls report_admin_queue. They stay as
--   helpers; the service role loses EXECUTE.
-- - access_my_access (20261208140300): the Worker reads
--   access_my_access_today since #38, which calls it. It stays as a helper;
--   the service role loses EXECUTE.
-- - access_decide (20261208140300): no Worker ever called it; every route
--   decides inside its own function (diary_allows, discussion_allows,
--   partner_allows, access_my_access, admin_access_check). It stays as a
--   helper; the service role loses EXECUTE.
--
-- Every caller above is SECURITY DEFINER and runs as the functions' owner, so
-- revoking the service role's EXECUTE changes no answer. A Worker before #53
-- would lose GET /admin/reports, and one before #25 the admin's reset.

drop function public.admin_confirm_password_reset(uuid, uuid);
drop function public.diary_admin_reports(uuid);

revoke all on function public.diary_admin_ignore(uuid, uuid) from service_role;
revoke all on function public.diary_admin_delete_message(uuid, uuid) from service_role;
revoke all on function public.diary_admin_suspend(uuid, uuid, text, text, boolean) from service_role;
revoke all on function public.report_admin_queue(uuid) from service_role;
revoke all on function public.report_admin_list(uuid) from service_role;
revoke all on function public.access_my_access(uuid) from service_role;
revoke all on function public.access_decide(uuid, text, text) from service_role;

notify pgrst, 'reload schema';
