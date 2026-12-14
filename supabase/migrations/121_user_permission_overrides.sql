-- ============================================================
-- 121_user_permission_overrides.sql
-- Per-person exceptions on top of department permissions.
--
-- A person's access = their department's + their allows − their denies:
--   - deny wins over everything, except a super-admin department (nobody
--     can lock out the people who manage access);
--   - an allow never lifts a read-only department (viewers stay viewers);
--   - no row = exactly the department's access, as before this migration.
-- Same three kinds as the department tables: feature, stage, run_stage.
--
-- Written only by the server (service role, /api/team/[id]/permissions),
-- which allows super-admin departments only, never on oneself, never on a
-- super-admin target, never on team_manage. So there are no write policies
-- here: authenticated users may only read (their own rows; super admins all).
--
-- dept_has_permission() — the database check used by the feature-gated
-- RLS policies (stock, BOM, dispatch notifications, shade cards, register,
-- party contacts, notification recipients, delivery date) — now applies
-- the same rule. With the table empty it answers exactly as before, so this
-- migration can go live ahead of the code.
--
-- Activity Log: logged like the department permission tables; username is
-- stored on the row so the log can name the person (the trigger labels
-- rows with the row's own columns).
--
-- ROLLBACK: ~/novelty-change-backups/2026-12-14_migration121_rollback.sql
--   (restores the previous dept_has_permission, drops the table).
-- ============================================================

CREATE TABLE IF NOT EXISTS public.user_permission_overrides (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  username    text NOT NULL DEFAULT '',
  kind        text NOT NULL CHECK (kind IN ('feature', 'stage', 'run_stage')),
  key         text NOT NULL CHECK (key <> '' AND key <> 'team_manage'),
  effect      text NOT NULL CHECK (effect IN ('allow', 'deny')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, kind, key)
);

COMMENT ON TABLE public.user_permission_overrides IS
  'Per-person allow/deny on top of the department''s permissions (121). Written by the server only.';

ALTER TABLE public.user_permission_overrides ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_permission_overrides_read ON public.user_permission_overrides;
CREATE POLICY user_permission_overrides_read ON public.user_permission_overrides
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR (SELECT dept_is_super_admin()));

REVOKE ALL ON public.user_permission_overrides FROM anon, authenticated;
GRANT SELECT ON public.user_permission_overrides TO authenticated;

DROP TRIGGER IF EXISTS log_activity ON public.user_permission_overrides;
CREATE TRIGGER log_activity AFTER INSERT OR UPDATE OR DELETE ON public.user_permission_overrides
  FOR EACH ROW EXECUTE FUNCTION public.log_activity('username', 'key', 'effect');

-- Super admin, then the person's deny, then their allow (not for a
-- read-only department), then the department's own grant.
CREATE OR REPLACE FUNCTION public.dept_has_permission(p_feature_key text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM departments d
    WHERE d.key = current_dept()
      AND (
        d.is_super_admin
        OR (
          NOT EXISTS (
            SELECT 1 FROM user_permission_overrides o
            WHERE o.user_id = auth.uid() AND o.kind = 'feature'
              AND o.key = p_feature_key AND o.effect = 'deny'
          )
          AND (
            EXISTS (
              SELECT 1 FROM department_feature_permissions p
              WHERE p.department_id = d.id AND p.feature_key = p_feature_key
            )
            OR (
              NOT d.is_read_only
              AND EXISTS (
                SELECT 1 FROM user_permission_overrides o
                WHERE o.user_id = auth.uid() AND o.kind = 'feature'
                  AND o.key = p_feature_key AND o.effect = 'allow'
              )
            )
          )
        )
      )
  );
$function$;

-- The dispatch email queue's add/remove rules named the departments
-- ('Dispatch', 'Admin') instead of asking for the permission, so a person's
-- exception couldn't reach them. On 2026-12-14 exactly those two hold
-- dispatch_notifications (Admin as super admin), so this changes nobody's
-- access today; from now on a deny or allow applies here too.
ALTER POLICY "Dispatch/Admin can insert pending dispatch notifications" ON public.pending_dispatch_notifications
  WITH CHECK (dept_has_permission('dispatch_notifications'));
ALTER POLICY "Dispatch/Admin can delete pending dispatch notifications" ON public.pending_dispatch_notifications
  USING (dept_has_permission('dispatch_notifications'));
