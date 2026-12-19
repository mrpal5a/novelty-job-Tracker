// GET /api/plates — BLANK or "-" typed with a search field picked.

import { describe, it, expect } from 'vitest';
import { signIn, respond, json, queries } from '@/test/api';
import { orBlank } from '@/lib/search';
import { GET } from './route';

const asked = async (field: string, search: string) => {
  signIn('Prepress'); respond(() => ({ data: [] }));
  expect((await GET(json(`/api/plates?${new URLSearchParams({ field, search })}`, 'GET'))).status).toBe(200);
  return queries('plates').at(-1)!.filters.filter(([f]) => ['or', 'ilike', 'eq'].includes(f));
};

describe('GET /api/plates — BLANK in a picked field', () => {
  it('text, number and size fields', async () => {
    expect(await asked('material', 'BLANK')).toEqual([['or', orBlank(['material'])]]);
    expect(await asked('cylinder', '-')).toEqual([['or', 'cylinder.is.null']]);
    expect(await asked('size', 'blank')).toEqual([['or', orBlank(['across_size', 'around_size'])]]);
  });

  it("a line's own PM code of \"-\" never brings every plate without one", async () => {
    expect(await asked('pm_code_exact', '-')).toEqual([['ilike', 'pm_code', '-']]);
  });
});
