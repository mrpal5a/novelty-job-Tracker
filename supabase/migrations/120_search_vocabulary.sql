-- ============================================================
-- 120_search_vocabulary.sql
-- The words the Ctrl K palette may correct a typo to.
--
-- When a palette search finds nothing at all, /api/search looks for each
-- typed word (letters only, 4+ letters, and only if nothing typed has a
-- digit) in this list, takes the closest word within one or two typing
-- slips, and searches again with it ("rivreline" → "riverline"). Results
-- are still exact matches for the corrected word. Every other search box
-- is unchanged.
--
-- One array: each letters-only word (3–32 letters) in the search_text of the
-- searched lists, plus party names, most used first. ~2,900 words, ~27 KB,
-- ~130 ms (measured 2026-12-14). The app reads it at most once per user per
-- 5 minutes (cachedLookup), and only after a search that found nothing.
--
-- SECURITY INVOKER (the default): it runs as the caller, so RLS applies and
-- label stock words come only from departments that may see stock.
-- Read-only. Purely additive: the app treats a missing function as "no
-- suggestion", so code and migration may ship in either order.
--
-- ROLLBACK: DROP FUNCTION IF EXISTS public.search_vocabulary();
-- ============================================================

CREATE OR REPLACE FUNCTION public.search_vocabulary()
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT coalesce(array_agg(v.word ORDER BY v.n DESC, v.word), '{}')
  FROM (
    SELECT w.word, count(*) AS n
    FROM (
      SELECT search_text AS txt FROM public.jobs
      UNION ALL SELECT search_text FROM public.job_separations
      UNION ALL SELECT search_text FROM public.shade_cards WHERE is_current
      UNION ALL SELECT search_text FROM public.plates
      UNION ALL SELECT search_text FROM public.label_stock WHERE NOT is_dispatched
      UNION ALL SELECT lower(name) FROM public.parties
    ) s
    CROSS JOIN LATERAL regexp_split_to_table(s.txt, '[^a-z]+') AS w(word)
    WHERE length(w.word) BETWEEN 3 AND 32
    GROUP BY w.word
  ) v;
$$;

COMMENT ON FUNCTION public.search_vocabulary() IS
  'Letters-only words of the searched lists, most used first: what the Ctrl K palette corrects a typo to (120).';

REVOKE ALL ON FUNCTION public.search_vocabulary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_vocabulary() TO authenticated;
