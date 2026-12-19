// GET /api/shade-cards — the search box on the busiest list in the app.
// Party and product names carry commas, brackets and % signs, and people
// type them as written.

import { describe, it, expect } from 'vitest';
import { signIn, respond, json, queries } from '@/test/api';
import { GET } from './route';
import { orBlank, orContains, termFilter } from '@/lib/search';
import { SHADE_CARD_SEARCH_COLUMNS } from '@/lib/constants/shadeCards';

const search = (qs: Record<string, string>) =>
  GET(json(`/api/shade-cards?${new URLSearchParams(qs)}`, 'GET'));

const filters = () => queries('shade_cards')[0].filters;

describe('GET /api/shade-cards', () => {
  it('401 signed out', async () => {
    expect((await search({})).status).toBe(401);
  });

  it('answers a page with its total', async () => {
    signIn('QC');
    respond(() => ({ data: [{ id: 'c1' }], count: 41 }));
    expect(await (await search({ page: '2' })).json()).toEqual({ cards: [{ id: 'c1' }], total: 41, page: 2, pageSize: 25 });
    expect(filters()).toContainEqual(['range', 25, 49]);
    expect(filters()).toContainEqual(['eq', 'is_current', true]);
  });

  // Approve the only card on the last page of "Pending Approval" and the list
  // reloads a page that no longer exists.
  it('a page past the end is an empty page with the real total, not an error', async () => {
    signIn('QC');
    respond((c) => (c.filters.some(([f, from]) => f === 'range' && from === 50)
      ? { error: { code: 'PGRST103', message: 'Requested range not satisfiable' } }
      : { data: [{ id: 'c1' }], count: 50 }));
    const res = await search({ page: '3' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cards: [], total: 50, page: 3, pageSize: 25 });
  });

  it('"all fields": the phrase first, then word by word; punctuation never breaks it', async () => {
    signIn('QC');
    // No card holds the phrase (nothing is answered), so it goes word by word.
    await search({ search: 'Labels (Pvt), Ltd' });
    const [probe, list] = queries('shade_cards');
    expect(probe.filters).toContainEqual(['or', termFilter('labelspvtltd')]);
    for (const w of ['labels', 'pvt', 'ltd']) expect(list.filters).toContainEqual(['or', termFilter(w)]);
  });

  it('"all fields" with only punctuation is matched as typed', async () => {
    signIn('QC');
    await search({ search: '%' });
    expect(filters()).toContainEqual(['or', orContains(SHADE_CARD_SEARCH_COLUMNS, '%')]);
  });

  it('a single field keeps them too', async () => {
    signIn('QC');
    await search({ search: 'Glypho (500 ml), 41% SL', field: 'product_name' });
    expect(filters()).toContainEqual(['ilike', 'product_name', 'Glypho (500 ml), 41\\% SL']);
  });

  it('% and _ are text, not wildcards', async () => {
    signIn('QC');
    await search({ search: 'PM_1%', field: 'pm_code' });
    expect(filters()).toContainEqual(['ilike', 'pm_code', 'PM\\_1\\%']);
  });

  it('a picked field matches the whole value', async () => {
    signIn('QC');
    await search({ search: 'ITC', field: 'party' });
    expect(filters()).toContainEqual(['ilike', 'party', 'ITC']);
  });

  it('match=contains (the add-card duplicate check) keeps the look-alikes', async () => {
    signIn('QC');
    await search({ search: 'ITC', field: 'party', match: 'contains' });
    expect(filters()).toContainEqual(['ilike', 'party', '%ITC%']);
  });

  it('Shade # is a serial: digits match that card exactly, not 112 or 1012', async () => {
    signIn('QC');
    await search({ search: '12', field: 'shade_card_number' });
    expect(filters()).toContainEqual(['eq', 'shade_card_number', '12']);
    expect(filters().some(([f]) => f === 'ilike')).toBe(false);
  });

  it('Shade # sorts as a number (2 before 10), id breaking ties', async () => {
    signIn('QC');
    await search({ sort: 'shade_card_number', dir: 'asc' });
    expect(filters()).toContainEqual(['order', 'shade_card_no', { ascending: true, nullsFirst: false }]);
    expect(filters()).toContainEqual(['order', 'id', { ascending: true }]);
  });

  it('BLANK or "-" in a picked field finds the cards where it is empty', async () => {
    signIn('QC');
    await search({ search: 'BLANK', field: 'unit' });
    expect(filters()).toContainEqual(['or', orBlank(['unit'])]);
  });

  it('but the add-card duplicate check still looks for what was typed', async () => {
    signIn('QC');
    await search({ search: '-', field: 'product_name', match: 'contains' });
    expect(filters()).toContainEqual(['ilike', 'product_name', '%-%']);
  });

  it('unit 1 or 2 includes the cards both units share', async () => {
    signIn('QC');
    await search({ unit: '1' });
    expect(filters()).toContainEqual(['in', 'unit', ['1', '1&2']]);
  });

  it('an unknown unit is ignored', async () => {
    signIn('QC');
    await search({ unit: '3' });
    expect(filters().some(([, col]) => col === 'unit')).toBe(false);
  });

  it('sorts by unit, cards without one last either way', async () => {
    signIn('QC');
    await search({ sort: 'unit', dir: 'desc' });
    expect(filters()).toContainEqual(['order', 'unit', { ascending: false, nullsFirst: false }]);
    expect(filters()).toContainEqual(['order', 'id', { ascending: true }]);
  });

  it('an unknown field or status is ignored, not passed to the database', async () => {
    signIn('QC');
    await search({ search: 'x', field: 'created_by; drop', status: 'Nonsense', sort: 'password' });
    expect(filters().some(([f, col]) => f === 'ilike' || (f === 'eq' && col === 'status'))).toBe(false);
    expect(filters()).toContainEqual(['order', 'updated_at', { ascending: false, nullsFirst: false }]);
  });
});
