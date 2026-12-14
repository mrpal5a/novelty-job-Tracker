-- ============================================================
-- 122_delete_permissions.sql
-- Delete becomes its own permission in each record area, so one person in
-- a department can delete while another can only edit (or only view).
-- Needs 121 (per-person exceptions) first.
--
-- Nobody gains or loses anything on the day this runs:
--   - Where delete rode on edit, every department holding the edit
--     permission is given the new delete permission.
--   - Where delete was Admin only (jobs, job cards, shade cards, printing
--     units) nobody is given it; Admin, as super admin, keeps it.
--   - register_view is new (Follow-ups view-only); everyone who manages the
--     Register gets it.
-- The app checks delete as "delete AND edit", so a delete tick without edit
-- does nothing.
--
-- The four database delete rules that named a permission or Admin now ask
-- for the delete permission (super admin still passes dept_has_permission).
--
-- ROLLBACK: ~/novelty-change-backups/2026-12-14_migration122_rollback.sql
-- ============================================================

INSERT INTO public.department_feature_permissions (department_id, feature_key)
SELECT f.department_id, pair.del
FROM public.department_feature_permissions f
JOIN (VALUES
  ('job_separation_edit',            'job_separation_delete'),
  ('dies_plates_edit',               'dies_plates_delete'),
  ('cylinders_edit',                 'cylinders_delete'),
  ('stock_edit',                     'stock_delete'),
  ('paper_stock_manage',             'paper_stock_delete'),
  ('bom_decide',                     'bom_delete'),
  ('dispatch_notifications',         'dispatch_notifications_delete'),
  ('party_contacts_manage',          'party_contacts_delete'),
  ('notification_recipients_manage', 'notification_recipients_delete'),
  ('prepress_todo_manage',           'prepress_todo_delete'),
  ('register_manage',                'register_view'),
  ('register_manage',                'register_delete'),
  ('machine_board_manage',           'machine_board_delete')
) AS pair(edit, del) ON pair.edit = f.feature_key
ON CONFLICT (department_id, feature_key) DO NOTHING;

ALTER POLICY "Admin can delete party contacts" ON public.party_contacts
  USING (dept_has_permission('party_contacts_delete'));
ALTER POLICY "Admin can delete internal notification recipients" ON public.internal_notification_recipients
  USING (dept_has_permission('notification_recipients_delete'));
ALTER POLICY "Dispatch/Admin can delete pending dispatch notifications" ON public.pending_dispatch_notifications
  USING (dept_has_permission('dispatch_notifications_delete'));
ALTER POLICY shade_cards_delete_super_admin ON public.shade_cards
  USING (dept_has_permission('shade_card_delete'));

-- Follow-ups view-only: the Register's lists are read with the person's own
-- login, so its read rules take register_view as well as register_manage.
ALTER POLICY register_accounts_select_admin ON public.register_accounts
  USING (dept_has_permission('register_view') OR dept_has_permission('register_manage'));
ALTER POLICY register_deals_select_admin ON public.register_deals
  USING (dept_has_permission('register_view') OR dept_has_permission('register_manage'));
ALTER POLICY register_activities_select_admin ON public.register_activities
  USING (dept_has_permission('register_view') OR dept_has_permission('register_manage'));
