-- Shade cards: sort "Shade #" as a number, not as text.
-- shade_card_number is text, so ordering on it gave 1, 10, 100, 1000, 101…
-- A computed field (a function on the row) rather than a generated column:
-- the table, its rows and the activity log trigger are untouched. PostgREST
-- orders by it as ?order=shade_card_no. Not-all-digits (none today) → NULL,
-- which the list puts last, so a typed "A-12" can never fail a cast.

CREATE OR REPLACE FUNCTION public.shade_card_no(public.shade_cards)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE WHEN $1.shade_card_number ~ '^\d{1,18}$' THEN $1.shade_card_number::bigint END
$$;

COMMENT ON FUNCTION public.shade_card_no(public.shade_cards) IS
  'Shade card # as a number, for the list''s numeric sort (117).';
