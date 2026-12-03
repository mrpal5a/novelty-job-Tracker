-- ============================================================
-- 118_plate_flatbed_die.sql
-- Some plates are die-cut on a flatbed die, so a plate can link one instead
-- of a roto die: one or the other, never both (CHECK below). Picked from the flatbed dies of the plate's size, either way
-- round. No layout sync (unlike die_id, migration 101): a flatbed die has no
-- around/across layout to share. Deleting the die unlinks it.
--
-- DEPLOY ORDER: apply BEFORE deploying the code (purely additive).
-- ============================================================

ALTER TABLE public.plates
  ADD COLUMN flatbed_die_id UUID REFERENCES public.flatbed_dies(id) ON DELETE SET NULL,
  ADD CONSTRAINT plates_one_die CHECK (die_id IS NULL OR flatbed_die_id IS NULL);

CREATE INDEX idx_plates_flatbed_die ON public.plates (flatbed_die_id) WHERE flatbed_die_id IS NOT NULL;
