import { readFileSync, readdirSync } from 'fs';
import { expect, it } from 'vitest';

// Ordering by a computed field the database doesn't have fails the whole list.
it('every counted column a list sorts by has its function in a migration', () => {
  const sql = readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).map((f) => readFileSync(`supabase/migrations/${f}`, 'utf8')).join('\n');
  const route = (name: string) => readFileSync(`src/app/api/${name}/route.ts`, 'utf8');
  const counted = (name: string) => Array.from(/COUNTED = new Set\(\[(.+?)\]\)/.exec(route(name))![1].matchAll(/'(\w+)'/g), (m) => `${m[1]}_sort`);
  const shade = Array.from(/SORT_AS[^{]*\{([^}]+)\}/.exec(route('shade-cards'))![1].matchAll(/: '(\w+)'/g), (m) => m[1]);
  const wanted: [string, string[]][] = [['plates', counted('plates')], ['job_separations', counted('job-separations')], ['shade_cards', shade]];
  expect(wanted.map(([, fns]) => fns.length)).toEqual([5, 3, 3]);
  for (const [table, fns] of wanted) for (const fn of fns) expect(sql).toContain(`FUNCTION public.${fn}(public.${table})`);
});
