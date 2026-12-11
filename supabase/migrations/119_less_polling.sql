-- ============================================================
-- 119_less_polling.sql
-- Database side of cutting Vercel server calls (2026-12-11). Four parts,
-- all additive; nothing is deleted or rewritten.
--
-- 1. data_versions goes Realtime. Browsers used to ask GET /api/data-versions
--    every 30 s, and the BOM / dispatch badges asked their APIs every 2 min,
--    mostly to hear "nothing changed". Now they listen to this one tiny table
--    (one row per watched table, bumped once per statement, ~90 times a
--    working day) and refetch only when a counter moves.
--    - SELECT for signed-in users: it says only "table X changed", the same
--      answer GET /api/data-versions already gave any signed-in user.
--    - changed_by: who made the change (same lookup as the activity log,
--      089), so a browser skips the echo of its own save.
-- 2. note_reads readable team-wide. The notes feed read it twice per call:
--    the caller's own rows with their token, then everyone's (read receipts)
--    with the service key. Receipts are already shown to the whole team, so
--    one read with the caller's own token now does both.
-- 3. my_session_is_live(): the signed-in user's own session check, callable
--    with their own token (session_is_live() needs the service key and
--    takes any session id). It can only ever answer about the caller.
-- 4. company_settings readable by anyone: name, address, support email and
--    logo — the branding /track already shows the public. Read with the
--    public key instead of the service key.
-- ============================================================

-- 1. data_versions ---------------------------------------------------------
ALTER TABLE data_versions ADD COLUMN IF NOT EXISTS changed_by UUID;

CREATE OR REPLACE FUNCTION bump_data_version()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  claims  JSONB;
  v_actor UUID;
BEGIN
  -- Same rule as log_activity (089): the service role names the real user in
  -- the x-actor-id header the middleware sets; a user token is its own sub.
  BEGIN
    claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
    IF claims ->> 'role' = 'service_role' THEN
      v_actor := (NULLIF(current_setting('request.headers', true), '')::jsonb ->> 'x-actor-id')::uuid;
    ELSE
      v_actor := (claims ->> 'sub')::uuid;
    END IF;
  EXCEPTION WHEN others THEN
    v_actor := NULL; -- a malformed header must never block the write
  END;

  INSERT INTO data_versions (name, version, changed_at, changed_by)
  VALUES (TG_TABLE_NAME, 1, now(), v_actor)
  ON CONFLICT (name) DO UPDATE
    SET version = data_versions.version + 1, changed_at = now(), changed_by = v_actor;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION bump_data_version() FROM PUBLIC, anon, authenticated;

GRANT SELECT ON data_versions TO authenticated;
DROP POLICY IF EXISTS "Signed-in users can read change counters" ON data_versions;
CREATE POLICY "Signed-in users can read change counters"
  ON data_versions FOR SELECT TO authenticated USING (true);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'data_versions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE data_versions;
  END IF;
END $$;

-- 2. note_reads ------------------------------------------------------------
DROP POLICY IF EXISTS "Users can read their own note-read state" ON note_reads;
DROP POLICY IF EXISTS "Signed-in users can read note receipts" ON note_reads;
CREATE POLICY "Signed-in users can read note receipts"
  ON note_reads FOR SELECT TO authenticated USING (true);

-- 3. my_session_is_live() --------------------------------------------------
CREATE OR REPLACE FUNCTION public.my_session_is_live()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.sessions
    WHERE id = NULLIF(auth.jwt() ->> 'session_id', '')::uuid
      AND user_id = auth.uid()
      AND (not_after IS NULL OR not_after > now())
  );
$$;

REVOKE ALL ON FUNCTION public.my_session_is_live() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_session_is_live() TO authenticated;

-- 4. company_settings ------------------------------------------------------
GRANT SELECT ON company_settings TO anon, authenticated;
DROP POLICY IF EXISTS "Anyone can read company branding" ON company_settings;
CREATE POLICY "Anyone can read company branding"
  ON company_settings FOR SELECT TO anon, authenticated USING (true);
