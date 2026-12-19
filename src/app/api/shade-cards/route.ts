// src/app/api/shade-cards/route.ts
// ============================================================
// GET  /api/shade-cards  — the shade card list (any authenticated user)
// POST /api/shade-cards  — add a card (Prepress, QC or Admin)
// ============================================================
// Migrated from the standalone Shade Card Tracker, which drove these through
// Next server actions. Rewritten as route handlers because that is how every
// other list in this app talks to the client (react-query + /api/*), and a
// second convention for one section would be the only one of its kind.

import { NextRequest, NextResponse } from 'next/server';
import { allPages } from '@/lib/api/allPages';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { getUserPermissions, canDeptManageShadeCards } from '@/lib/constants/departments';
import {
  SHADE_CARD_PAGE_SIZE,
  SHADE_CARD_SEARCH_COLUMNS,
  searchColumnFor,
  isSelectableStatus,
  isMakingStatus,
} from '@/lib/constants/shadeCards';
import { containsPattern, escapeLike, isBlankSearch, onSearchText, orBlank, orContains, searchAsPhrase, searchTerms } from '@/lib/search';
import { isIsoDate } from '@/lib/jobViews';

/** Most cards one CSV export returns. */
const EXPORT_MAX = 10_000;

/** Columns the list may be ordered by — same reasoning as SEARCH_FIELDS. */
const SORTABLE = new Set([
  'updated_at', 'prepared_date', 'approval_date', 'status',
  'product_name', 'shade_card_number', 'pm_code', 'unit', 'making_status',
]);
const SORT_AS: Record<string, string> = {
  shade_card_number: 'shade_card_no', product_name: 'product_name_sort', pm_code: 'pm_code_sort',
};

function optionalText(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() || null : null;
}

/** An ISO date (YYYY-MM-DD) or null. Anything unparseable becomes null rather
 *  than reaching Postgres and erroring out mid-insert. */
function optionalDate(value: unknown): string | null {
  const s = optionalText(value);
  if (!s) return null;
  return isIsoDate(s) ? s : null;
}

/** Who made the change, for the card's "Updated by". The login's email —
 *  never a name from user_metadata, which the user can rewrite themself and
 *  would let them sign someone else's name to a change (migration 076). */
function actorName(user: { email?: string }): string {
  return user.email || 'Unknown';
}

// ── GET ───────────────────────────────────────────────────────
export async function GET(request: NextRequest) {
  const supabase = await createServerSupabaseClient();

  const user = await getClaimsUser(supabase);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const search = searchParams.get('search')?.trim() ?? '';
  const field  = searchParams.get('field')?.trim() ?? '';
  // A picked field matches its whole value (Party "ITC" is ITC only); the
  // add-card duplicate check asks for look-alikes with match=contains.
  const partial = searchParams.get('match') === 'contains';
  const status = searchParams.get('status')?.trim() ?? '';
  const making = searchParams.get('making')?.trim() ?? '';
  // The Unit buttons: '1' or '2'. A '1&2' card is shared, so it shows under both.
  const unit   = searchParams.get('unit');
  const from   = searchParams.get('from')?.trim() ?? '';
  const to     = searchParams.get('to')?.trim() ?? '';

  // Entry date, not prepared date — `from`/`to` above filter prepared_date,
  // which is the business date on the card and is NULL on many imported rows.
  // This one backs the "Added last 7 days" KPI, so it has to count the same
  // column that KPI counts. Unparseable values are dropped rather than passed
  // to Postgres, which would fail the whole list with a 500.
  const createdFromRaw = searchParams.get('created_from')?.trim() ?? '';
  const createdFrom = createdFromRaw && !Number.isNaN(Date.parse(createdFromRaw))
    ? createdFromRaw
    : '';

  const sortParam = searchParams.get('sort')?.trim() ?? '';
  const sort = SORTABLE.has(sortParam) ? sortParam : 'updated_at';
  const ascending = searchParams.get('dir') === 'asc';

  const page = Math.max(1, Number.parseInt(searchParams.get('page') ?? '1', 10) || 1);
  const offset = (page - 1) * SHADE_CARD_PAGE_SIZE;

  // "All fields" reads search_text (migration 099); see searchAsPhrase.
  const terms = search && !searchColumnFor(field) ? searchTerms(search) : null;
  let asPhrase = true;

  // Superseded rows are history: the list only ever shows the live version of
  // each card. The older versions stay reachable from the card's own page.
  // Built fresh per request so the export below can page through it.
  const filtered = (countRows: boolean) => {
    let query = supabase
      .from('shade_cards')
      .select('*', countRows ? { count: 'exact' } : undefined)
      .eq('is_current', true);

    if (search) {
      // searchColumnFor resolves against a fixed list, so the column can never
      // be a raw string from the query string — an unknown ?field= widens to
      // the multi-column search rather than erroring or matching nothing.
      // The text itself goes through lib/search.ts, which quotes it: commas
      // and brackets used to be swapped for spaces, so "Labels (Pvt), Ltd"
      // typed as written found nothing.
      const column = searchColumnFor(field);
      // BLANK or "-" in a picked field: the cards where it was left empty (not
      // in the duplicate check, which sends whatever is on the form).
      if (column && !partial && isBlankSearch(search)) query = query.or(orBlank([column]));
      // Shade # is a serial: "12" means card 12, not 112, 120 and 1012 too.
      else if (column === 'shade_card_number' && /^\d+$/.test(search)) query = query.eq(column, search);
      else if (column) query = query.ilike(column, partial ? containsPattern(search) : escapeLike(search));
      else if (terms) query = onSearchText(query, terms, asPhrase);
      // Only punctuation typed ("%"): matched as typed.
      else query = query.or(orContains(SHADE_CARD_SEARCH_COLUMNS, search));
    }
    // Validated against the same lists the UI offers, so an unknown value
    // narrows to nothing rather than being passed through to Postgres.
    if (status && isSelectableStatus(status)) query = query.eq('status', status);
    if (making && isMakingStatus(making))     query = query.eq('making_status', making);
    if (unit === '1' || unit === '2')        query = query.in('unit', [unit, '1&2']);
    if (from) query = query.gte('prepared_date', from);
    if (to)   query = query.lte('prepared_date', to);
    if (createdFrom) query = query.gte('created_at', createdFrom);
    // Shade # is text in the table; shade_card_no (migration 117) is it as a
    // number, so 2 comes before 10; the _sort fields (123) do it for text. id last so paging never skips or repeats.
    return query
      .order(SORT_AS[sort] ?? sort, { ascending, nullsFirst: false })
      .order('id', { ascending: true });
  };

  // The phrase over the same filters, one row.
  if (terms) {
    try {
      asPhrase = await searchAsPhrase(terms, () => filtered(false).range(0, 0));
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message }, { status: 500 });
    }
  }

  // ?export=1 — every card matching the filters, not one screen's page, for
  // the CSV download. Same filters and order. Capped well above today's
  // ~3,000 cards.
  if (searchParams.get('export') === '1') {
    try {
      const cards = await allPages((lo, hi) => filtered(false).range(lo, hi));
      return NextResponse.json({ cards: cards.slice(0, EXPORT_MAX), truncated: cards.length > EXPORT_MAX });
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message }, { status: 500 });
    }
  }

  const { data, error, count } = await filtered(true)
    .range(offset, offset + SHADE_CARD_PAGE_SIZE - 1);

  // A page past the end (the last card on the last page was just approved out
  // of the filter, or deleted): PostgREST calls that an error. It's an empty
  // page; the total lets the list step back to a page that exists.
  if (error?.code === 'PGRST103') {
    const { count: total } = await filtered(true).range(0, 0);
    return NextResponse.json({ cards: [], total: total ?? 0, page, pageSize: SHADE_CARD_PAGE_SIZE });
  }
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    cards:    data ?? [],
    total:    count ?? 0,
    page,
    pageSize: SHADE_CARD_PAGE_SIZE,
  });
}

// ── POST ──────────────────────────────────────────────────────
export async function POST(request: NextRequest) {
  const supabase = await createServerSupabaseClient();

  const user = await getClaimsUser(supabase);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const perms = await getUserPermissions(user);
  if (!perms) return NextResponse.json({ error: 'Invalid department' }, { status: 403 });
  if (!canDeptManageShadeCards(perms)) {
    return NextResponse.json({ error: 'Your department cannot add shade cards' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  if (!body) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

  const party        = optionalText(body.party);
  const product_name = optionalText(body.product_name);
  if (!party)        return NextResponse.json({ error: 'Party is required' }, { status: 400 });
  if (!product_name) return NextResponse.json({ error: 'Product name is required' }, { status: 400 });

  const name = actorName(user);

  // A new card defaults to "Pending Approval"; the form may set another
  // selectable status when the party has already responded. The insert
  // trigger records whichever it is as the first status-history entry.
  const { data, error } = await supabase
    .from('shade_cards')
    .insert({
      party,
      product_name,
      pm_code:            optionalText(body.pm_code),
      shade_card_number:  optionalText(body.shade_card_number),
      docket_number:      optionalText(body.docket_number),
      unit:               optionalText(body.unit),
      making_status:      isMakingStatus(body.making_status) ? body.making_status : 'Pending',
      prepared_date:      optionalDate(body.prepared_date),
      approval_date:      optionalDate(body.approval_date),
      sent_to_party_date: optionalDate(body.sent_to_party_date),
      received_back_date: optionalDate(body.received_back_date),
      qnap_path:          optionalText(body.qnap_path),
      notes:              optionalText(body.notes),
      status:             isSelectableStatus(body.status) ? body.status : 'Pending Approval',
      version:            1,
      is_current:         true,
      created_by:         user.id,
      created_by_name:    name,
      updated_by:         user.id,
      updated_by_name:    name,
    })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ card: data }, { status: 201 });
}
