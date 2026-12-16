-- ============================================================
-- 124_recycle_bin.sql
-- Anything deleted in the app is kept here for 30 days and can be put back.
--
-- A BEFORE DELETE trigger copies the record first, so every delete button,
-- database function and the SQL editor are covered. One delete = one entry,
-- holding in `data`:
--   rows   the record, then every record the delete takes with it (a job's
--          runs, notes, logs), as they were
--   links  the records that only pointed at it and are about to be unlinked
--          (a die's plates): { t: table, c: column, v: id, ids: [...] }
--
-- If the copy can't be made the delete is refused: unlike the activity log,
-- losing it silently would defeat the point.
--
-- Only deletes a person makes are kept (trigger depth 0). What goes as part of
-- another delete is inside that entry, and internal housekeeping (stage
-- reverts, rewriting a department's permissions, trimming logs) is not kept.
-- Not covered: team logins (Supabase Auth owns them) and artwork files.
--
-- Entries past 30 days are refused here, hidden by the API, and removed by the
-- daily /api/cron/artwork-cleanup.
--
-- Keep the table list in step with src/lib/recycleBin.ts (a test checks it).
-- DEPLOY ORDER: apply BEFORE deploying the code. Nothing existing is changed
-- except four triggers, which now stand aside while a record is put back.
-- ROLLBACK: ~/novelty-change-backups/2026-12-16_migration124_rollback.sql
-- ============================================================

CREATE TABLE public.recycle_bin (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  deleted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Copied, with no foreign key, as in activity_log.
  actor_id    UUID,
  actor_name  TEXT,
  table_name  TEXT NOT NULL,
  row_id      TEXT NOT NULL,
  label       TEXT,               -- what a person calls it
  extra       INTEGER NOT NULL,   -- how many records went with it
  data        JSONB NOT NULL
);

-- Read and written by the API (service role) only: the copies hold prices.
ALTER TABLE public.recycle_bin ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.recycle_bin FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.recycle_bin TO service_role;

-- Every foreign key here is one column pointing at an `id`.
CREATE FUNCTION public.recycle_snapshot(p_table REGCLASS, p_id TEXT, p_snap JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  fk    RECORD;
  v_row JSONB;
  v_ids JSONB;
BEGIN
  FOR fk IN
    SELECT c.conrelid, r.relname, a.attname, c.confdeltype, pg_catalog.format_type(a.atttypid, a.atttypmod) AS typ
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_class r ON r.oid = c.conrelid
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f' AND c.confrelid = p_table AND c.confdeltype IN ('c', 'n')
     ORDER BY c.oid
  LOOP
    IF fk.confdeltype = 'n' THEN
      EXECUTE pg_catalog.format('SELECT jsonb_agg(x.id) FROM %s x WHERE x.%I = $1::%s', fk.conrelid::regclass, fk.attname, fk.typ)
         INTO v_ids USING p_id;
      IF v_ids IS NOT NULL THEN
        p_snap := jsonb_set(p_snap, '{links}', (p_snap->'links') || jsonb_build_object('t', fk.relname, 'c', fk.attname, 'v', p_id, 'ids', v_ids));
      END IF;
    ELSE
      FOR v_row IN EXECUTE pg_catalog.format('SELECT to_jsonb(x) FROM %s x WHERE x.%I = $1::%s', fk.conrelid::regclass, fk.attname, fk.typ) USING p_id
      LOOP
        -- Reached twice when it hangs off two records that both go.
        CONTINUE WHEN (p_snap->'rows') @> jsonb_build_array(jsonb_build_object('t', fk.relname, 'r', v_row));
        p_snap := jsonb_set(p_snap, '{rows}', (p_snap->'rows') || jsonb_build_object('t', fk.relname, 'r', v_row));
        IF v_row ? 'id' THEN
          p_snap := public.recycle_snapshot(fk.conrelid::regclass, v_row->>'id', p_snap);
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  RETURN p_snap;
END;
$$;

-- The trigger's arguments are the columns that name the record, in order.
-- SECURITY DEFINER: shade cards are deleted with the person's own login.
CREATE FUNCTION public.recycle_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row   JSONB := to_jsonb(OLD);
  v_snap  JSONB;
  claims  JSONB;
  v_actor UUID;
  v_name  TEXT;
  v_label TEXT;
BEGIN
  v_snap := public.recycle_snapshot(TG_RELID::regclass, v_row->>'id',
    jsonb_build_object('rows', jsonb_build_array(jsonb_build_object('t', TG_TABLE_NAME, 'r', v_row)), 'links', '[]'::jsonb));

  -- Who: the same rule as log_activity (089).
  BEGIN
    claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
    IF claims->>'role' = 'service_role' THEN
      v_actor := (NULLIF(current_setting('request.headers', true), '')::jsonb->>'x-actor-id')::uuid;
    ELSE
      v_actor := (claims->>'sub')::uuid;
    END IF;
    SELECT COALESCE(raw_app_meta_data->>'username', raw_app_meta_data->>'name', email) INTO v_name
      FROM auth.users WHERE id = v_actor;
  EXCEPTION WHEN OTHERS THEN
    v_actor := NULL; -- a malformed header must not block the delete
  END;

  SELECT string_agg(NULLIF(btrim(v_row->>col), ''), ' · ' ORDER BY ord) INTO v_label
    FROM unnest(TG_ARGV) WITH ORDINALITY AS args(col, ord);
  IF TG_TABLE_NAME = 'machine_queue_items' THEN -- named by its job
    SELECT concat_ws(' · ', job_card_number, job_name) INTO v_label FROM public.jobs WHERE id = OLD.job_id;
  END IF;

  INSERT INTO public.recycle_bin (actor_id, actor_name, table_name, row_id, label, extra, data)
  VALUES (v_actor, v_name, TG_TABLE_NAME, v_row->>'id', left(v_label, 200), jsonb_array_length(v_snap->'rows') - 1, v_snap);
  RETURN OLD;
END;
$$;

-- Puts one entry back, all of it or none. Same ids, so everything that still
-- mentions the record finds it again.
--   RB001  not in the bin (already restored, or past 30 days)
--   RB002  a record it belongs to is gone; DETAIL names that record's table
--   23505  its number or name is used by another record now
CREATE FUNCTION public.recycle_restore(p_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_bin      public.recycle_bin%ROWTYPE;
  v_todo     JSONB;
  v_later    JSONB;
  item       JSONB;
  link       JSONB;
  v_id       JSONB;
  fk         RECORD;
  v_rel      REGCLASS;
  v_row      JSONB;
  v_found    BOOLEAN;
  v_parent   TEXT;
  v_missing  TEXT;
  v_cols     TEXT;
  v_count    INTEGER;
  v_relinked INTEGER := 0;
BEGIN
  SELECT * INTO v_bin FROM public.recycle_bin
   WHERE id = p_id AND deleted_at > now() - INTERVAL '30 days' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This item is no longer in the recycle bin' USING ERRCODE = 'RB001';
  END IF;

  -- Read by the WHEN of the four triggers at the end of this file.
  PERFORM set_config('app.restoring', 'on', true);

  -- A record waits until what it belongs to is back; no progress = it's gone.
  v_todo := v_bin.data->'rows';
  WHILE jsonb_array_length(v_todo) > 0 LOOP
    v_later := '[]'::jsonb;
    FOR item IN SELECT value FROM jsonb_array_elements(v_todo) LOOP
      v_rel := pg_catalog.format('public.%I', item->>'t')::regclass;
      v_row := item->'r';
      v_parent := NULL;
      FOR fk IN
        SELECT a.attname, c.confdeltype, c.confrelid, r.relname, pg_catalog.format_type(a.atttypid, a.atttypmod) AS typ
          FROM pg_catalog.pg_constraint c
          JOIN pg_catalog.pg_class r ON r.oid = c.confrelid
          JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
         WHERE c.contype = 'f' AND c.conrelid = v_rel
      LOOP
        CONTINUE WHEN v_row->>fk.attname IS NULL;
        EXECUTE pg_catalog.format('SELECT EXISTS (SELECT 1 FROM %s WHERE id = $1::%s)', fk.confrelid::regclass, fk.typ)
           INTO v_found USING v_row->>fk.attname;
        CONTINUE WHEN v_found;
        IF fk.confdeltype = 'n' THEN
          -- Comes back unlinked. If the other record is in the bin too,
          -- restoring that one links them again.
          UPDATE public.recycle_bin
             SET data = jsonb_set(data, '{links}', (data->'links') || jsonb_build_object(
                          't', item->>'t', 'c', fk.attname, 'v', row_id, 'ids', jsonb_build_array(v_row->'id')))
           WHERE table_name = fk.relname AND row_id = v_row->>fk.attname AND id <> p_id;
          v_row := jsonb_set(v_row, ARRAY[fk.attname::text], 'null');
        ELSE
          v_parent := fk.relname;
        END IF;
      END LOOP;

      IF v_parent IS NOT NULL THEN
        v_missing := v_parent;
        v_later := v_later || item;
        CONTINUE;
      END IF;
      -- Columns that still exist and aren't computed; one added since keeps its default.
      SELECT string_agg(quote_ident(attname), ', ') INTO v_cols
        FROM pg_catalog.pg_attribute
       WHERE attrelid = v_rel AND attnum > 0 AND NOT attisdropped AND attgenerated = '' AND v_row ? attname::text;
      EXECUTE pg_catalog.format('INSERT INTO %s (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM jsonb_populate_record(NULL::%s, $1)', v_rel, v_cols, v_cols, v_rel)
        USING v_row;
    END LOOP;
    IF jsonb_array_length(v_later) = jsonb_array_length(v_todo) THEN
      RAISE EXCEPTION 'What this belongs to no longer exists' USING ERRCODE = 'RB002', DETAIL = v_missing;
    END IF;
    v_todo := v_later;
  END LOOP;

  -- Only where still blank, and one at a time: a plate given another die, or a
  -- flatbed die, since then keeps that one.
  -- ponytail: only the link itself. An order line brought back (the app cancels
  -- them, never deletes) loses who linked its dispatch entries, not the link.
  FOR link IN SELECT value FROM jsonb_array_elements(v_bin.data->'links') LOOP
    FOR v_id IN SELECT value FROM jsonb_array_elements(link->'ids') LOOP
      BEGIN
        EXECUTE pg_catalog.format(
          'UPDATE public.%1$I x SET %2$I = ref.%2$I FROM jsonb_populate_record(NULL::public.%1$I, $1) ref WHERE x.id = ref.id AND x.%2$I IS NULL',
          link->>'t', link->>'c')
          USING jsonb_build_object('id', v_id, link->>'c', link->'v');
        GET DIAGNOSTICS v_count = ROW_COUNT;
        v_relinked := v_relinked + v_count;
      EXCEPTION WHEN check_violation OR unique_violation THEN
        NULL; -- it belongs elsewhere now
      END;
    END LOOP;
  END LOOP;

  PERFORM set_config('app.restoring', '', true);
  DELETE FROM public.recycle_bin WHERE id = p_id;
  RETURN jsonb_build_object('restored', jsonb_array_length(v_bin.data->'rows'), 'relinked', v_relinked);
END;
$$;

REVOKE ALL ON FUNCTION public.recycle_snapshot(REGCLASS, TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.recycle_delete()                        FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.recycle_restore(BIGINT)                 FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recycle_restore(BIGINT) TO service_role;

DO $$
DECLARE
  entry TEXT[];
  args  TEXT;
BEGIN
  FOREACH entry SLICE 1 IN ARRAY ARRAY[
    -- table                              naming columns (blank = none)
    ['job_separations',                   'sr_no',            'po_no',         'material_name'],
    ['job_cards',                         'card_number',      'pm_code',       'job_name'],
    ['parties',                           'name',             '',              ''],
    ['materials',                         'name',             '',              ''],
    ['jobs',                              'job_card_number',  'po_number',     'job_name'],
    ['stage_comments',                    'stage',            'comment',       ''],
    ['machines',                          'name',             '',              ''],
    ['machine_queue_items',               '',                 '',              ''],
    ['printing_units',                    'name',             '',              ''],
    ['plates',                            'plate_id',         'pm_code',       'item_name'],
    ['dies',                              'serial_no',        'job_name',      'location'],
    ['flatbed_dies',                      'serial_no',        'shape',         'location'],
    ['cylinders',                         'serial_no',        'type',          ''],
    ['shade_cards',                       'shade_card_number','product_name',  'party'],
    ['label_stock',                       'job_card_number',  'pm_code',       'job_name'],
    ['paper_rolls',                       'ref',              'location',      ''],
    ['pending_dispatch_notifications',    'po_number',        'pm_code',       'party'],
    ['party_contacts',                    'party',            'contact_name',  ''],
    ['internal_notification_recipients',  'label',            'email',         ''],
    ['bom_materials',                     'name',             '',              ''],
    ['bom_material_requests',             'ref',              'material_name', ''],
    ['register_accounts',                 'name',             '',              ''],
    ['register_deals',                    'title',            '',              ''],
    ['prepress_todos',                    'task',             '',              ''],
    ['departments',                       'display_name',     '',              '']
  ] LOOP
    SELECT COALESCE(string_agg(quote_literal(col), ', '), '') INTO args
      FROM unnest(entry[2:4]) AS col WHERE col <> '';
    EXECUTE format(
      'CREATE TRIGGER recycle_delete BEFORE DELETE ON public.%I '
      'FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION public.recycle_delete(%s)', entry[1], args);
  END LOOP;
END $$;

-- While a record is put back (recycle_restore only):
--   an issued job card may come back as issued, with its number; and an
--   accepted one may get back the plate or die it was linked to;
--   a shade card's history is restored as it was, with no new line;
--   an old plate doesn't overwrite the layout its die has now.
CREATE OR REPLACE TRIGGER job_card_keep_consistent
  BEFORE INSERT OR UPDATE ON public.job_cards
  FOR EACH ROW WHEN (current_setting('app.restoring', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION public.job_card_keep_consistent();
CREATE OR REPLACE TRIGGER job_card_accepted_lock
  BEFORE UPDATE OR DELETE ON public.job_cards
  FOR EACH ROW WHEN (current_setting('app.restoring', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION public.job_card_accepted_lock();
CREATE OR REPLACE TRIGGER shade_cards_log_status
  AFTER INSERT OR UPDATE ON public.shade_cards
  FOR EACH ROW WHEN (current_setting('app.restoring', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION public.log_shade_card_status();
CREATE OR REPLACE TRIGGER plate_push_die_layout
  AFTER INSERT OR UPDATE OF die_id, around_ups, around_gap, across_ups, across_gap ON public.plates
  FOR EACH ROW WHEN (current_setting('app.restoring', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION public.plate_push_die_layout();
