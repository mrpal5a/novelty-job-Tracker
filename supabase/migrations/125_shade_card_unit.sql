-- ============================================================
-- 125_shade_card_unit.sql
-- Which printing unit a shade card belongs to, in Job Separation's own words:
-- '1', '2' or '1&2'. The form fills it from the PM code's order line; the list
-- sorts and filters by it. Cards that exist when this runs start blank.
--
-- Only adds a column: no existing value changes. Run BEFORE the code that
-- saves it, or every shade card save fails.
--
-- ROLLBACK (after the code is rolled back; this deletes the units entered, so
-- back up id + unit first):
--   ALTER TABLE public.shade_cards DROP COLUMN unit;
-- ============================================================

ALTER TABLE public.shade_cards
  ADD COLUMN unit TEXT CHECK (unit IN ('1', '2', '1&2'));

COMMENT ON COLUMN public.shade_cards.unit IS
  'Printing unit: 1, 2 or 1&2, as in job_separations.unit. Blank = not known (125).';

NOTIFY pgrst, 'reload schema';
