// src/app/api/search/route.ts
// ============================================================
// GET /api/search?q=riverline — the Ctrl K palette's "search everything".
// ============================================================
//
// One request, nine small lists: jobs, Job Separation lines, job cards (drafts
// only for departments that make them), shade cards, plates, roto and flatbed dies, label stock on the shelf, and parties. Each
// is capped, because the palette is for jumping to a thing, not browsing —
// the page it opens has the full list.
//
// Same visibility as each section's own GET: jobs, Job Separation, shade
// cards, plates, dies and parties are open to any signed-in user; label
// stock only to departments that can see stock (and RLS on label_stock
// enforces that again).

import { NextRequest, NextResponse } from 'next/server';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { getUserPermissions, canDeptEditJobCards, canDeptViewStock } from '@/lib/constants/departments';
import { cachedLookup, userClient, userTag } from '@/lib/supabase/cached';
import { containsPattern, correctQuery, escapeLike, exactFieldRegex, onSearchText, orContains, orMatch, orSizePair, parseSizePair, searchTerms } from '@/lib/search';
import { JOB_CARD_LIST, type JobCardListRow } from '@/lib/jobCard';
import { SHADE_CARD_SEARCH_COLUMNS } from '@/lib/constants/shadeCards';

const LIMIT = 5;

export async function GET(request: NextRequest) {
  const supabase = await createServerSupabaseClient();

  const user = await getClaimsUser(supabase);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const q = new URL(request.url).searchParams.get('q')?.trim() ?? '';
  // One letter matches half the database; wait for something specific.
  if (q.length < 2) {
    return NextResponse.json({ jobs: [], separations: [], jobCards: [], shadeCards: [], plates: [], dies: [], flatbed: [], stock: [], parties: [] });
  }

  const perms = await getUserPermissions(user);
  const canSeeStock = canDeptViewStock(perms);
  const canSeeDrafts = canDeptEditJobCards(perms);

  type Results = Record<'jobs' | 'separations' | 'jobCards' | 'shadeCards' | 'plates' | 'dies' | 'flatbed' | 'stock' | 'parties', unknown[]>;

  async function searchAll(q: string): Promise<{ results: Results } | { error: PostgrestError }> {
    // "210x60" is a size: dies and plates are matched on it either way round
    // (as the size boxes on their pages do). A lone number also matches die
    // sizes, as each die page's "All fields" search does.
    const pair = parseSizePair(q);
    const dieMatch = (contains: string[]) =>
      pair ? orSizePair(['length', 'width'], pair[0], pair[1]) : orMatch(contains, ['length', 'width'], q);

    // Jobs, Job Separation lines, shade cards, plates and label stock are
    // searched on search_text (migrations 098–099), best first: a field that
    // IS the text ("203232" is that PM code), then the text within a field,
    // then — for several words — each word somewhere in the row. Each list's
    // own order applies within each.
    const terms = searchTerms(q);
    type Searchable<Q> = { or: (f: string) => Q; filter: (c: string, op: string, v: string) => Q; ilike: (c: string, p: string) => Q };
    function bestOf<Q extends Searchable<Q>>(make: () => Q, columns: readonly string[]): Q[] {
      // Only punctuation typed ("%"): matched as typed.
      if (!terms) return [make().or(orContains(columns, q))];
      return [
        make().filter('search_text', 'match', exactFieldRegex(terms)),
        onSearchText(make(), terms, true),
        ...(terms.words.length > 1 ? [onSearchText(make(), terms, false)] : []),
      ];
    }
    // Plates and dies, best first: the rack ("437" is where it lives), then —
    // for plates — a field that IS the number (a PM code), then a size on the
    // whole millimetre, then the number anywhere. Racks and sizes are 2–4
    // digits; a longer number is a code, so it skips the size step.
    const sizeLike = /^\d{2,4}(\.\d+)?$/.test(q);
    const atRack = <Q extends Searchable<Q>>(make: () => Q) => make().ilike('location', escapeLike(q));
    const bySize = <Q extends Searchable<Q>>(make: () => Q, sizes: readonly string[]) =>
      sizeLike ? [make().or(orMatch([], sizes, q))] : [];
    type Runnable<Q> = Searchable<Q> & PromiseLike<{ data: { id: string }[] | null; error: PostgrestError | null }>;
    const ranked = <Q extends Runnable<Q>>(make: () => Q, columns: readonly string[], sizes?: readonly string[]) => {
      if (!sizes) return Promise.all(bestOf(make, columns)).then(bestFirst);
      const [exact, ...rest] = bestOf(make, columns);
      return Promise.all([atRack(make), exact, ...bySize(make, sizes), ...rest]).then(bestFirst);
    };
    // Dies: the rack, the size, then the die pages' own match.
    const toolTiers = <Q extends Runnable<Q>>(make: () => Q, match: string) =>
      Promise.all([atRack(make), ...bySize(make, ['length', 'width']), make().or(match)]).then(bestFirst);

    const [jobs, separationRows, jobCards, shadeCards, plates, dies, flatbed, stock, parties] = await Promise.all([
      ranked(
        () => supabase
          .from('jobs')
          .select('id, job_card_number, po_number, party, job_name, pm_code, status, delivery_date, is_closed')
          // Open jobs first, then the newest — a repeat order beats last year's.
          .order('is_closed', { ascending: true })
          .order('created_at', { ascending: false })
          .limit(LIMIT),
        ['job_card_number', 'po_number', 'party', 'job_name', 'pm_code'],
      ),
      // Job Separation lines — the most searched list in the app. Live lines
      // first, then the newest. No money columns: not every dept may see them.
      ranked(
        () => supabase
          .from('job_separations')
          .select('id, sr_no, party, po_no, pm_code, material_name, quantity, cancelled_at')
          .order('cancelled_at', { ascending: false, nullsFirst: true })
          .order('created_at', { ascending: false })
          .limit(LIMIT),
        ['sr_no', 'party', 'po_no', 'pm_code', 'material_name'],
      ),
      // Job cards, made from a line or by hand, newest first.
      ranked(
        () => {
          const query = supabase.from('job_cards').select<string, JobCardListRow>(JOB_CARD_LIST);
          return (canSeeDrafts ? query : query.not('issued_at', 'is', null)).order('created_at', { ascending: false }).limit(LIMIT);
        },
        ['card_number', 'party', 'job_name', 'pm_code', 'po_no'],
      ),
      // Shade cards: the live version of each card only, as on its page.
      ranked(
        () => supabase
          .from('shade_cards')
          .select('id, shade_card_number, party, product_name, pm_code, status')
          .eq('is_current', true)
          .order('updated_at', { ascending: false })
          .limit(LIMIT),
        SHADE_CARD_SEARCH_COLUMNS,
      ),
      pair
        ? supabase
            .from('plates')
            .select('id, plate_id, party, pm_code, item_name, cylinder, location, across_size, around_size')
            .or(orSizePair(['across_size', 'around_size'], pair[0], pair[1]))
            .order('created_at', { ascending: false })
            .limit(LIMIT)
        : ranked(
            () => supabase
              .from('plates')
              .select('id, plate_id, party, pm_code, item_name, cylinder, location, across_size, around_size')
              .order('created_at', { ascending: false })
              .limit(LIMIT),
            ['party', 'pm_code', 'item_name', 'plate_id'],
            ['across_size', 'around_size'],
          ),
      toolTiers(
        () => supabase
          .from('dies')
          .select('id, serial_no, job_name, length, width, status, location')
          .order('created_at', { ascending: false })
          .limit(LIMIT),
        dieMatch(['job_name', 'serial_no', 'location']),
      ),
      toolTiers(
        () => supabase
          .from('flatbed_dies')
          .select('id, serial_no, length, width, shape, location')
          .order('created_at', { ascending: false })
          .limit(LIMIT),
        dieMatch(['location', 'shape']),
      ),
      canSeeStock
        ? ranked(
            () => supabase
              .from('label_stock')
              .select('id, kind, party, job_name, pm_code, job_card_number, qty, location')
              .eq('is_dispatched', false)
              .order('created_at', { ascending: false })
              .limit(LIMIT),
            ['job_card_number', 'po_number', 'pm_code', 'party', 'job_name', 'location'],
          )
        : Promise.resolve({ data: [], error: null }),
      supabase
        .from('parties')
        .select('id, name')
        .ilike('name', containsPattern(q))
        .order('name')
        .limit(LIMIT),
    ]);

    const failed = [jobs, separationRows, jobCards, shadeCards, plates, dies, flatbed, stock, parties].find((r) => r.error);
    if (failed?.error) return { error: failed.error };

    return { results: {
      jobs:    jobs.data    ?? [],
      separations: separationRows.data ?? [],
      jobCards:    jobCards.data    ?? [],
      shadeCards:  shadeCards.data  ?? [],
      plates:  plates.data  ?? [],
      dies:    dies.data    ?? [],
      flatbed: flatbed.data ?? [],
      stock:   stock.data   ?? [],
      parties: parties.data ?? [],
    } };
  }

  // Nothing at all? Maybe a typo: correct the unknown words to the closest
  // real ones (correctQuery) and search again. Results stay exact matches
  // for the corrected words, and the palette says what it searched for.
  let found = await searchAll(q);
  let didYouMean: string | undefined;
  if ('results' in found && Object.values(found.results).every((list) => list.length === 0)) {
    const fixed = correctQuery(q, await vocabulary(supabase, user.id));
    const again = fixed ? await searchAll(fixed) : null;
    if (again && 'results' in again && Object.values(again.results).some((list) => list.length > 0)) {
      found = again;
      didYouMean = fixed!;
    }
  }

  if ('error' in found) {
    console.error('[GET /api/search]', found.error);
    return NextResponse.json({ error: found.error.message }, { status: 500 });
  }
  return NextResponse.json({ ...found.results, ...(didYouMean && { didYouMean }) });
}

/** The words a typo may be corrected to (migration 120), read as the user
 *  (RLS applies), at most once per user per 5 minutes. A failed read means
 *  no suggestion, never a failed search. */
async function vocabulary(supabase: SupabaseClient, userId: string): Promise<string[]> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return [];
    const asUser = userClient(session.access_token);
    return await cachedLookup(['search-vocabulary', userId], [userTag(userId)], async () => {
      const { data, error } = await asUser.rpc('search_vocabulary');
      if (error) throw error;
      return (data as string[] | null) ?? [];
    });
  } catch (error) {
    console.error('[GET /api/search] vocabulary:', error);
    return [];
  }
}

/** Merges result lists in order, each row once, capped at LIMIT. */
function bestFirst<T extends { id: string }, E>(tiers: ({ data: T[] | null; error: E | null } | null)[]) {
  const error = tiers.find((t) => t?.error)?.error ?? null;
  const seen = new Set<string>();
  const data = tiers.flatMap((t) => t?.data ?? []).filter((r) => !seen.has(r.id) && seen.add(r.id)).slice(0, LIMIT);
  return { data, error };
}
