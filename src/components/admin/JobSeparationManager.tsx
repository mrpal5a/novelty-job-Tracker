'use client';
// src/components/admin/JobSeparationManager.tsx
// The live Job Separation worksheet — every PO line item Prepress has split
// out, searchable by sr. no, party, PO no, PM code or material.
//
// Read-only for most departments; Prepress and Admin own the entries. The
// list polls quietly in the background (see the effect below) so a row
// someone else just added shows up without a manual refresh — the same
// visibility-aware pattern the room displays use, not Supabase Realtime.
//
// Dispatched: labels dispatched against each line, filled from the dispatch
// team's entries as they're sent. The + beside it records a dispatch by
// hand — a dispatch entry like any other, so it shows in Dispatch History
// and Reports too. Seeing the column (dispatch_qty_view) and adding to it
// (dispatch_qty_edit) are separate features Admin grants per department.

import dynamic from 'next/dynamic';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useIsDesk } from '@/hooks/useIsDesk';
import { jobSeparationListQuery, JOB_SEPARATION_PAGE_SIZE } from '@/lib/listQueries';
import { useUrlSearch } from '@/hooks/useUrlSearch';
import { useRefetchOnChange } from '@/hooks/useRefetchOnChange';
import Link from 'next/link';
import { useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { ClipboardCheck, ClipboardList, ClipboardPen, ClipboardX, Lock, MessageSquareWarning, MoreHorizontal, Search, Plus, Pencil, Copy, Ban, SplitSquareHorizontal, ArrowUp, ArrowDown, Users, FilePlus2, Eye, EyeOff } from 'lucide-react';
import toast from 'react-hot-toast';
import { StateChip } from '@/components/ui/StateChip';
import { JOB_CARD_STATE, isOpenCard, listNumber, type JobCardListRow } from '@/lib/jobCard';
import { cn, formatQty, formatNumericDate, formatJobCardNumber } from '@/lib/utils';
import { compareValues, type SortDir, type SortKind } from '@/lib/sort';
import { Button } from '@/components/ui/Button';
import { csvDate, csvTimestamp, type CsvColumn } from '@/lib/export/csv';
import type { JobSeparation, AddJobFormData, Job } from '@/lib/types';
import type { Department } from '@/lib/constants/departments';
import AddJobForm from './AddJobForm';
import { PromptModal, ConfirmModal } from './modals';
import ManageNamesModal from './ManageNamesModal';
import { PARTIES_KEY } from '@/hooks/useReferenceData';
import PrepressTodoPanel from './PrepressTodoPanel';
import MeterCalculatorPanel from './MeterCalculatorPanel';
import CsvExportButton from './CsvExportButton';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { SearchClearButton } from '@/components/ui/SearchClearButton';
import PartySuggestInput from './PartySuggestInput';
import { useDebouncedSearch } from '@/hooks/useDebouncedSearch';
import { Exiting } from '@/components/ui/Exiting';

// Loaded on first open, not with the page — it only renders when open.
const AddJobSeparationModal = dynamic(() => import('./AddJobSeparationModal'), { ssr: false });

// party/po_no/po_date/pm_code/quantity map cleanly onto Job fields;
// material_name maps to job_name (confirmed with the team — the two are
// treated as the same product/label name here). Delivery Date and Job Type
// have no Job Separation source, so they're left for the team to fill in
// after reviewing the prefilled form.
function jobPrefillFromRow(row: JobSeparation): Partial<AddJobFormData> {
  return {
    party:      row.party,
    po_number:  row.po_no ?? '',
    po_date:    row.po_date ?? '',
    pm_code:    row.pm_code ?? '',
    job_name:   row.material_name ?? '',
    label_qty:  row.quantity,
  };
}

// Header labels for the desk table, one column per worksheet field plus
// actions. "Added" is deliberately left out here — it's in the CSV export
// but kept out of the table to hold off horizontal scroll on desktop.
// Must stay in the same order as the <td>s rendered below.
const JOB_SEPARATION_COLUMNS = [
  'Sr No', 'Party', 'PO No / Date', 'PM Code / Material', 'Qty / Rate', 'Dispatched', 'Unit',
  'Artwork Status', 'Order Value', 'Job Card Status', 'AW SENT to U1', 'Actions',
] as const;
// Dispatched is an Admin-granted feature (dispatch_qty_view; the + needs
// dispatch_qty_edit): without it the
// column, its CSV field and the + aren't there at all.
const WITHOUT_DISPATCHED = JOB_SEPARATION_COLUMNS.filter((c) => c !== 'Dispatched');


// Mirrors DEFAULT_LIMIT in src/app/api/job-separations/route.ts. "Current
// month" (400-700 rows) fits in one page today; "All data" won't once it
// covers years of history, so it's capped the same way and grown via
// "Load more" instead of fetched in one shot.
// 100 rows a load: 500 was ~300 KB and a thousand DOM rows per search.
const PAGE_SIZE = JOB_SEPARATION_PAGE_SIZE;

// A stable reference for "no data yet" — `data?.rows ?? []` would otherwise
// hand back a fresh array every render, defeating the sortedRows useMemo.
const EMPTY_ROWS: JobSeparation[] = [];

// Mirrors JOB_SEPARATION_SEARCH_FIELDS in src/app/api/job-separations/route.ts
// — the value sent as ?field=. "All fields" (value 'all') skips the param,
// falling back to the server's multi-column OR search.
// Mirrors DateRange in src/app/api/job-separations/route.ts — the value
// sent as ?range=. Scopes both the default view and every search: at
// 400-700 rows added a month, "Current month" keeps the list (and the
// query) from growing unbounded the way "All data" eventually will.
type DateRangeOption = 'month' | '3months' | 'all';

const DATE_RANGE_OPTIONS: { value: DateRangeOption; label: string }[] = [
  { value: 'month',    label: 'Current month' },
  { value: '3months',  label: 'Last 3 months' },
  { value: 'all',      label: 'All data' },
];

const JOB_SEPARATION_SEARCH_FIELDS: { value: string; label: string; placeholder: string }[] = [
  { value: 'all',           label: 'All fields',   placeholder: 'Search sr. no, party, PO no, PM code or material' },
  { value: 'sr_no',         label: 'Sr. No.',      placeholder: 'Search by sr. no' },
  { value: 'party',         label: 'Party',        placeholder: 'Search by party' },
  { value: 'po_no',         label: 'PO No.',       placeholder: 'Search by PO no' },
  { value: 'pm_code',       label: 'PM code',      placeholder: 'Search by PM code' },
  { value: 'material_name', label: 'Material',     placeholder: 'Search by material name' },
  { value: 'unit',          label: 'Unit',         placeholder: 'Search by unit' },
  { value: 'quantity',      label: 'Quantity',     placeholder: 'Search by quantity' },
  { value: 'job_status',    label: 'Artwork Status',    placeholder: 'Search by artwork status' },
  { value: 'jc_status',     label: 'Job Card Status',   placeholder: 'Search by job card status' },
  { value: 'aw_send_to',    label: 'AW SENT to U1',     placeholder: 'Search by AW sent to U1' },
];

// Sort by any field, either direction — unlike Jobs (JOB_SORT_OPTIONS in
// src/lib/utils.ts), which only ever needed three fields so a combined
// field+direction dropdown was fine. Fourteen sortable fields here would
// make that list unreadable, so field and direction are two controls.
type SortField =
  | 'sr_no' | 'party' | 'po_no' | 'po_date' | 'pm_code' | 'material_name'
  | 'quantity' | 'unit' | 'job_status' | 'rate' | 'order_value' | 'jc_status'
  | 'aw_send_to' | 'created_at';

// Which single SortField each table header sorts by. Merged headers (PO No /
// Date, PM Code / Material, Qty / Rate) stay one plain clickable label —
// clicking sorts by the more useful of the two fields (date over number,
// code over free-text name, quantity over rate) rather than offering a
// per-field choice, which read as clutter with two tiny buttons stacked in
// one header cell.
const COLUMN_SORT_FIELDS: Partial<Record<typeof JOB_SEPARATION_COLUMNS[number], SortField>> = {
  'Sr No':               'sr_no',
  'Party':                'party',
  'PO No / Date':         'po_date',
  'PM Code / Material':   'pm_code',
  'Qty / Rate':           'quantity',
  'Unit':                 'unit',
  'Order Value':          'order_value',
  'Artwork Status':       'job_status',
  'Job Card Status':      'jc_status',
  'AW SENT to U1':        'aw_send_to',
};

// Sr. No is 'AUG26-12' (PO month + per-month sequence), so it sorts by
// calendar month then sequence — DEC26 before JAN27 — not alphabetically.
// compareValues keeps nulls last in either direction.
const SORT_FIELD_KIND: Record<SortField, SortKind> = {
  sr_no: 'month-code', party: 'text', po_no: 'text', po_date: 'date', pm_code: 'text',
  material_name: 'text', quantity: 'number', unit: 'text', job_status: 'text',
  rate: 'number', order_value: 'number', jc_status: 'text', aw_send_to: 'text',
  created_at: 'date',
};

function sortRows(rows: JobSeparation[], field: SortField, dir: SortDir): JobSeparation[] {
  const sorted = [...rows];
  sorted.sort((a, b) => {
    const diff = compareValues(a[field], b[field], SORT_FIELD_KIND[field]);
    return dir === 'asc' ? diff : -diff;
  });
  return sorted;
}

// The eye in the toolbar masks rate, order value and the total so a
// screenshot can be shared without prices. Remembered per browser; CSV
// export and the edit form are untouched.
const HIDE_MONEY_KEY = 'meterlabels.jobSeparation.hideMoney';
const MASK = '••••';

function formatMoney(value: number | null): string | null {
  if (value === null) return null;
  return value.toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

const JOB_SEPARATION_EXPORT_COLUMNS: CsvColumn<JobSeparation>[] = [
  { header: 'Sr. No.',        value: (j) => j.sr_no },
  { header: 'Party',          value: (j) => j.party },
  { header: 'Po No',          value: (j) => j.po_no },
  { header: 'Po Date',        value: (j) => csvDate(j.po_date) },
  { header: 'PM Code',        value: (j) => j.pm_code },
  { header: 'Material Name',  value: (j) => j.material_name },
  { header: 'Quantity',       value: (j) => j.quantity },
  { header: 'Dispatched',     value: (j) => j.dispatched ?? null },
  { header: 'Unit',           value: (j) => j.unit },
  { header: 'Artwork Status', value: (j) => j.job_status },
  { header: 'Rate',           value: (j) => j.rate },
  { header: 'Order Value',    value: (j) => j.order_value },
  { header: 'Job Card Status', value: (j) => j.jc_status },
  { header: 'AW SENT to U1',  value: (j) => j.aw_send_to },
  { header: 'Added',          value: (j) => csvTimestamp(j.created_at) },
];

type Props = { canManage: boolean; canDelete?: boolean; canDeleteTodo?: boolean; canMakeCards: boolean; canManageTodo: boolean; canUseMeterCalculator: boolean; canSeeTotal: boolean; canSeePrices: boolean; canSeeDispatched: boolean; canDispatch: boolean; dept: Department | null };

/** "3,000" over "7,000 left" / "Done" / "+500 over" — what's gone out against the order. */
function DispatchedFigure({ row }: { row: JobSeparation }) {
  const d = row.dispatched ?? 0;
  const q = row.quantity;
  return (
    <>
      <p className="font-mono text-[13px] font-bold tracking-wide text-[var(--glass-ink)]">{d ? formatQty(d) : '—'}</p>
      {d > 0 && q != null && (
        <p className={cn('font-mono text-xs mt-0.5',
          d > q ? 'font-semibold text-amber-700' : d === q ? 'font-semibold text-emerald-700' : 'text-[var(--glass-muted)]')}>
          {d > q ? `+${formatQty(d - q)} over` : d === q ? 'Done' : `${formatQty(q - d)} left`}
        </p>
      )}
    </>
  );
}

// The line's job card, its state in colour, icon and words: green issued, red
// not made, purple open (made or reopened, not issued), amber edited, orange an edit asked by Production, blue accepted by Production. Grey when the line needs none (Job Card Status
// N/A) or the state couldn't be read.
const CARD_ICON = { none: ClipboardX, draft: ClipboardPen, issued: ClipboardCheck, reopened: ClipboardPen, edited: ClipboardPen, asked: MessageSquareWarning, accepted: Lock };

function cardMark(row: JobSeparation) {
  const notNeeded = /^n\/?a$/i.test(row.jc_status?.trim() ?? '') && row.job_card === 'none';
  const state = row.job_card && !notNeeded ? row.job_card : null;
  const mark = state ? JOB_CARD_STATE[state] : null;
  return { Icon: state ? CARD_ICON[state] : ClipboardList, mark, label: mark?.label ?? (notNeeded ? 'Not needed' : '') };
}

// Cards someone started and didn't issue, whichever month their line is in.
function OpenCards() {
  const { data } = useQuery<{ cards: JobCardListRow[]; total: number }>({
    queryKey: ['job-cards', 'open'], // refreshed with the rest when a card is saved
    queryFn: async () => {
      const res = await fetch('/api/job-cards?only=draft&limit=3');
      if (!res.ok) throw new Error('Failed to load open job cards');
      return res.json();
    },
  });
  if (!data?.total) return null;
  const numbers = data.cards.map((c) => listNumber(c) ?? c.job_name ?? 'No number yet');
  return (
    <Link
      href={data.total === 1 ? `/admin/job-cards/${data.cards[0].id}` : '/admin/job-cards?only=draft'}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 min-h-11 rounded-xl border border-black/[0.12] bg-white px-4 py-2 hover:bg-black/[0.03] transition-colors"
    >
      <StateChip dot={JOB_CARD_STATE.draft.color} label={data.total === 1 ? '1 job card is open, not issued' : `${data.total} job cards are open, not issued`} />
      <span className="min-w-0 font-mono text-[13px] text-brand-muted [overflow-wrap:anywhere]">
        {numbers.join(', ')}{data.total > numbers.length && ` and ${data.total - numbers.length} more`}
      </span>
      <span className="ml-auto text-[13px] font-semibold text-brand-primary underline underline-offset-2">{data.total === 1 ? 'Open card' : 'Show them'}</span>
    </Link>
  );
}

// A row's actions behind one button, shown to its left on hover, on a tap or
// on keyboard focus. The button keeps the job card's state in view. Beside the
// button, never over it, so a tap can't land on an action; `has`, not
// focus-within, so it closes after a click. Not `invisible`: Tab must reach the
// actions.
function RowActions({ row, children }: { row: JobSeparation; children: React.ReactNode }) {
  const { Icon, mark, label } = cardMark(row);
  return (
    <div className="group relative inline-flex">
      <button
        type="button"
        aria-label={`Actions for ${row.sr_no ?? row.party}${label ? `, job card: ${label}` : ''}`}
        style={mark ? { color: mark.color, borderColor: `${mark.color}66` } : undefined}
        className="inline-flex items-center justify-center gap-1 min-h-11 px-2 rounded-lg border border-black/[0.12] text-[var(--glass-muted)] hover:bg-black/[0.04] transition-colors"
      >
        <Icon className="w-4 h-4" aria-hidden="true" />
        {isOpenCard(row.job_card) && mark
          ? <span className="text-xs font-semibold">Open</span>
          : <MoreHorizontal className="w-4 h-4 text-[var(--glass-muted)]" aria-hidden="true" />}
      </button>
      <div className="pointer-events-none absolute right-full top-1/2 z-[5] -translate-y-1/2 pr-1.5 opacity-0 transition-opacity duration-100 motion-reduce:transition-none group-hover:pointer-events-auto group-hover:opacity-100 group-has-[:focus-visible]:pointer-events-auto group-has-[:focus-visible]:opacity-100">
        <div className="flex items-center gap-1.5 rounded-xl border border-black/[0.12] bg-white p-1 shadow-md">{children}</div>
      </div>
    </div>
  );
}

// Per-row links never prefetch (prefetch={false}, here and in every list):
// Next prefetches each link that scrolls into view, and for a dynamic page that
// is a server render, so a 100-row list cost up to 100 job-card renders per view
// (~19,000 a fortnight, Vercel 2026-12). A click still loads the page as usual.
function JobCardLink({ row, withText }: { row: JobSeparation; withText?: boolean }) {
  const { Icon, mark, label } = cardMark(row);
  return (
    <Link
      href={`/admin/job-separation/${row.id}/job-card`} prefetch={false}
      aria-label={`Job card for ${row.sr_no ?? row.party}${label ? `: ${label}` : ''}`}
      title={label ? `Job Card: ${label}` : 'Job Card'}
      style={mark ? { color: mark.color, borderColor: `${mark.color}66` } : undefined}
      className={cn(
        'inline-flex items-center justify-center gap-1.5 min-h-11 rounded-lg border border-black/[0.12]',
        'text-xs font-medium text-[var(--glass-muted)] hover:bg-black/[0.04] transition-colors',
        withText ? 'px-3' : 'min-w-11',
      )}
    >
      <Icon className="w-4 h-4" aria-hidden="true" />
      {withText && <>Job Card{label && ` · ${label}`}</>}
    </Link>
  );
}

export default function JobSeparationManager({ canManage, canDelete = false, canDeleteTodo = false, canMakeCards, canManageTodo, canUseMeterCalculator, canSeeTotal, canSeePrices, canSeeDispatched, canDispatch, dept }: Props) {
  // Viewer: no Order Value column, and Qty / Rate shows the qty alone.
  const columns = (canSeeDispatched ? JOB_SEPARATION_COLUMNS : WITHOUT_DISPATCHED)
    .filter((c) => canSeePrices || c !== 'Order Value');
  const exportColumns = JOB_SEPARATION_EXPORT_COLUMNS.filter((c) =>
    (canSeeDispatched || c.header !== 'Dispatched') && (canSeePrices || (c.header !== 'Rate' && c.header !== 'Order Value')));
  const header = (col: string) => (col === 'Qty / Rate' && !canSeePrices ? 'Qty' : col);
  const [search,      setSearch]      = useState('');
  const [searchField, setSearchField] = useState('all');
  // The Party box: this party's jobs, ANDed with the search box.
  const [party,       setParty]       = useState('');
  const [range,       setRange]       = useState<DateRangeOption>('month');
  // Unit filter: '' is every unit; '1' / '2' include the shared '1&2' lines.
  const [unit,        setUnit]        = useState<'' | '1' | '2'>('');
  // Opened with ?q= (the jobs table's "Look in Job Separation", Ctrl K): pre-fill
  // the search over all dates — the line looked for may be older than this month.
  useUrlSearch(setSearch, () => setRange('all'));
  // Default: Sr. No., newest first (PO month, then sequence; see SORT_FIELD_KIND).
  const [sortField,   setSortField]   = useState<SortField>('sr_no');
  const [sortDir,     setSortDir]     = useState<SortDir>('desc');

  // Click a header to sort by it; click the same one again to flip direction —
  // replaces the old field-dropdown + direction-button pair.
  const handleSort = (field: SortField) => {
    if (field === sortField) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };
  const [adding,      setAdding]      = useState(false);
  const [editing,     setEditing]     = useState<JobSeparation | null>(null);
  // Set when "Duplicate" is used instead of "Add row" — seeds the add form
  // with this row's PO header only, party / PO no / PO date (a fresh POST,
  // not a PATCH to this row). The modal decides what carries over.
  const [duplicateSource, setDuplicateSource] = useState<JobSeparation | null>(null);
  // Set when "Add Job" is used on a row — opens AddJobForm prefilled,
  // submitting to that row's create-job endpoint instead of a fresh POST.
  const [addingJobFrom, setAddingJobFrom] = useState<JobSeparation | null>(null);
  // The row a Cancel Job prompt is open for — cancelling always asks for a
  // reason, never a bare confirm, since it can't be undone afterward.
  const [cancellingRow, setCancellingRow] = useState<JobSeparation | null>(null);
  // Recording a dispatch: ask the labels, then show any warnings before saving.
  const [dispatchingRow, setDispatchingRow] = useState<JobSeparation | null>(null);
  const [dispatchWarn,   setDispatchWarn]   = useState<{ row: JobSeparation; qty: number; warnings: string[] } | null>(null);
  const [busyId,        setBusyId]        = useState<string | null>(null);
  const [managingParties, setManagingParties] = useState(false);
  const [limit,       setLimit]       = useState(PAGE_SIZE);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hideMoney,   setHideMoney]   = useState(false);
  useEffect(() => {
    try { setHideMoney(window.localStorage.getItem(HIDE_MONEY_KEY) === '1'); } catch { /* shown */ }
  }, []);
  function toggleHideMoney() {
    const next = !hideMoney;
    setHideMoney(next);
    try { window.localStorage.setItem(HIDE_MONEY_KEY, next ? '1' : '0'); } catch { /* this visit only */ }
  }
  const money = (value: number | null) => (hideMoney ? MASK : formatMoney(value));

  const queryClient = useQueryClient();
  const isDesk = useIsDesk();

  // Debounced only while typing — range/field changes apply immediately.
  const debouncedSearch = useDebouncedSearch(search);
  const debouncedParty = useDebouncedSearch(party.trim());

  // A new search/field/range starts back at page one — the limit a previous
  // "Load more" click reached doesn't carry over to an unrelated query.
  useEffect(() => {
    setLimit(PAGE_SIZE);
  }, [debouncedSearch, searchField, debouncedParty, range, unit, sortField, sortDir]);

  // "Load more" just grows `limit` and re-fetches the whole 0..limit range
  // (the API has no real cursor), so it's one more dimension of the query
  // key rather than a separate pagination mechanism.
  const rowsQuery = useQuery({
    // Key + fetch live in lib/listQueries so the menu can warm this up.
    ...jobSeparationListQuery({ search: debouncedSearch, field: searchField, range, party: debouncedParty, unit, limit, sort: sortField, dir: sortDir }),
    placeholderData: keepPreviousData,
  });
  // A row someone else just added shows up without a manual refresh: every
  // 30 s the page asks whether job_separations changed (a few bytes) and
  // re-downloads the list only if it did. Paused while the tab is hidden.
  useRefetchOnChange(['job_separations', 'pending_dispatch_notifications'], [['job-separations']]);
  const rows    = rowsQuery.data?.rows ?? EMPTY_ROWS;
  const hasMore = rowsQuery.data?.hasMore ?? false;
  const loading = rowsQuery.isLoading;

  useEffect(() => {
    if (!rowsQuery.isFetching) setLoadingMore(false);
  }, [rowsQuery.isFetching]);

  // Only the very first fetch this component ever makes gets a toast on
  // failure — a filter change, "Load more", or a background poll failing
  // quietly just leaves the current rows on screen, same as before.
  const firstLoadRef = useRef(true);
  useEffect(() => {
    if (rowsQuery.isError && firstLoadRef.current) {
      toast.error((rowsQuery.error as Error)?.message ?? 'Failed to load job separation rows');
    }
    if (rowsQuery.isSuccess || rowsQuery.isError) firstLoadRef.current = false;
  }, [rowsQuery.isSuccess, rowsQuery.isError, rowsQuery.error]);

  function loadMore() {
    setLoadingMore(true);
    setLimit((l) => l + PAGE_SIZE);
  }

  // Stamps the row locally so the button flips to "Job added" without a
  // refetch — the server already did the same write via the create-job
  // route's linked_job_id update.
  function handleJobAdded(row: JobSeparation, job: Job) {
    queryClient.setQueriesData<{ rows: JobSeparation[]; hasMore: boolean }>(
      { queryKey: ['job-separations'] },
      (old) => old
        ? {
            ...old,
            rows: old.rows.map((r) =>
              r.id === row.id
                ? { ...r, linked_job_id: job.id, linked_job_card_number: job.job_card_number }
                : r
            ),
          }
        : old
    );
    setAddingJobFrom(null);
  }

  const sortedRows = useMemo(
    () => sortRows(rows, sortField, sortDir),
    [rows, sortField, sortDir],
  );

  // Total of everything that matches the search and date range. Cancelled
  // rows don't count: that order isn't being produced or billed. When more
  // rows match than are loaded the server sends the full total; otherwise
  // it's summed here, so a row edited on screen updates it at once.
  const loadedOrderValue = useMemo(
    () => sortedRows.reduce(
      (sum, r) => r.cancelled_at ? sum : sum + (r.order_value ?? 0),
      0,
    ),
    [sortedRows],
  );
  const serverTotal = hasMore ? rowsQuery.data?.totalOrderValue ?? null : null;
  const totalOrderValue = serverTotal ?? loadedOrderValue;
  const totalIsPartial = hasMore && serverTotal === null;

  async function recordDispatch(row: JobSeparation, qty: number, confirm = false) {
    setBusyId(row.id);
    try {
      const res = await fetch(`/api/job-separations/${row.id}/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qty, confirm }),
      });
      const data = await res.json();
      if (res.status === 409 && Array.isArray(data.warnings)) {
        setDispatchWarn({ row, qty, warnings: data.warnings });
        return;
      }
      if (!res.ok) {
        toast.error(data.error ?? 'Failed to record the dispatch');
        return;
      }
      queryClient.setQueriesData<{ rows: JobSeparation[]; hasMore: boolean }>(
        { queryKey: ['job-separations'] },
        (old) => old
          ? { ...old, rows: old.rows.map((r) => (r.id === row.id ? { ...r, dispatched: data.dispatched } : r)) }
          : old
      );
      toast.success(`${formatQty(qty)} labels recorded as dispatched`);
    } catch {
      toast.error('Network error');
    } finally {
      setBusyId(null);
    }
  }

  // Same rule as the cancel route: say so up front instead of after the reason is typed.
  function startCancel(row: JobSeparation) {
    if (row.job_status?.trim()) {
      toast.error('Clear the Artwork Status first, then cancel. The reason goes in the cancel box.');
      return;
    }
    setCancellingRow(row);
  }

  async function cancelRow(row: JobSeparation, reason: string) {
    setBusyId(row.id);
    try {
      const res = await fetch(`/api/job-separations/${row.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'Failed to cancel row');
        return;
      }
      queryClient.setQueriesData<{ rows: JobSeparation[]; hasMore: boolean }>(
        { queryKey: ['job-separations'] },
        (old) => old
          ? { ...old, rows: old.rows.map((r) => (r.id === row.id ? (data.job_separation as JobSeparation) : r)) }
          : old
      );
      toast.success('Job separation row cancelled');
    } catch {
      toast.error('Network error');
    } finally {
      setBusyId(null);
    }
  }

  // A whole header's plain label made clickable — click to sort by it,
  // click again to flip direction. Looks exactly like the old static header
  // (same text, no permanent icon) except for the active column, which gets
  // a small arrow. Merged headers (PO No / Date, PM Code / Material, Qty /
  // Rate) keep their single combined label and sort by the one field
  // COLUMN_SORT_FIELDS picks for them — no per-field sub-buttons.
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
      {canManageTodo && <PrepressTodoPanel canDelete={canDeleteTodo} />}
      {canUseMeterCalculator && <MeterCalculatorPanel />}

      {/* Toolbar — on a phone: search; field + party; dates + unit; then the
          buttons. From sm, in the order written, wrapping rather than
          squeezing: the search keeps at least 280px (growing to fill its
          line) and every control keeps its full size, so on a half-width
          window the rest moves to a second line instead of crushing the
          search box to an icon. */}
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={range}
          onChange={(e) => setRange(e.target.value as DateRangeOption)}
          aria-label="Date range"
          title="Which rows to show and search"
          className={cn(
            'order-3 min-h-11 min-w-[120px] flex-1 basis-0 px-3 rounded-xl text-sm sm:order-none sm:min-w-0 sm:flex-none sm:basis-auto sm:shrink-0',
            'bg-[var(--field-bg)] border border-[var(--field-border)] text-[var(--glass-ink)]',
            'focus:outline-none focus:border-emerald-300/70 focus:shadow-[0_0_0_4px_rgba(124,240,190,0.22)] transition-all',
          )}
        >
          {DATE_RANGE_OPTIONS.map((r) => (
            <option key={r.value} value={r.value}>{r.label}</option>
          ))}
        </select>

        {/* One tap per unit, the current one filled. "1&2" lines are shared
            work, so they show under Unit 1 and Unit 2 alike. */}
        <div role="group" aria-label="Unit" className="order-3 flex shrink-0 rounded-xl sm:order-none border border-brand-border bg-white p-0.5">
          {([['', 'All'], ['1', 'Unit 1'], ['2', 'Unit 2']] as const).map(([value, label]) => (
            <button
              key={label}
              type="button"
              aria-pressed={unit === value}
              onClick={() => setUnit(value)}
              title={value ? `Unit ${value} lines, plus those shared by both units` : 'Every unit'}
              className={cn(
                'min-h-10 [@media(pointer:coarse)]:min-h-11 whitespace-nowrap rounded-[10px] px-2.5 sm:px-3 text-sm font-medium transition-colors',
                unit === value ? 'bg-brand-ink text-white' : 'text-brand-ink hover:bg-brand-surface-alt',
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <select
          value={searchField}
          onChange={(e) => setSearchField(e.target.value)}
          aria-label="Search field"
          title="Narrow the search to one field"
          className={cn(
            'order-2 min-h-11 min-w-0 basis-[calc(50%-4px)] px-3 rounded-xl text-sm sm:order-none sm:basis-auto sm:shrink-0',
            'bg-[var(--field-bg)] border border-[var(--field-border)] text-[var(--glass-ink)]',
            'focus:outline-none focus:border-emerald-300/70 focus:shadow-[0_0_0_4px_rgba(124,240,190,0.22)] transition-all',
          )}
        >
          {JOB_SEPARATION_SEARCH_FIELDS.map((f) => (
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
            placeholder={JOB_SEPARATION_SEARCH_FIELDS.find((f) => f.value === searchField)?.placeholder}
            aria-label="Search job separation"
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

        <div className="relative order-2 min-w-0 basis-[calc(50%-4px)] sm:order-none sm:basis-auto sm:w-56 sm:shrink-0" title="Only this party's jobs — works together with the search box">
          <PartySuggestInput
            value={party}
            onChange={setParty}
            ariaLabel="Filter by party"
            placeholder="Party"
            className={cn(
              'w-full min-h-11 px-3 pr-11 rounded-xl text-sm',
              'bg-[var(--field-bg)] border border-[var(--field-border)] text-[var(--glass-ink)]',
              'placeholder:text-[var(--glass-muted)] focus:outline-none',
              'focus:border-emerald-300/70 focus:shadow-[0_0_0_4px_rgba(124,240,190,0.22)] transition-all',
            )}
          />
          <SearchClearButton value={party} onClear={() => setParty('')} />
        </div>

        {canSeePrices && <button
          type="button"
          onClick={toggleHideMoney}
          aria-pressed={hideMoney}
          aria-label={hideMoney ? 'Show rates and order values' : 'Hide rates and order values'}
          title={hideMoney ? 'Show rates and order values' : 'Hide rates and order values (for screenshots)'}
          className={cn(
            'order-4 inline-flex items-center justify-center min-h-11 min-w-11 rounded-xl shrink-0 sm:order-none',
            'border border-[var(--glass-border)] text-[var(--glass-muted)]',
            'hover:bg-black/[0.04] hover:text-[var(--glass-ink)] transition-colors',
            hideMoney && 'text-[var(--glass-ink)] bg-black/[0.04]',
          )}
        >
          {hideMoney ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
        </button>}

        <div className="order-4 sm:order-none"><CsvExportButton rows={sortedRows} columns={exportColumns} filename="job-separation" /></div>

        {canManage && (
          <button
            onClick={() => setManagingParties(true)}
            title="Manage parties"
            className={cn(
              'relative order-4 inline-flex items-center justify-center gap-1.5 min-h-11 min-w-11 px-3 rounded-xl shrink-0 sm:order-none',
              'text-sm font-medium border border-[var(--glass-border)] text-[var(--glass-muted)]',
              'hover:bg-black/[0.04] hover:text-[var(--glass-ink)] transition-colors',
            )}
          >
            <Users className="w-4 h-4" aria-hidden="true" />
            <span className="max-sm:sr-only">Parties</span>
          </button>
        )}

        {canManage && (
          <Button intent="primary" icon={Plus} onClick={() => { setDuplicateSource(null); setAdding(true); }} className="order-4 max-sm:ml-auto sm:order-none">
              Add row
          </Button>
        )}
      </div>

      {canMakeCards && <OpenCards />}

      {!loading && sortedRows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <p className="text-sm text-[var(--glass-muted)]">
            <strong className="text-[var(--glass-ink)]">{sortedRows.length}</strong>
            {hasMore && '+'}
            {' '}{sortedRows.length === 1 ? 'row' : 'rows'}
            {(search || party) && ' matching your search'}
            {range !== 'all' && (
              <>{' '}in {DATE_RANGE_OPTIONS.find((r) => r.value === range)?.label.toLowerCase()}</>
            )}
            {hasMore && (
              <>{' '}— more match below; sort and CSV export cover only what&rsquo;s loaded, use &ldquo;Load more&rdquo; or narrow the search to reach the rest</>
            )}
          </p>

          {canSeeTotal && (
            <p
              className="text-sm font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1"
              title={totalIsPartial ? 'Totals only what’s loaded — narrow the search or "Load more" to cover the rest' : 'Total order value of every row matching the search and date range, excluding cancelled rows'}
            >
              Total order value: ₹{money(totalOrderValue)}
              {totalIsPartial && <span className="text-emerald-700">*</span>}
            </p>
          )}
        </div>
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
              <table className="w-full border-collapse text-sm [&_td]:px-2 [&_th]:px-2">
                <thead>
                  <tr>
                    {columns.map((col) => (
                      <th key={col} scope="col" className={cn(
                        'sticky top-0 z-10 px-3 py-1.5 text-left text-[11px] font-semibold text-[var(--glass-muted)]',
                        'uppercase tracking-[0.06em] whitespace-nowrap bg-[var(--glass-bg-strong)] backdrop-blur-[14px]',
                        'border-b border-white/12',
                        col === 'Actions' && 'text-right',
                        // Sr No is the team's floor reference number — keep it pinned to the
                        // left edge through both scroll axes so it's always visible. z-20
                        // (above the plain top-sticky headers at z-10) so it stays on top at
                        // the corner where both stickies overlap.
                        col === 'Sr No' && 'left-0 z-20 border-r border-white/12',
                        // The header label's own nowrap width was the real floor keeping
                        // this column from shrinking — a td-only width doesn't constrain a
                        // table column if its header cell is wider. Match the body cell's
                        // width here too, and let the label wrap instead of forcing nowrap.
                        // min-w-0 overrides the table's default per-column floor, which
                        // Chrome derives from the longest unbreakable "word" in any row's
                        // material name and otherwise ignores the explicit width above.
                        col === 'PM Code / Material' && 'w-[200px] min-w-0 whitespace-normal',
                        // Two-word labels over short values wrap, so the table fits a
                        // 1366 px screen without a sideways scroll.
                        ['Qty / Rate', 'Artwork Status', 'Order Value', 'Job Card Status', 'AW SENT to U1'].includes(col) && 'whitespace-normal',
                        // A thin vertical rule between every column but the last —
                        // Sr No already gets its own (slightly stronger) divider from
                        // the sticky styling above, so it's excluded here to avoid a
                        // doubled-up border.
                        col !== 'Actions' && col !== 'Sr No' && 'border-r border-white/8',
                      )}>
                        {header(col)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <SkeletonRows rows={5} cols={columns.length} />
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : sortedRows.length === 0 ? (
        <EmptyState hasSearch={Boolean(search || party)} range={range} />
      ) : (
        <>
          {/* Phone: card list */}
          {!isDesk && <ul className="space-y-3">
            {sortedRows.map((row) => {
              const isRepeat = (row.aw_send_to ?? '').trim().toUpperCase() === 'REPEAT';
              const isCancelled = Boolean(row.cancelled_at);
              return (
                <li key={row.id} className={cn('glass rounded-xl p-4', isCancelled && 'border border-red-300/40')}>
                  <div className="flex flex-col sm:flex-row sm:items-start gap-4">
                    <div className={cn('min-w-0 flex-1', isCancelled && 'text-red-600 line-through decoration-red-400')}>
                      {/* Identity: sr. no, unit, JC status, and an AW-repeat flag */}
                      <div className="flex flex-wrap items-center gap-2">
                        {row.sr_no && (
                          <span className="font-mono text-xs font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                            {row.sr_no}
                          </span>
                        )}
                        {row.unit && (
                          <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                            Unit {row.unit}
                          </span>
                        )}
                        {row.jc_status && (
                          <span className={cn(
                            'text-[11px] font-medium px-1.5 py-0.5 rounded border',
                            row.jc_status.trim().toUpperCase() === 'DONE'
                              ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                              : 'bg-amber-100 text-amber-800 border-amber-200',
                          )}>
                            JC {row.jc_status}
                          </span>
                        )}
                        {isRepeat && (
                          <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-red-100 text-red-700 border border-red-200">
                            AW REPEAT
                          </span>
                        )}
                        {isCancelled && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-1.5 py-0.5 rounded bg-red-600 text-white no-underline">
                            <Ban className="w-3 h-3" aria-hidden="true" />
                            CANCELLED
                          </span>
                        )}
                      </div>

                      <p className="text-sm font-semibold text-[var(--glass-ink)] mt-1.5 break-words">
                        {row.party}
                      </p>
                      {row.material_name && (
                        <p className="text-xs text-[var(--glass-muted)] mt-0.5 break-words">
                          {row.material_name}
                        </p>
                      )}
                      {isCancelled && (
                        <p className="text-xs font-medium text-red-600 no-underline mt-1 break-words">
                          Reason: {row.cancel_reason}
                          {row.cancelled_by && <> — cancelled by {row.cancelled_by}</>}
                        </p>
                      )}

                      {/* Specs: one labeled cell per field, aligned in a grid instead
                          of a wrapping inline list — each value gets its own space. */}
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-6 gap-y-3 mt-3 pt-3 border-t border-black/[0.06]">
                        <SpecField label="PO No" value={row.po_no} mono wrapIfLong />
                        <SpecField label="PO Date" value={formatNumericDate(row.po_date)} mono />
                        <SpecField label="PM Code" value={row.pm_code} mono />
                        <SpecField label="Quantity" value={row.quantity !== null ? formatQty(row.quantity) : null} mono />
                        {canSeeDispatched && <SpecField label="Dispatched" value={row.dispatched ? formatQty(row.dispatched) : null} mono />}
                        {canSeePrices && <SpecField label="Rate" value={money(row.rate)} mono />}
                        <SpecField label="Artwork Status" value={row.job_status} />
                        {canSeePrices && <SpecField label="Order Value" value={money(row.order_value)} mono />}
                        <SpecField label="Added" value={formatNumericDate(row.created_at)} mono />
                      </div>
                    </div>

                    {!isCancelled && (
                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        <JobCardLink row={row} withText />
                        {canDispatch && (
                          <button
                            onClick={() => setDispatchingRow(row)}
                            disabled={busyId === row.id}
                            aria-label={`Record labels dispatched for ${row.sr_no ?? row.party}`}
                            className={cn(
                              'inline-flex items-center justify-center gap-1.5 min-h-11 px-3 rounded-lg disabled:opacity-50',
                              'text-xs font-medium border border-black/[0.12] text-[var(--glass-muted)]',
                              'hover:bg-black/[0.04] hover:text-[var(--glass-ink)] transition-colors',
                            )}
                          >
                            <Plus className="w-4 h-4" aria-hidden="true" />
                            Dispatched
                          </button>
                        )}
                        {canManage && <>
                        <button
                          onClick={() => setEditing(row)}
                          aria-label={`Edit job separation row for ${row.party}`}
                          className={cn(
                            'inline-flex items-center justify-center gap-1.5 min-h-11 px-3 rounded-lg',
                            'text-xs font-medium border border-black/[0.12] text-[var(--glass-muted)]',
                            'hover:bg-black/[0.04] hover:text-[var(--glass-ink)] transition-colors',
                          )}
                        >
                          <Pencil className="w-4 h-4" aria-hidden="true" />
                          Edit
                        </button>

                        {dept && (row.linked_job_id ? (
                          <Link
                            href={`/admin/jobs/${row.linked_job_id}`} prefetch={false}
                            className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-lg text-xs font-medium bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 transition-colors whitespace-nowrap"
                            title="Open this Job"
                          >
                            <FilePlus2 className="w-4 h-4" aria-hidden="true" />
                            Job {formatJobCardNumber(row.linked_job_card_number) || 'added'}
                          </Link>
                        ) : (
                          <button
                            onClick={() => setAddingJobFrom(row)}
                            aria-label={`Add a Job from the job separation row for ${row.party}`}
                            className={cn(
                              'inline-flex items-center justify-center gap-1.5 min-h-11 px-3 rounded-lg',
                              'text-xs font-medium border border-black/[0.12] text-[var(--glass-muted)]',
                              'hover:bg-black/[0.04] hover:text-[var(--glass-ink)] transition-colors',
                            )}
                          >
                            <FilePlus2 className="w-4 h-4" aria-hidden="true" />
                            Add Job
                          </button>
                        ))}

                        {canDelete && (<button
                          onClick={() => startCancel(row)}
                          disabled={busyId === row.id}
                          aria-label={`Cancel the job separation row for ${row.party}`}
                          className={cn(
                            'inline-flex items-center justify-center gap-1.5 min-h-11 px-3 rounded-lg',
                            'text-xs font-medium border transition-colors disabled:opacity-50 whitespace-nowrap',
                            'border-red-200 bg-red-50 text-red-700 hover:bg-red-100',
                          )}
                        >
                          <Ban className="w-4 h-4" aria-hidden="true" />
                          {busyId === row.id ? 'Cancelling…' : 'Cancel Job'}
                        </button>)}
                        </>}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>}

          {/* Desk: table with a fixed header, scrolling through the rows —
              the spreadsheet reading this worksheet was modeled on. */}
          {isDesk && <div className="rounded-xl glass overflow-hidden">
            <div className="table-scroll-wrapper max-h-[70vh] overflow-y-auto">
              <table className="w-full border-collapse text-sm [&_td]:px-2 [&_th]:px-2">
                <thead>
                  <tr>
                    {columns.map((col) => (
                      <th key={col} scope="col" className={cn(
                        'sticky top-0 z-10 px-3 py-1.5 text-left text-[11px] font-semibold text-[var(--glass-muted)]',
                        'uppercase tracking-[0.06em] whitespace-nowrap bg-[var(--glass-bg-strong)] backdrop-blur-[14px]',
                        'border-b border-white/12',
                        col === 'Actions' && 'text-right',
                        // Sr No is the team's floor reference number — keep it pinned to the
                        // left edge through both scroll axes so it's always visible. z-20
                        // (above the plain top-sticky headers at z-10) so it stays on top at
                        // the corner where both stickies overlap.
                        col === 'Sr No' && 'left-0 z-20 border-r border-white/12',
                        // The header label's own nowrap width was the real floor keeping
                        // this column from shrinking — a td-only width doesn't constrain a
                        // table column if its header cell is wider. Match the body cell's
                        // width here too, and let the label wrap instead of forcing nowrap.
                        // min-w-0 overrides the table's default per-column floor, which
                        // Chrome derives from the longest unbreakable "word" in any row's
                        // material name and otherwise ignores the explicit width above.
                        col === 'PM Code / Material' && 'w-[200px] min-w-0 whitespace-normal',
                        // Two-word labels over short values wrap, so the table fits a
                        // 1366 px screen without a sideways scroll.
                        ['Qty / Rate', 'Artwork Status', 'Order Value', 'Job Card Status', 'AW SENT to U1'].includes(col) && 'whitespace-normal',
                        // A thin vertical rule between every column but the last —
                        // Sr No already gets its own (slightly stronger) divider from
                        // the sticky styling above, so it's excluded here to avoid a
                        // doubled-up border.
                        col !== 'Actions' && col !== 'Sr No' && 'border-r border-white/8',
                      )}>
                        {COLUMN_SORT_FIELDS[col] ? sortLabel(header(col), COLUMN_SORT_FIELDS[col]!) : col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sortedRows.map((row, i) => {
                    const isRepeat = (row.aw_send_to ?? '').trim().toUpperCase() === 'REPEAT';
                    const isCancelled = Boolean(row.cancelled_at);
                    return (
                      <tr
                        key={row.id}
                        className={cn(
                          'border-b border-white/8 transition-colors',
                          i % 2 === 1 && 'bg-[var(--glass-bg)]',
                          isCancelled
                            ? 'text-red-600 line-through decoration-red-400'
                            : 'hover:bg-black/[0.03]',
                        )}
                      >
                        <td className="sticky left-0 z-10 px-3 py-1.5 whitespace-nowrap bg-[var(--glass-bg-strong)] backdrop-blur-[14px] border-r border-white/8">
                          {canManage && !isCancelled ? (
                            <button
                              type="button"
                              onClick={() => setEditing(row)}
                              aria-label={`Open details for ${row.party}`}
                              title="Open details"
                              className="font-mono text-[13px] font-bold tracking-wide text-[var(--glass-ink)] underline decoration-dotted decoration-[var(--glass-muted)] underline-offset-2 hover:text-emerald-700 hover:decoration-emerald-700 transition-colors"
                            >
                              {row.sr_no || '—'}
                            </button>
                          ) : (
                            <span className={cn('font-mono text-[13px] font-bold tracking-wide', !isCancelled && 'text-[var(--glass-ink)]')}>{row.sr_no || '—'}</span>
                          )}
                        </td>
                        <td className={cn('px-3 py-1.5 font-semibold whitespace-normal break-words min-w-[110px] border-r border-white/8', !isCancelled && 'text-[var(--glass-ink)]')}>
                          {row.party}
                          {isCancelled && (
                            <p className="text-[11px] font-medium no-underline mt-0.5">
                              CANCELLED — {row.cancel_reason}
                              {row.cancelled_by && <> (by {row.cancelled_by})</>}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-1.5 max-w-[140px] whitespace-nowrap align-top border-r border-white/8">
                          <p className={cn(
                            'font-mono text-[13px] font-bold tracking-wide',
                            !isCancelled && 'text-[var(--glass-ink)]',
                            // Long PO numbers would otherwise stretch the column indefinitely —
                            // wrap them instead once they pass a normal PO's length.
                            (row.po_no?.length ?? 0) > 12 && 'whitespace-normal break-all',
                          )}>{row.po_no || '—'}</p>
                          <p className={cn('text-xs mt-0.5', !isCancelled && 'text-[var(--glass-muted)]')}>{formatNumericDate(row.po_date) || '—'}</p>
                        </td>
                        <td className="px-3 py-1.5 w-[200px] min-w-0 whitespace-normal align-top border-r border-white/8">
                          <p className={cn('font-mono text-[13px] font-bold tracking-wide', !isCancelled && 'text-[var(--glass-ink)]')}>{row.pm_code || '—'}</p>
                          <p className={cn('text-xs mt-0.5 break-words', !isCancelled && 'text-[var(--glass-muted)]')}>{row.material_name || '—'}</p>
                        </td>
                        <td className="px-3 py-1.5 whitespace-nowrap align-top border-r border-white/8">
                          <p className={cn('font-mono text-[13px] font-bold tracking-wide', !isCancelled && 'text-[var(--glass-ink)]')}>{row.quantity !== null ? formatQty(row.quantity) : '—'}</p>
                          {canSeePrices && <p className={cn('font-mono text-xs mt-0.5', !isCancelled && 'text-[var(--glass-muted)]')}>@ {money(row.rate) ?? '—'}</p>}
                        </td>
                        {canSeeDispatched && <td className="px-3 py-1.5 whitespace-nowrap align-top border-r border-white/8">
                          <div className="flex items-start justify-between gap-1.5">
                            <div><DispatchedFigure row={row} /></div>
                            {canDispatch && !isCancelled && (
                              <button
                                onClick={() => setDispatchingRow(row)}
                                disabled={busyId === row.id}
                                aria-label={`Record labels dispatched for ${row.sr_no ?? row.party}`}
                                title="Record a dispatch"
                                className={cn(
                                  'inline-flex items-center justify-center min-h-11 min-w-11 -my-1.5 rounded-lg disabled:opacity-50',
                                  'text-[var(--glass-muted)] hover:bg-black/[0.04] hover:text-[var(--glass-ink)] transition-colors',
                                )}
                              >
                                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </td>}
                        <td className="px-3 py-1.5 whitespace-nowrap border-r border-white/8">{row.unit || '—'}</td>
                        <td className="px-3 py-1.5 whitespace-normal break-words min-w-[90px] border-r border-white/8">
                          {row.job_status ? (
                            <span className="inline-block text-[11px] font-medium px-1.5 py-0.5 rounded border no-underline bg-sky-100 text-sky-800 border-sky-200">
                              {row.job_status}
                            </span>
                          ) : '—'}
                        </td>
                        {canSeePrices && <td className="px-3 py-1.5 font-mono whitespace-nowrap border-r border-white/8">{money(row.order_value) ?? '—'}</td>}
                        <td className="px-3 py-1.5 whitespace-normal break-words min-w-[90px] border-r border-white/8">
                          {row.jc_status ? (
                            <span className={cn(
                              'inline-block text-[11px] font-medium px-1.5 py-0.5 rounded border no-underline',
                              row.jc_status.trim().toUpperCase() === 'DONE'
                                ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                                : 'bg-amber-100 text-amber-800 border-amber-200',
                            )}>
                              {row.jc_status}
                            </span>
                          ) : '—'}
                        </td>
                        <td className="px-3 py-1.5 whitespace-normal break-words min-w-[90px] border-r border-white/8">
                          {isRepeat ? (
                            <span className="inline-block whitespace-nowrap text-[11px] font-medium px-1.5 py-0.5 rounded bg-red-100 text-red-700 border border-red-200 no-underline">
                              AW REPEAT
                            </span>
                          ) : (row.aw_send_to || '—')}
                        </td>
                        <td className="px-3 py-1.5 text-right whitespace-nowrap">
                          {isCancelled ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-lg bg-red-600 text-white no-underline">
                              <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                              Cancelled
                            </span>
                          ) : !canManage ? <JobCardLink row={row} /> : (
                            <RowActions row={row}>
                              <JobCardLink row={row} />
                              <button
                                onClick={() => { setEditing(null); setDuplicateSource(row); setAdding(true); }}
                                aria-label={`Duplicate the job separation row for ${row.party}`}
                                title="Duplicate"
                                className={cn(
                                  'inline-flex items-center justify-center min-h-11 min-w-11 rounded-lg',
                                  'border border-black/[0.12] text-[var(--glass-muted)]',
                                  'hover:bg-black/[0.04] hover:text-[var(--glass-ink)] transition-colors',
                                )}
                              >
                                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>

                              {dept && (row.linked_job_id ? (
                                <Link
                                  href={`/admin/jobs/${row.linked_job_id}`} prefetch={false}
                                  className="inline-flex items-center justify-center min-h-11 px-2.5 rounded-lg text-[11px] font-medium bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 transition-colors whitespace-nowrap"
                                  title="Open this Job"
                                >
                                  Job {formatJobCardNumber(row.linked_job_card_number) || 'added'}
                                </Link>
                              ) : (
                                <button
                                  onClick={() => setAddingJobFrom(row)}
                                  aria-label={`Add a Job from the job separation row for ${row.party}`}
                                  title="Add Job"
                                  className={cn(
                                    'inline-flex items-center justify-center min-h-11 min-w-11 rounded-lg',
                                    'border border-black/[0.12] text-[var(--glass-muted)]',
                                    'hover:bg-black/[0.04] hover:text-[var(--glass-ink)] transition-colors',
                                  )}
                                >
                                  <FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              ))}

                              {canDelete && (<button
                                onClick={() => startCancel(row)}
                                disabled={busyId === row.id}
                                aria-label={`Cancel the job separation row for ${row.party}`}
                                title="Cancel Job"
                                className={cn(
                                  'inline-flex items-center justify-center min-h-11 min-w-11 rounded-lg',
                                  'border border-black/[0.12] text-[var(--glass-muted)] disabled:opacity-50',
                                  'hover:bg-red-50 hover:border-red-200 hover:text-red-800 transition-colors',
                                )}
                              >
                                <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>)}
                            </RowActions>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>}

          {hasMore && (
            <div className="flex justify-center pt-1">
              <button
                onClick={loadMore}
                disabled={loadingMore}
                className={cn(
                  'inline-flex items-center justify-center gap-1.5 min-h-11 px-4 rounded-xl',
                  'text-sm font-medium border border-[var(--glass-border)] text-[var(--glass-muted)]',
                  'hover:bg-black/[0.04] hover:text-[var(--glass-ink)] transition-colors disabled:opacity-50',
                )}
              >
                {loadingMore ? 'Loading…' : `Load ${PAGE_SIZE} more rows`}
              </button>
            </div>
          )}
        </>
      )}

      {(adding || editing) && (
        <AddJobSeparationModal
          editing={editing ?? undefined}
          prefill={!editing ? duplicateSource ?? undefined : undefined}
          onClose={() => { setAdding(false); setEditing(null); setDuplicateSource(null); }}
          onSaved={(saved) => {
            setAdding(false);
            setEditing(null);
            setDuplicateSource(null);
            // The save already returned the row, so show it now rather than
            // after the whole list re-downloads (two round trips on a weak
            // connection). The refetch below still runs, in the background,
            // to reconcile filters/search and anyone else's changes.
            queryClient.setQueriesData<{ rows: JobSeparation[]; hasMore: boolean }>(
              { queryKey: ['job-separations'] },
              (old) => {
                if (!old) return old;
                return old.rows.some((r) => r.id === saved.id)
                  ? { ...old, rows: old.rows.map((r) => (r.id === saved.id ? { ...saved, dispatched: r.dispatched } : r)) }
                  : { ...old, rows: [saved, ...old.rows] };
              },
            );
            queryClient.invalidateQueries({ queryKey: ['job-separations'] });
          }}
        />
      )}

      {managingParties && (
        <ManageNamesModal title="Parties" subtitle="The master list Job Separation's Party field picks from" icon={Users}
          url="/api/parties" plural="parties" singular="party" queryKey={PARTIES_KEY} canDelete={canDelete} onClose={() => setManagingParties(false)} />
      )}

      {cancellingRow && (
        <PromptModal
          title={`Cancel job separation row ${cancellingRow.sr_no ?? ''}`.trim()}
          description="This can't be undone — the row stays visible, marked cancelled with this reason."
          label="Cancellation reason"
          kind="textarea"
          required
          confirmLabel="Cancel job"
          onCancel={() => setCancellingRow(null)}
          onConfirm={(reason) => {
            const row = cancellingRow;
            setCancellingRow(null);
            cancelRow(row, reason);
          }}
        />
      )}

      {dispatchingRow && (
        <PromptModal
          title={`Record a dispatch for ${dispatchingRow.sr_no ?? dispatchingRow.party}`}
          description={<>
            {dispatchingRow.party} · PO {dispatchingRow.po_no ?? '—'}{dispatchingRow.pm_code ? ` · PM ${dispatchingRow.pm_code}` : ''}.
            {' '}Ordered {dispatchingRow.quantity != null ? formatQty(dispatchingRow.quantity) : '—'}, dispatched so far {formatQty(dispatchingRow.dispatched ?? 0)}.
            {' '}It counts at once and shows in Dispatch History, where it can be removed.
          </>}
          label="Labels dispatched now"
          kind="number"
          min={1}
          required
          confirmLabel="Record dispatch"
          onCancel={() => setDispatchingRow(null)}
          onConfirm={(value) => {
            const row = dispatchingRow;
            setDispatchingRow(null);
            recordDispatch(row, Math.trunc(Number(value)));
          }}
        />
      )}

      {dispatchWarn && (
        <ConfirmModal
          title="Check before recording"
          message={<>{dispatchWarn.warnings.join(' ')} Record {formatQty(dispatchWarn.qty)} labels anyway?</>}
          confirmLabel="Record anyway"
          onCancel={() => setDispatchWarn(null)}
          onConfirm={() => {
            const { row, qty } = dispatchWarn;
            setDispatchWarn(null);
            recordDispatch(row, qty, true);
          }}
        />
      )}

      {addingJobFrom && dept && (
        <Exiting><div
          className="anim-fade fixed inset-0 z-50 flex items-start sm:items-center justify-center overflow-y-auto bg-black/40 p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setAddingJobFrom(null); }}
        >
          <div className="anim-rise w-full max-w-2xl my-8">
            <AddJobForm
              key={addingJobFrom.id}
              dept={dept}
              prefillData={jobPrefillFromRow(addingJobFrom)}
              sourceJobSeparationId={addingJobFrom.id}
              onSuccess={(job) => handleJobAdded(addingJobFrom, job)}
              onCancel={() => setAddingJobFrom(null)}
            />
          </div>
        </div></Exiting>
      )}
    </div>
  );
}

function SpecField({ label, value, mono, wrapIfLong }: { label: string; value?: string | null; mono?: boolean; wrapIfLong?: boolean }) {
  if (!value || value === '—') return null;
  // Most values truncate with an ellipsis to keep the grid tidy, but a long
  // PO number loses meaning if any digit is hidden — wrap it in full instead.
  const shouldWrap = wrapIfLong && value.length > 12;
  return (
    <div className="min-w-0">
      <p className="text-[10px] font-medium text-[var(--glass-muted)] uppercase tracking-wide">
        {label}
      </p>
      <p className={cn(
        'text-sm text-[var(--glass-ink)] font-semibold mt-0.5',
        mono && 'font-mono',
        shouldWrap ? 'whitespace-normal break-all' : 'truncate',
      )}>
        {value}
      </p>
    </div>
  );
}

function EmptyState({ hasSearch, range }: { hasSearch: boolean; range: DateRangeOption }) {
  const scope = range === 'all' ? '' : ` in ${DATE_RANGE_OPTIONS.find((r) => r.value === range)?.label.toLowerCase()}`;
  return (
    <div className="flex flex-col items-center justify-center text-center rounded-xl border border-black/[0.08] bg-white px-4 py-12">
      <SplitSquareHorizontal className="w-6 h-6 text-[var(--glass-muted)]" aria-hidden="true" />
      <p className="text-sm font-medium text-[var(--glass-ink)] mt-3">
        {hasSearch ? `No row matches that search${scope}.` : `No job separation rows${scope}.`}
      </p>
      <p className="text-xs text-[var(--glass-muted)] mt-1 max-w-[42ch]">
        {hasSearch
          ? 'Try the sr. no, party, PO no, PM code or material name — or widen the date range above.'
          : range === 'all'
            ? 'Prepress adds a row here as each PO is split into job entries.'
            : 'Try "All data" if you expected to see older rows here.'}
      </p>
    </div>
  );
}
