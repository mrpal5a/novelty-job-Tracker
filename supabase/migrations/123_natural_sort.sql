-- ============================================================
-- 123_natural_sort.sql
-- Lists the database sorts (Plates, Shade Cards, Job Separation) put text
-- columns in letter order: location 1, 10, 100, 1000, 1001… These computed
-- fields, like shade_card_no (117), give an order that counts: 1, 2, 10, 100,
-- "3023" then "3023 E", words last. The same order the tables sorted in the
-- browser already use (src/lib/sort.ts).
--
-- Only adds functions: no table, row, index or rule changes. Run BEFORE the
-- code that orders by them.
--
-- ROLLBACK (after the code is rolled back):
--   DROP FUNCTION public.location_sort(public.plates), public.plate_id_sort(public.plates),
--     public.pm_code_sort(public.plates), public.item_name_sort(public.plates), public.across_size_sort(public.plates),
--     public.product_name_sort(public.shade_cards), public.pm_code_sort(public.shade_cards),
--     public.po_no_sort(public.job_separations), public.pm_code_sort(public.job_separations),
--     public.material_name_sort(public.job_separations);
--   DROP FUNCTION public.natural_key(text);
-- ============================================================

-- Every run of digits padded to 20 places, so letter order is number order.
-- The longest run on record is 13 digits; one over 20 only sorts oddly.
CREATE OR REPLACE FUNCTION public.natural_key(v text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT regexp_replace(regexp_replace(lower(btrim(v)), '(\d+)', '00000000000000000000\1', 'g'), '0*(\d{20})(?!\d)', '\1', 'g')
$$;

COMMENT ON FUNCTION public.natural_key(text) IS 'Sort key that counts numbers inside text: 2 before 10 (123).';

-- Plates
CREATE OR REPLACE FUNCTION public.location_sort(public.plates) RETURNS text LANGUAGE sql IMMUTABLE
AS $$ SELECT public.natural_key($1.location) $$;
CREATE OR REPLACE FUNCTION public.plate_id_sort(public.plates) RETURNS text LANGUAGE sql IMMUTABLE
AS $$ SELECT public.natural_key($1.plate_id) $$;
CREATE OR REPLACE FUNCTION public.pm_code_sort(public.plates) RETURNS text LANGUAGE sql IMMUTABLE
AS $$ SELECT public.natural_key($1.pm_code) $$;
CREATE OR REPLACE FUNCTION public.item_name_sort(public.plates) RETURNS text LANGUAGE sql IMMUTABLE
AS $$ SELECT public.natural_key($1.item_name) $$;
-- A size is a measurement with decimals (108.5, 109.22), so a real number.
-- Anything else typed there gives NULL, placed with the blanks.
CREATE OR REPLACE FUNCTION public.across_size_sort(public.plates) RETURNS numeric LANGUAGE sql IMMUTABLE
AS $$ SELECT CASE WHEN btrim($1.across_size) ~ '^\d{1,9}(\.\d{1,9})?$' THEN btrim($1.across_size)::numeric END $$;

-- Shade cards
CREATE OR REPLACE FUNCTION public.product_name_sort(public.shade_cards) RETURNS text LANGUAGE sql IMMUTABLE
AS $$ SELECT public.natural_key($1.product_name) $$;
CREATE OR REPLACE FUNCTION public.pm_code_sort(public.shade_cards) RETURNS text LANGUAGE sql IMMUTABLE
AS $$ SELECT public.natural_key($1.pm_code) $$;

-- Job Separation
CREATE OR REPLACE FUNCTION public.po_no_sort(public.job_separations) RETURNS text LANGUAGE sql IMMUTABLE
AS $$ SELECT public.natural_key($1.po_no) $$;
CREATE OR REPLACE FUNCTION public.pm_code_sort(public.job_separations) RETURNS text LANGUAGE sql IMMUTABLE
AS $$ SELECT public.natural_key($1.pm_code) $$;
CREATE OR REPLACE FUNCTION public.material_name_sort(public.job_separations) RETURNS text LANGUAGE sql IMMUTABLE
AS $$ SELECT public.natural_key($1.material_name) $$;

NOTIFY pgrst, 'reload schema';
