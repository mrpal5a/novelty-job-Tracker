// src/lib/search.ts
// Builds PostgREST ilike filters from raw user search text.
//
// Interpolating a search box straight into `.or('col.ilike.%${q}%,...')`
// breaks on ordinary input: a comma or parenthesis ("ABC, Ltd",
// "Labels (Pvt)") is PostgREST filter syntax, so the request fails with a
// parse error instead of returning matches. `%` and `_` also silently act as
// LIKE wildcards. These helpers escape both layers.

/** Escape LIKE's own wildcards so they match literally. */
export function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, '\\$&');
}

/** `%q%` for a single-column `.ilike(column, pattern)` call. */
export function containsPattern(q: string): string {
  return `%${escapeLike(q)}%`;
}

// Constructor, not a literal: \p{…} needs the u flag, which the TS target rejects in a literal.
const NOT_WORD = new RegExp('[^\\p{L}\\p{N}]', 'gu');
const squash = (s: string) => s.toLowerCase().replace(NOT_WORD, '');

/** Every typed word appears somewhere in the name, ignoring case, spaces
 *  and punctuation — "pl 53", "53" and "upl53" all find "UPL - 53". */
export function nameMatches(name: string, q: string): boolean {
  const n = squash(name);
  return q.split(/\s+/).map(squash).every((w) => n.includes(w));
}

/** Names that start with `q` first, then the rest — so "upl" still lists
 *  UPL - 53 above SUPLEX when both match. Stable otherwise. */
export function startsFirst<T extends { name: string }>(rows: T[], q: string): T[] {
  const n = squash(q);
  const starts = (r: T) => (squash(r.name).startsWith(n) ? 0 : 1);
  return [...rows].sort((a, b) => starts(a) - starts(b));
}

/** The party suggestions for what's typed: matches by nameMatches, names
 *  starting with it first, at most `limit`. Nothing typed, nothing shown. */
export function findParties<T extends { name: string }>(parties: T[], q: string, limit = 8): T[] {
  const t = q.trim();
  return t ? startsFirst(parties.filter((p) => nameMatches(p.name, t)), t).slice(0, limit) : [];
}

/** One entry of a SearchSelect. `note` is shown after the name but never
 *  searched: a rate of 14.50 must not answer a search for 1450. */
export type PickOption = { value: string; name: string; note?: string };

export const optionLabel = (o: PickOption) => o.name + (o.note ?? '');

/** The entries to offer for what's typed; nothing typed, the whole list. */
export function findOptions(options: PickOption[], q: string): PickOption[] {
  const t = q.trim();
  return t ? startsFirst(options.filter((o) => nameMatches(o.name, t)), t) : options;
}

/** The entry typed out in full, ignoring case. */
export function exactOption(options: PickOption[], typed: string): PickOption | undefined {
  const t = typed.trim().toLowerCase();
  return options.find((o) => o.name.trim().toLowerCase() === t || optionLabel(o).trim().toLowerCase() === t);
}

/** The value a SearchSelect is left with when someone types and moves on
 *  without picking: emptied clears it, a full name picks it, and anything
 *  half-typed keeps what was there, so a search never wipes a saved value. */
export function settlePick(options: PickOption[], typed: string, value: string): string {
  if (!typed.trim()) return '';
  return exactOption(options, typed)?.value ?? value;
}

/**
 * Patterns for a size (a die's length or width) — matched on the whole
 * millimetre, ignoring anything after the decimal point, so 210 and 210.84
 * are the same size whichever one is typed. "210" finds "210", "210.84" and
 * "210.5", but not "1210" or "2100". Text that isn't a number falls back to
 * matching the whole value.
 */
export function sizePatterns(q: string, tolerance = 0): string[] {
  const m = /^0*(\d+)(?:\.\d*)?$/.exec(q.trim());
  if (!m) return [escapeLike(q.trim())];
  // ±tolerance whole millimetres: 210 with 2 is 208 … 212. A die cut 1 mm
  // off the job's size still runs, so "near enough" is a real search.
  const n = Number(m[1]);
  const out: string[] = [];
  for (let v = Math.max(0, n - tolerance); v <= n + tolerance; v++) out.push(String(v), `${v}.%`);
  return out;
}

/** "210x60", "210 × 60", "210*60" → ["210", "60"]: a die or plate size typed
 *  into one box (the Ctrl K palette). Anything else → null. */
export function parseSizePair(q: string): [string, string] | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*$/i.exec(q);
  return m ? [m[1], m[2]] : null;
}

/** Double-quoted for `.or(...)`, so commas and parentheses inside it are
 *  data, not syntax; PostgREST unescapes `\"` and `\\` inside quotes. */
function quote(pattern: string): string {
  return `"${pattern.replace(/["\\]/g, '\\$&')}"`;
}

/** `col.ilike."A",col.ilike."B"` for `.or(...)`: any of the values, whole and any case. */
export function orEqualsAny(column: string, values: readonly string[]): string {
  return values.map((v) => `${column}.ilike.${quote(escapeLike(v))}`).join(',');
}

/** `col1.ilike."%q%",col2.ilike."%q%"` for `.or(...)`. */
export function orContains(columns: readonly string[], q: string): string {
  return orMatch(columns, [], q);
}

/** Two sizes typed together (L × W), each on the whole millimetre and
 *  either way round — the sheets don't agree on which side is which — so
 *  60 × 146 finds 60 × 146 and 146 × 60. With one size blank, the other is
 *  looked for on either column. For `.or(...)`; ANDs with the main search. */
export function orSizePair([c1, c2]: readonly [string, string], a: string, b: string, tolerance = 0): string {
  if (!a || !b) return orMatch([], [c1, c2], a || b, tolerance);
  const on = (col: string, q: string) => `or(${orMatch([], [col], q, tolerance)})`;
  return `and(${on(c1, a)},${on(c2, b)}),and(${on(c1, b)},${on(c2, a)})`;
}

/** Contains-match on `contains` columns and size-match (see sizePatterns)
 *  on `sizes` ones, OR'd together for one `.or(...)`. */
export function orMatch(contains: readonly string[], sizes: readonly string[], q: string, tolerance = 0): string {
  const c = quote(containsPattern(q));
  const s = sizePatterns(q, tolerance).map(quote);
  return [
    ...contains.map((col) => `${col}.ilike.${c}`),
    ...sizes.flatMap((col) => s.map((p) => `${col}.ilike.${p}`)),
  ].join(',');
}

// ── Rows where a field was left empty ───────────────────────────────
// With a field picked beside the search box, typing BLANK or "-" lists the
// rows where that field is empty: nothing saved, only spaces, or just a dash
// typed in its place (373 shade cards have "—" for a product).

/** The typed text asks for the empty ones: "BLANK", "blanks", "-", "—". */
export function isBlankSearch(q: string): boolean {
  return /^(blanks?|[-–—]+)$/i.test(q.trim());
}

const EMPTY_TEXT = '^[-–— ]*$';

/** Any of the columns is empty, for `.or(...)`. A number column can only be
 *  null, and Postgres has no regex match for it. */
export function orBlank(columns: readonly string[], isNumber = false): string {
  return columns.map((col) => `${col}.is.null${isNumber ? '' : `,${col}.match.${quote(EMPTY_TEXT)}`}`).join(',');
}

/** The search box's hint. With a field picked it also says how to find the empty ones. */
export function searchPlaceholder(fields: readonly { value: string; placeholder: string }[], field: string): string | undefined {
  const hint = fields.find((f) => f.value === field)?.placeholder;
  return hint && field !== 'all' ? `${hint}, or BLANK` : hint;
}

// ── The same matching, for lists already in the browser ─────────────
// The die pages hold every die, so they filter in memory instead of asking
// the server on each keystroke. These test a row against the very patterns
// the .or(...) filters above send, read the way Postgres ILIKE reads them,
// so a search finds the same rows either way.

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A LIKE pattern as a case-insensitive RegExp: % is any run, _ one character, \ escapes. */
export function likeRegExp(pattern: string): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\' && i + 1 < pattern.length) re += escapeRe(pattern[++i]);
    else if (ch === '%') re += '[\\s\\S]*';
    else if (ch === '_') re += '[\\s\\S]';
    else re += escapeRe(ch);
  }
  return new RegExp(`^${re}$`, 'i');
}

export type RowTest = (row: object) => boolean;

function columnMatches(row: object, column: string, patterns: RegExp[]): boolean {
  const v = (row as Record<string, unknown>)[column];
  return v != null && patterns.some((p) => p.test(String(v)));
}

/** In-memory twin of orBlank. */
export function matchBlank(columns: readonly string[]): RowTest {
  const empty = new RegExp(EMPTY_TEXT);
  return (row) => columns.some((col) => empty.test(String((row as Record<string, unknown>)[col] ?? '')));
}

/** In-memory twin of orMatch(contains, sizes, q, tolerance). */
export function matchRow(contains: readonly string[], sizes: readonly string[], q: string, tolerance = 0): RowTest {
  const c = [likeRegExp(containsPattern(q))];
  const s = sizePatterns(q, tolerance).map(likeRegExp);
  return (row) => contains.some((col) => columnMatches(row, col, c)) || sizes.some((col) => columnMatches(row, col, s));
}

/** In-memory twin of orSizePair. */
export function matchSizePair([c1, c2]: readonly [string, string], a: string, b: string, tolerance = 0): RowTest {
  if (!a || !b) return matchRow([], [c1, c2], a || b, tolerance);
  const on = (col: string, q: string) => matchRow([], [col], q, tolerance);
  const [a1, b2, b1, a2] = [on(c1, a), on(c2, b), on(c1, b), on(c2, a)];
  return (row) => (a1(row) && b2(row)) || (b1(row) && a2(row));
}

// ── search_text: one forgiving search over a row's key fields ───────
// A table with a search_text column (migrations 098–099) holds its key
// fields lowercased, each run of anything but letters and digits turned into
// one space, the fields fenced by "|": "|aug26 1|upl 03|5000485|203232|".
// Typed text is squashed to letters and digits only, and a term matches
//   - inside one word, as the old search did ("48569" in a PO), or
//   - from the start of a word, skipping the spaces: "upl03", "UPL-03" and
//     "upl 03" all find UPL - 03.
// A match may not start mid-word and run on into the next word, so "r4"
// doesn't find "SUPER 456CS" (squashing alone would: "super456cs").

/** Lowercase, letters and digits only — the form typed terms are matched in. */
export function squashAscii(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export type SearchTerms = {
  /** The whole text squashed: "UPL - 03" → "upl03". */
  phrase: string;
  /** Each typed word squashed: "riverline 2032" → ["riverline", "2032"]. */
  words: string[];
};

/** null when nothing searchable is left (only punctuation): the caller
 *  then falls back to the plain contains-search. */
export function searchTerms(q: string): SearchTerms | null {
  const phrase = squashAscii(q);
  if (!phrase) return null;
  const words = Array.from(new Set(q.split(/\s+/).map(squashAscii).filter(Boolean)));
  return { phrase, words };
}

/** The term's letters with an optional space between each: "u ?p ?l ?0 ?3".
 *  Terms are letters and digits only, so nothing needs regex escaping. */
const spaced = (t: string) => t.split('').join(' ?');

/** search_text matches the term (see above), for `.or(...)`. */
export function termFilter(t: string): string {
  return `search_text.like.${quote(`%${t}%`)},search_text.match.${quote(`(^|[ |])${spaced(t)}`)}`;
}

/** Regex for a field that IS the term, spaces aside — the "exact match"
 *  listed first: "203232" is that PM code, not 2032321. Use with
 *  `.filter('search_text', 'match', …)`. */
export function exactFieldRegex(t: SearchTerms): string {
  return `\\|${spaced(t.phrase)}\\|`;
}

type Orable<Q> = { or: (filters: string) => Q };

/**
 * Filters on search_text. As a phrase, the whole text must match within one
 * field ("|" can't be typed, so a match never spans two): "UPL - 03" finds
 * party UPL - 03, not UPL - 13 with an 03 in its PO. As words, every word
 * must match somewhere in the row: "riverline 2032" finds that party's PM
 * code. Each .or() is ANDed with the others.
 */
export function onSearchText<Q extends Orable<Q>>(q: Q, t: SearchTerms, asPhrase: boolean): Q {
  if (asPhrase || t.words.length < 2) return q.or(termFilter(t.phrase));
  return t.words.reduce((acc, w) => acc.or(termFilter(w)), q);
}

/**
 * Whether a multi-word search runs as one phrase: yes when the phrase finds
 * something in the caller's scope (`probe` runs the phrase filter there and
 * returns any one row), else word by word. One word is always a phrase.
 * "UPL - 03" is that party, not every UPL line with an 03 in its PO; but
 * "riverline 2032" (party + PM code) still finds the line.
 */
export async function searchAsPhrase(
  t: SearchTerms,
  probe: () => PromiseLike<{ data: unknown[] | null; error: unknown }>,
): Promise<boolean> {
  if (t.words.length < 2) return true;
  const { data, error } = await probe();
  if (error) throw error;
  return Boolean(data?.length);
}

// ── Typo correction: the Ctrl K palette only ────────────────────────
// When a palette search finds nothing at all, each typed word that isn't
// found is swapped for the closest real word (search_vocabulary, 120), and
// the search runs again. Codes, racks and sizes are never guessed at: a
// typed word with a digit in it is kept exactly as typed, since a PM code
// one digit off is another product.

/** Letters typed, Levenshtein distance; with `swaps`, two neighbouring
 *  letters typed the wrong way round count as one slip, not two. */
export function editDistance(a: string, b: string, swaps = false): number {
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (swaps && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], before[j - 2] + 1);
    }
    [before, prev] = [prev, cur];
  }
  return prev[b.length];
}

/** Slips allowed: one in a 4–5 letter word, two from 6 letters. */
const slipsFor = (word: string) => (word.length >= 6 ? 2 : 1);

/**
 * `q` with each unknown word replaced by the closest word in `vocab`
 * (most-used first, so a tie goes to the commoner word), or null when
 * nothing changes. A word is known when some vocab word contains it — the
 * search matches inside words. Words under 4 letters, and anything typed
 * with a digit ("2032", "upl03", "50x50"), are left as typed.
 */
export function correctQuery(q: string, vocab: readonly string[]): string | null {
  let changed = false;
  const fix = (w: string) => {
    if (w.length < 4 || vocab.some((v) => v.includes(w))) return w;
    let best = w;
    let bestD = slipsFor(w) + 1;
    for (const v of vocab) {
      if (Math.abs(v.length - w.length) >= bestD) continue;
      const d = editDistance(w, v, true);
      if (d < bestD) [best, bestD] = [v, d];
    }
    if (best !== w) changed = true;
    return best;
  };
  const out = q.trim().split(/\s+/).map((token) =>
    /\d/.test(token) ? token : token.toLowerCase().split(/[^a-z]+/).filter(Boolean).map(fix).join(' '));
  return changed ? out.filter(Boolean).join(' ') : null;
}
