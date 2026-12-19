-- ============================================================
-- 126_job_separation_chosen_records.sql
-- A PM code can lead to several cylinders, plates, dies and shade cards.
-- Prepress ticks the ones an order line really uses; the line then shows
-- only those, and its job card fills from them.
--
--   { "cylinders": [88], "plates": [id…], "dies": [id…], "shade_cards": ["2592"…] }
--
-- dies holds roto and flatbed ids alike. shade_cards holds card NUMBERS (the
-- row id for a card with none): revising a card makes a new row, same number.
-- Links, not foreign keys: a deleted record is skipped when read, and counts
-- again if it comes back from the Recycle Bin. NULL = nothing chosen yet.
--
-- Only adds a column: no existing value changes. Run BEFORE the code that
-- reads it, or job cards and order line saves fail.
--
-- ROLLBACK (after the code is rolled back; this deletes the choices made, so
-- back up id + chosen_records first):
--   ALTER TABLE public.job_separations DROP COLUMN chosen_records;
-- ============================================================

ALTER TABLE public.job_separations
  ADD COLUMN chosen_records JSONB CHECK (jsonb_typeof(chosen_records) = 'object');

COMMENT ON COLUMN public.job_separations.chosen_records IS
  'Cylinders, plates, dies and shade cards Prepress chose for this line, of all that match its PM code (126).';

NOTIFY pgrst, 'reload schema';
