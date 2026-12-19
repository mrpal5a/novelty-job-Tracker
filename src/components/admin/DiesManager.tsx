'use client';
// src/components/admin/DiesManager.tsx
// The die library. Every cutting die the shop owns, searchable by the job it
// was cut for, its material, corner style or the serial etched on it.
//
// Read-only for most departments — the point is answering "do we already have
// a die for this" before ordering another. Prepress and Admin own the entries.

import dynamic from 'next/dynamic';
import { useState, useEffect, useMemo, useDeferredValue } from 'react';
import { useUrlSearch } from '@/hooks/useUrlSearch';
import { useIsDesk } from '@/hooks/useIsDesk';
import { dieListQuery } from '@/lib/listQueries';
import { searchPlaceholder } from '@/lib/search';
import { dieRowTest, ROTO_DIE_SEARCH } from '@/lib/dieSearch';
import SizeToleranceToggle, { canUseTolerance, SIZE_TOLERANCE_MM } from './SizeToleranceToggle';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Search, Plus, Pencil, Trash2, Scissors, ArrowUp, ArrowDown } from 'lucide-react';
import toast from 'react-hot-toast';
import { optimisticWrite } from '@/lib/optimistic';
import { StateChip } from '@/components/ui/StateChip';
import { cn, formatNumericDate } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { csvDate, csvTimestamp, type CsvColumn } from '@/lib/export/csv';
import type { Die } from '@/lib/types';
import DieDetailModal, { STATUS_DOT, STATUS_LABEL } from './DieDetailModal';
import CsvExportButton from './CsvExportButton';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { SearchClearButton } from '@/components/ui/SearchClearButton';
import SizePairSearch, { useSizePair } from './SizePairSearch';
import { ManageMaterialsButton } from './MaterialSelect';

// Loaded on first open, not with the page — it only renders when open.
const AddDieModal = dynamic(() => import('./AddDieModal'), { ssr: false });

// Header labels for the desk table — must stay in the same order as the
// <td>s rendered below.
// Location first after Sr No: it's where the floor goes to pick the die up.
// The serial (with its status dot) sits last, by the actions. First used
// lives in the detail view, not the table.
const DIE_COLUMNS = [
  'Sr No', 'Location', 'Job Name', 'Size', 'Cylinder', 'Material',
  'Corner', 'Shape', 'Height gap', 'Labels / round', 'Serial No', 'Actions',
] as const;
const DIE_COLS = DIE_COLUMNS.length;

// Stable reference — `data ?? []` would create a new array every render,
// making the sortedDies useMemo below recompute even when data hasn't changed.
const EMPTY_DIES: Die[] = [];
const SHOW_STEP = 100;

// Click-to-sort, mirroring JobSeparationManager.tsx's approach. Size
// (length/width) and Damage (date/reason) are merged headers — each sorts
// by the more useful of its two source fields.
type SortField =
  | 'status' | 'serial_no' | 'job_name' | 'corner' | 'length' | 'cylinder'
  | 'material' | 'shape' | 'location' | 'across_gap' | 'ups' | 'die_received_on' | 'damage_date' | 'created_at';
type SortDir = 'asc' | 'desc';

const COLUMN_SORT_FIELDS: Partial<Record<typeof DIE_COLUMNS[number], SortField>> = {
  'Sr No':         'created_at',
  'Serial No':     'serial_no',
  'Job Name':      'job_name',
  'Corner':        'corner',
  'Size':          'length',
  'Cylinder':      'cylinder',
  'Material':      'material',
  'Location':      'location',
  'Shape':         'shape',
  'Height gap':    'across_gap',
  'Labels / round':  'ups',
};

const SORT_FIELD_KIND: Record<SortField, 'text' | 'number' | 'date'> = {
  status: 'text', serial_no: 'text', job_name: 'text', corner: 'text', length: 'text',
  cylinder: 'number', material: 'text', shape: 'text', location: 'text', across_gap: 'number', ups: 'number',
  die_received_on: 'date', damage_date: 'date', created_at: 'date',
};

// Nulls always sort to the end regardless of direction — "not set" reads as
// "furthest away," in either direction.
function compareDies(a: Die, b: Die, field: SortField): number {
  const av = a[field];
  const bv = b[field];
  if (av === null && bv === null) return 0;
  if (av === null) return 1;
  if (bv === null) return -1;

  const kind = SORT_FIELD_KIND[field];
  if (kind === 'number') return (av as number) - (bv as number);
  if (kind === 'date') return new Date(av as string).getTime() - new Date(bv as string).getTime();
  return (av as string).localeCompare(bv as string, undefined, { numeric: true, sensitivity: 'base' });
}

function sortDies(dies: Die[], field: SortField, dir: SortDir): Die[] {
  const sorted = [...dies];
  sorted.sort((a, b) => {
    const diff = compareDies(a, b, field);
    return dir === 'asc' ? diff : -diff;
  });
  return sorted;
}


// The search box's field picker: values are the keys of ROTO_DIE_SEARCH in
// src/lib/dieSearch.ts. "All fields" ('all') looks in every text field and
// the sizes.
const DIE_SEARCH_FIELDS: { value: string; label: string; placeholder: string }[] = [
  { value: 'all',       label: 'All fields',    placeholder: 'Search job, height, width, material, corner, serial no or location' },
  { value: 'job_name',  label: 'Job name',      placeholder: 'Search by job name' },
  { value: 'serial_no', label: 'Serial no',     placeholder: 'Search by serial no' },
  { value: 'material',  label: 'Material',      placeholder: 'Search by material' },
  { value: 'corner',    label: 'Corner',        placeholder: 'Search by corner' },
  { value: 'location',  label: 'Location',      placeholder: 'Search by location' },
  { value: 'size',      label: 'Size',          placeholder: 'Search by height or width' },
  { value: 'cylinder',  label: 'Cylinder',      placeholder: 'Search by cylinder' },
  { value: 'shape',     label: 'Shape',         placeholder: 'Search by shape' },
  { value: 'height_gap', label: 'Height gap',   placeholder: 'Search by height gap (mm)' },
  { value: 'ups',       label: 'Labels / round',  placeholder: 'Search by labels per round' },
];

// Sr No isn't a stored field — it's each die's rank by created_at among the
// currently loaded rows, recomputed on every render. That's what makes it
// "not fixed": delete a die from the middle and everything after it just
// shifts up, with no renumbering write of its own.
function buildSrNoMap(dies: Die[]): Map<string, number> {
  const byCreated = [...dies].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );
  return new Map(byCreated.map((d, i) => [d.id, i + 1]));
}

function buildDieExportColumns(srNoMap: Map<string, number>): CsvColumn<Die>[] {
  return [
  { header: 'Sr No',            value: (d) => srNoMap.get(d.id) ?? null },
  { header: 'Status',           value: (d) => d.status },
  { header: 'Serial No',        value: (d) => d.serial_no },
  { header: 'Job Name',         value: (d) => d.job_name },
  { header: 'Corner',           value: (d) => d.corner },
  { header: 'Height',           value: (d) => d.length },
  { header: 'Width',            value: (d) => d.width },
  { header: 'Cylinder',         value: (d) => d.cylinder },
  { header: 'Material',         value: (d) => d.material },
  { header: 'Ups',              value: (d) => d.ups },
  { header: 'Height Gap',       value: (d) => d.across_gap },
  { header: 'Shape',            value: (d) => d.shape },
  { header: 'Location',         value: (d) => d.location },
  { header: 'Die Received On',  value: (d) => csvDate(d.die_received_on) },
  { header: 'Damage Date',      value: (d) => csvDate(d.damage_date) },
  { header: 'Damage Reason',    value: (d) => d.damage_reason },
  { header: 'Added',            value: (d) => csvTimestamp(d.created_at) },
  ];
}

export default function DiesManager({ canManage, canDelete = false, canManageMaterials = false, canDeleteMaterials = false }: { canManage: boolean; canDelete?: boolean; canManageMaterials?: boolean; canDeleteMaterials?: boolean }) {
  const [search,      setSearch]      = useState('');
  const [searchField, setSearchField] = useState('all');
  const [nearSize,    setNearSize]    = useState(false);
  const sizes = useSizePair();
  // Opened from Ctrl K with ?q=: a size ("210x60") fills the size boxes.
  useUrlSearch(setSearch, undefined, sizes.setSize, setSearchField);
  const [sortField,   setSortField]   = useState<SortField>('created_at');
  const [sortDir,     setSortDir]     = useState<SortDir>('asc');
  const [adding,      setAdding]      = useState(false);
  const [editing,     setEditing]     = useState<Die | null>(null);
  // The die whose detail view is open — a click on its row.
  const [viewing,     setViewing]     = useState<Die | null>(null);
  // The row whose Delete has been armed. Deleting is two taps, never a dialog.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busyId,     setBusyId]     = useState<string | null>(null);

  // Click a header to sort by it; click the same one again to flip direction.
  const handleSort = (field: SortField) => {
    if (field === sortField) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };

  const queryClient = useQueryClient();

  // Every die is already in the browser, so the search filters them here —
  // results follow each key, with no trip to the server. Deferred, so typing
  // never waits on redrawing the table.
  const typed      = useDeferredValue(search);
  const typedSizes = useDeferredValue(sizes.size);
  const tolerance = nearSize && (canUseTolerance(typed, searchField) || typedSizes.some((s) => s.trim()))
    ? SIZE_TOLERANCE_MM : 0;

  // Key + fetch live in lib/listQueries so the menu can warm this up.
  const diesQuery = useQuery(dieListQuery());
  const allDies   = diesQuery.data ?? EMPTY_DIES;
  const loading   = diesQuery.isLoading;
  const dies = useMemo(() => {
    const matches = dieRowTest(ROTO_DIE_SEARCH, { search: typed, field: searchField, tolerance, sizeA: typedSizes[0], sizeB: typedSizes[1] });
    return allDies.filter(matches);
  }, [allDies, typed, searchField, tolerance, typedSizes]);

  const sortedDies = useMemo(
    () => sortDies(dies, sortField, sortDir),
    [dies, sortField, sortDir]
  );

  // Every die is loaded (Sr No, sort and export need them all), but only
  // SHOW_STEP are drawn at a time, and only the layout that fits the screen:
  // a thousand dies as cards and again as table rows froze slower machines.
  // A new search or sort starts again from the top.
  const [visibleCount, setVisibleCount] = useState(SHOW_STEP);
  useEffect(() => { setVisibleCount(SHOW_STEP); }, [typed, searchField, tolerance, typedSizes, sortField, sortDir]);
  const visibleDies = useMemo(() => sortedDies.slice(0, visibleCount), [sortedDies, visibleCount]);
  const hiddenCount = sortedDies.length - visibleDies.length;
  const isDesk = useIsDesk();

  const srNoMap = useMemo(() => buildSrNoMap(dies), [dies]);
  const exportColumns = useMemo(() => buildDieExportColumns(srNoMap), [srNoMap]);

  useEffect(() => {
    if (diesQuery.error) toast.error((diesQuery.error as Error).message);
  }, [diesQuery.error]);

  async function remove(die: Die) {
    // Optimistic: the row goes at once and comes back if the server refuses.
    setBusyId(die.id);
    setConfirming(null);
    const ok = await optimisticWrite({
      queryClient,
      queryKey: ['dies'],
      update: (d) => (Array.isArray(d) ? (d as Die[]).filter((x) => x.id !== die.id) : d),
      send: () => fetch(`/api/dies/${die.id}`, { method: 'DELETE' }),
      failMsg: 'Failed to delete die',
    });
    setBusyId(null);
    if (ok) toast.success('Die deleted');
  }

  // A whole header's plain label made clickable — click to sort by it, click
  // again to flip direction. Merged headers (Size, Damage) keep their single
  // combined label and sort by the one field COLUMN_SORT_FIELDS picks.
  function sortLabel(label: string, field: SortField) {
    const active = sortField === field;
    return (
      <button
        type="button"
        onClick={() => handleSort(field)}
        aria-label={`Sort by ${label}${active ? `, currently ${sortDir === 'asc' ? 'ascending' : 'descending'}` : ''}`}
        className={cn(
          'inline-flex items-center gap-1 hover:text-[var(--glass-ink)] transition-colors',
          active && 'text-[var(--glass-ink)]',
        )}
      >
        {label}
        {active && (
          sortDir === 'asc'
            ? <ArrowUp className="w-3 h-3 shrink-0" aria-hidden="true" />
            : <ArrowDown className="w-3 h-3 shrink-0" aria-hidden="true" />
        )}
      </button>
    );
  }

  return (
    <div className="space-y-3">
      {/* Toolbar — on a phone: search, then field + sizes, then the buttons.
          Wider, it wraps rather than squeezing: the search keeps 280px. */}
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={searchField}
          onChange={(e) => setSearchField(e.target.value)}
          aria-label="Search field"
          title="Narrow the search to one field"
          className={cn(
            'min-h-11 max-w-[45%] sm:max-w-none px-3 rounded-xl text-sm shrink-0',
            'bg-[var(--field-bg)] border border-[var(--field-border)] text-[var(--glass-ink)]',
            'focus:outline-none focus:border-emerald-300/70 focus:shadow-[0_0_0_4px_rgba(124,240,190,0.22)] transition-all',
          )}
        >
          {DIE_SEARCH_FIELDS.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>

        <div className="relative order-first basis-full sm:order-none sm:flex-[1_1_280px]">
          <Search
            className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--glass-muted)]"
            aria-hidden="true"
          />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={searchPlaceholder(DIE_SEARCH_FIELDS, searchField)}
            aria-label="Search dies"
            title="Search this page (/)"
            data-global-search
            className={cn(
              'w-full min-h-11 pl-9 pr-11 rounded-xl text-sm',
              'bg-[var(--field-bg)] border border-[var(--field-border)] text-[var(--glass-ink)]',
              'placeholder:text-[var(--glass-muted)] focus:outline-none',
              'focus:border-emerald-300/70 focus:shadow-[0_0_0_4px_rgba(124,240,190,0.22)] transition-all',
            )}
          />
          <SearchClearButton value={search} onClear={() => setSearch('')} />
        </div>

        <SizePairSearch value={sizes.size} onChange={sizes.setSize} labels={['Height', 'Width']} />

        <SizeToleranceToggle on={nearSize} onChange={setNearSize} enabled={canUseTolerance(search, searchField) || sizes.active} />

        <CsvExportButton rows={dies} columns={exportColumns} filename="dies" />

        {canManageMaterials && <ManageMaterialsButton canDelete={canDeleteMaterials} />}

        {canManage && (
          <Button intent="primary" icon={Plus} onClick={() => setAdding(true)} className="max-sm:ml-auto">
              Add die
          </Button>
        )}
      </div>

      {!loading && dies.length > 0 && (
        <p className="text-sm text-[var(--glass-muted)]">
          <strong className="text-[var(--glass-ink)]">{dies.length}</strong>
          {' '}{dies.length === 1 ? 'die' : 'dies'}
          {(search || sizes.active) && ' matching your search'}
        </p>
      )}

      {loading ? (
        <>
          {/* Phone: card skeleton */}
          <div className="sm:hidden space-y-2" aria-hidden="true">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-20 rounded-xl bg-black/[0.04]" />
            ))}
          </div>
          {/* Desk: table skeleton */}
          <div className="hidden sm:block rounded-xl glass overflow-hidden">
            <div className="table-scroll-wrapper max-h-[70vh] overflow-y-auto">
              <table className="w-full border-collapse text-sm text-center [&_td]:px-2 [&_th]:px-2 [&_td+td]:border-l [&_th+th]:border-l [&_td+td]:border-[var(--glass-border)] [&_th+th]:border-[var(--glass-border)]">
                <thead>
                  <tr>
                    {DIE_COLUMNS.map((col) => (
                      <th key={col} scope="col" className={cn(
                        'sticky top-0 z-10 px-3 py-1.5 text-center text-[11px] font-semibold text-[var(--glass-muted)]',
                        'uppercase tracking-[0.06em] whitespace-nowrap bg-[var(--glass-bg-strong)] backdrop-blur-[14px]',
                        'border-b border-white/12',
                        col === 'Job Name' && 'w-[220px] min-w-0 whitespace-normal',
                        col === 'Sr No' && 'left-0 z-20 border-r border-white/12',
                      )}>
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <SkeletonRows rows={5} cols={DIE_COLS} />
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : dies.length === 0 ? (
        <EmptyState hasSearch={Boolean(search) || sizes.active} />
      ) : (
        <>
          {/* Phone: card list */}
          {!isDesk && <ul className="space-y-3">
            {visibleDies.map((die) => {
              const isDamaged = die.status === 'DAMAGE';
              return (
              <li
                key={die.id}
                className={cn(
                  'rounded-xl p-4',
                  isDamaged
                    ? 'border border-red-200 bg-red-50 shadow-[0_1px_2px_rgba(12,42,32,0.04),0_2px_8px_rgba(12,42,32,0.05)]'
                    : 'glass',
                )}
              >
                <div className="flex flex-col sm:flex-row sm:items-start gap-4">
                  <div className="min-w-0 flex-1">
                    {/* Identity: status, serial, corner style, job name */}
                    <div className="flex flex-wrap items-center gap-2">
                      <StateChip label={STATUS_LABEL[die.status] ?? die.status} dot={STATUS_DOT[die.status]} className="text-xs" />
                      {die.serial_no && (
                        <span className="font-mono text-xs font-semibold text-[var(--glass-ink)]">
                          {die.serial_no.toUpperCase()}
                        </span>
                      )}
                      {die.corner && (
                        <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                          {die.corner}
                        </span>
                      )}
                    </div>

                    <p className="text-sm font-semibold text-[var(--glass-ink)] mt-1.5 break-words">
                      {die.job_name}
                    </p>

                    {/* Specs: one labeled cell per field, aligned in a grid instead
                        of a wrapping inline list — each value gets its own space. */}
                    <div className={cn(
                      'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-6 gap-y-3 mt-3 pt-3 border-t',
                      isDamaged ? 'border-red-200/70' : 'border-black/[0.06]',
                    )}>
                      <SpecField label="Location" value={die.location} />
                      <SpecField label="Size" value={sizeOf(die)} mono />
                      <SpecField label="Cylinder" value={die.cylinder?.toString()} mono />
                      <SpecField label="Material" value={die.material} />
                      <SpecField label="Shape" value={die.shape} />
                      <SpecField label="Height gap" value={die.across_gap != null ? `${die.across_gap} mm` : null} />
                      <SpecField label="Labels / round" value={die.ups?.toString()} mono />
                    </div>

                    {isDamaged && (die.damage_date || die.damage_reason) && (
                      <p className="mt-3 text-xs font-medium text-red-800 break-words">
                        Damaged{die.damage_date && ` ${formatNumericDate(die.damage_date)}`}
                        {die.damage_reason && ` — ${die.damage_reason}`}
                      </p>
                    )}
                  </div>

                  {canManage && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => { setConfirming(null); setEditing(die); }}
                        aria-label={`Edit die for ${die.job_name}`}
                        className={cn(
                          'inline-flex items-center justify-center gap-1.5 min-h-11 px-3 rounded-lg',
                          'text-xs font-medium border border-black/[0.12] text-[var(--glass-muted)]',
                          'hover:bg-black/[0.04] hover:text-[var(--glass-ink)] transition-colors',
                        )}
                      >
                        <Pencil className="w-4 h-4" aria-hidden="true" />
                        Edit
                      </button>

                      {canDelete && (<button
                        onClick={() =>
                          confirming === die.id ? remove(die) : setConfirming(die.id)
                        }
                        onBlur={() => setConfirming((id) => (id === die.id ? null : id))}
                        disabled={busyId === die.id}
                        aria-label={
                          confirming === die.id
                            ? `Confirm deleting the die for ${die.job_name}`
                            : `Delete the die for ${die.job_name}`
                        }
                        className={cn(
                          'inline-flex items-center justify-center gap-1.5 min-h-11 px-3 rounded-lg',
                          'text-xs font-medium border transition-colors disabled:opacity-50 whitespace-nowrap',
                          confirming === die.id
                            ? 'border-red-300 bg-red-100 text-red-800 hover:bg-red-200'
                            : 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100',
                        )}
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                        {busyId === die.id
                          ? 'Deleting…'
                          : confirming === die.id ? 'Confirm' : 'Delete'}
                      </button>)}
                    </div>
                  )}
                </div>
              </li>
              );
            })}
          </ul>}

          {/* Desk: table with a fixed header, scrolling through the rows. */}
          {isDesk && <div className="rounded-xl glass overflow-hidden">
            <div className="table-scroll-wrapper max-h-[70vh] overflow-y-auto">
              <table className="w-full border-collapse text-sm text-center [&_td]:px-2 [&_th]:px-2 [&_td+td]:border-l [&_th+th]:border-l [&_td+td]:border-[var(--glass-border)] [&_th+th]:border-[var(--glass-border)]">
                <thead>
                  <tr>
                    {DIE_COLUMNS.map((col) => (
                      <th key={col} scope="col" className={cn(
                        'sticky top-0 z-10 px-3 py-1.5 text-center text-[11px] font-semibold text-[var(--glass-muted)]',
                        'uppercase tracking-[0.06em] whitespace-nowrap bg-[var(--glass-bg-strong)] backdrop-blur-[14px]',
                        'border-b border-white/12',
                        // Job name is the widest text a person reads, so it gets a floor
                        // and the spare width; Corner and Material wrap instead of letting
                        // one long value stretch the whole column.
                        col === 'Job Name' && 'min-w-[220px]',
                        // Short values under long labels: let the label wrap so the
                        // table fits a 1366 px screen without a sideways scroll.
                        ['Corner', 'Material', 'Shape', 'Height gap', 'Labels / round'].includes(col) && 'whitespace-normal',
                        // Sr No is the team's floor reference number — keep it pinned to the
                        // left edge through both scroll axes so it's always visible. z-20
                        // (above the plain top-sticky headers at z-10) so it stays on top at
                        // the corner where both stickies overlap.
                        col === 'Sr No' && 'left-0 z-20 border-r border-white/12',
                      )}>
                        {COLUMN_SORT_FIELDS[col] ? sortLabel(col, COLUMN_SORT_FIELDS[col]!) : col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visibleDies.map((die, i) => {
                    const isDamaged = die.status === 'DAMAGE';
                    return (
                      <tr
                        key={die.id}
                        className={cn(
                          'border-b transition-colors',
                          isDamaged
                            ? 'border-red-200/70 bg-red-50 hover:bg-red-100/70'
                            : cn('border-white/8 hover:bg-black/[0.03]', i % 2 === 1 && 'bg-[var(--glass-bg)]'),
                        )}
                      >
                        <td className="sticky left-0 z-10 px-3 py-1.5 font-mono text-xs whitespace-nowrap bg-[var(--glass-bg-strong)] backdrop-blur-[14px] border-r border-white/8">
                          {srNoMap.get(die.id) ?? '—'}
                        </td>
                        {/* Only the location opens the detail view. */}
                        <td className="px-3 py-1.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setViewing(die)}
                            aria-label={`View die at ${die.location || 'no location'}, ${die.serial_no || die.job_name}`}
                            className="min-h-11 text-left font-semibold text-[var(--glass-ink)] underline-offset-2 hover:underline"
                          >
                            {die.location || '—'}
                          </button>
                        </td>
                        <td className="px-3 py-1.5 font-semibold text-[var(--glass-ink)] min-w-[220px] whitespace-normal break-words">{die.job_name}</td>
                        <td className="px-3 py-1.5 font-mono whitespace-nowrap">{sizeOf(die) ?? '—'}</td>
                        <td className="px-3 py-1.5 font-mono whitespace-nowrap">{die.cylinder ?? '—'}</td>
                        <td className="px-3 py-1.5 min-w-[100px] max-w-[200px] whitespace-normal break-words">{die.material || '—'}</td>
                        <td className="px-3 py-1.5 min-w-[96px] max-w-[160px] whitespace-normal break-words">{die.corner || '—'}</td>
                        <td className="px-3 py-1.5 min-w-[90px] max-w-[160px] whitespace-normal break-words">{die.shape || '—'}</td>
                        <td className="px-3 py-1.5 whitespace-nowrap font-mono">{die.across_gap ?? '—'}</td>
                        <td className="px-3 py-1.5 font-mono whitespace-nowrap">{die.ups ?? '—'}</td>
                        {/* Status rides on the serial as its dot: green in use, orange
                            extra, red damaged. The name is in the tooltip and for
                            screen readers. */}
                        <td className="px-3 py-1.5 whitespace-nowrap" title={STATUS_LABEL[die.status] ?? die.status}>
                          <StateChip
                            label={die.serial_no ? die.serial_no.toUpperCase() : '—'}
                            dot={STATUS_DOT[die.status]}
                            className="font-mono text-xs text-[var(--glass-ink)]"
                          />
                          <span className="sr-only">, {STATUS_LABEL[die.status] ?? die.status}</span>
                        </td>
                        <td className="px-3 py-1.5 text-center whitespace-nowrap">
                          {canManage && (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                onClick={() => { setConfirming(null); setEditing(die); }}
                                aria-label={`Edit die for ${die.job_name}`}
                                title="Edit"
                                className={cn(
                                  'inline-flex items-center justify-center min-h-11 min-w-11 rounded-lg',
                                  'border border-black/[0.12] text-[var(--glass-muted)]',
                                  'hover:bg-black/[0.04] hover:text-[var(--glass-ink)] transition-colors',
                                )}
                              >
                                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>

                              {confirming === die.id ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    onClick={() => remove(die)}
                                    disabled={busyId === die.id}
                                    onBlur={() => setConfirming((id) => (id === die.id ? null : id))}
                                    aria-label={`Confirm deleting the die for ${die.job_name}`}
                                    className="inline-flex items-center justify-center min-h-11 px-2.5 rounded-lg text-[11px] font-medium border border-red-300 bg-red-100 text-red-800 hover:bg-red-200 disabled:opacity-50 transition-colors whitespace-nowrap"
                                  >
                                    {busyId === die.id ? '…' : 'Confirm'}
                                  </button>
                                  <button
                                    onClick={() => setConfirming(null)}
                                    disabled={busyId === die.id}
                                    className="inline-flex items-center justify-center min-h-11 px-1.5 text-[11px] font-medium text-[var(--glass-muted)] hover:text-[var(--glass-ink)] disabled:opacity-40 transition-colors"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : canDelete && (
                                <button
                                  onClick={() => setConfirming(die.id)}
                                  aria-label={`Delete the die for ${die.job_name}`}
                                  title="Delete"
                                  className={cn(
                                    'inline-flex items-center justify-center min-h-11 min-w-11 rounded-lg',
                                    'border border-black/[0.12] text-[var(--glass-muted)]',
                                    'hover:bg-red-50 hover:border-red-200 hover:text-red-800 transition-colors',
                                  )}
                                >
                                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>}

          {hiddenCount > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-center gap-2 sm:gap-4 pt-1">
              <p className="text-sm text-[var(--glass-muted)]">
                Showing <strong className="text-[var(--glass-ink)] font-mono">{visibleDies.length}</strong> of{' '}
                <strong className="text-[var(--glass-ink)] font-mono">{sortedDies.length}</strong>, search to jump straight to a die
              </p>
              <Button intent="ghost" onClick={() => setVisibleCount((n) => n + SHOW_STEP)}>
                Show {Math.min(SHOW_STEP, hiddenCount)} more
              </Button>
            </div>
          )}
        </>
      )}

      {viewing && (
        <DieDetailModal
          die={viewing}
          srNo={srNoMap.get(viewing.id)}
          onClose={() => setViewing(null)}
          onEdit={canManage ? () => { setEditing(viewing); setViewing(null); } : undefined}
        />
      )}
      {(adding || editing) && (
        <AddDieModal
          editing={editing ?? undefined}
          onClose={() => { setAdding(false); setEditing(null); }}
          onSaved={() => { setAdding(false); setEditing(null); queryClient.invalidateQueries({ queryKey: ['dies'] }); }}
        />
      )}
    </div>
  );
}

// "85 x 60" when both are known, otherwise whichever one is.
function sizeOf(die: Die): string | null {
  const parts = [die.length, die.width].filter(Boolean);
  return parts.length ? parts.join(' × ') : null;
}

function SpecField({ label, value, mono }: { label: string; value?: string | null; mono?: boolean }) {
  if (!value || value === '—') return null;
  return (
    <div className="min-w-0">
      <p className="text-[10px] font-medium text-[var(--glass-muted)] uppercase tracking-wide">
        {label}
      </p>
      <p className={cn('text-sm text-[var(--glass-ink)] font-semibold mt-0.5 truncate', mono && 'font-mono')}>
        {value}
      </p>
    </div>
  );
}

function EmptyState({ hasSearch }: { hasSearch: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center text-center rounded-xl border border-black/[0.08] bg-white px-4 py-12">
      <Scissors className="w-6 h-6 text-[var(--glass-muted)]" aria-hidden="true" />
      <p className="text-sm font-medium text-[var(--glass-ink)] mt-3">
        {hasSearch ? 'No die matches that search.' : 'No dies recorded yet.'}
      </p>
      <p className="text-xs text-[var(--glass-muted)] mt-1 max-w-[42ch]">
        {hasSearch
          ? 'Try the job name, material, corner style or the serial etched on the die.'
          : 'Prepress adds dies here as they come back from the die maker.'}
      </p>
    </div>
  );
}
