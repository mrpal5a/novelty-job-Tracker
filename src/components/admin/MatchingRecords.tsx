'use client';
// src/components/admin/MatchingRecords.tsx
// What an order line's PM code leads to, in groups: cylinders, plates, dies
// (roto, then flatbed), shade cards. Prepress ticks the ones this job uses;
// saved with the line, only those show the next time, however long after, and
// the job card fills from them (src/lib/chosenRecords.ts). A lone match can be
// ticked too: another may be added later, and the job should say which it used.
//
// Links open in a new tab, as leaving the form would drop what's typed.

import { useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { cn, formatNumericDate } from '@/lib/utils';
import type { Plate } from '@/lib/types';
import { StateChip } from '@/components/ui/StateChip';
import { type ShadeCardStatus, type MakingStatus, SHADE_CARD_STATUS_DOT, MAKING_STATUS_DOT } from '@/lib/constants/shadeCards';
import { dieListQuery, flatbedDieListQuery } from '@/lib/listQueries';
import { isPlaceholderPm, sameMaterial } from '@/lib/plateDie';
import { repeatLengthMm } from '@/lib/cylinders';
import { layoutsFor } from '@/lib/jobCard';
import { type ChosenRecords, chosenOf, chosenPlates, diesOfPlates, keepChosen, shadeKey } from '@/lib/chosenRecords';
import { dieItem, plateItem, shadeItem } from '@/lib/related';

type LinkedShade = {
  id: string; shade_card_number: string | null; product_name: string; party: string; status: ShadeCardStatus; making_status: MakingStatus;
};

const toggled = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((i) => i !== item) : [...list, item]);
const several = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export default function MatchingRecords({ pmCode, plates, chosen, onChange }: {
  pmCode: string; plates: Plate[] | null; // null while loading
  chosen: ChosenRecords | null; onChange: (chosen: ChosenRecords) => void;
}) {
  const usable = !!pmCode && !isPlaceholderPm(pmCode);
  const ready = usable && plates !== null;
  const rotoQuery    = useQuery({ ...dieListQuery(), enabled: ready && plates.length > 0 });
  const flatbedQuery = useQuery({ ...flatbedDieListQuery(), enabled: ready && plates.length > 0 });
  const shadeQuery = useQuery<{ cards: LinkedShade[] }>({
    queryKey: ['shade-card-of-pm', pmCode.toLowerCase()],
    queryFn: async () => {
      const res = await fetch(`/api/shade-cards/for-job?pm_code=${encodeURIComponent(pmCode)}`);
      if (!res.ok) throw new Error('Failed to load shade cards');
      return res.json();
    },
    enabled: ready,
    staleTime: 60_000,
  });
  // As the form opened: what was chosen before starts folded to the choice,
  // while a group being ticked now keeps every option in view.
  const before = useRef(chosenOf(chosen)).current;

  if (!usable) return null; // Required metres above already says what's needed
  if (plates === null) return <Frame><Empty>Looking for the plates, dies and shade cards…</Empty></Frame>;

  const c = chosenOf(chosen);
  const save = (patch: Partial<ChosenRecords>) => onChange({ ...c, ...patch });

  // ── Cylinders: the sizes the plates are on. Ticking a plate answers this too. ──
  const teeth = Array.from(new Set(plates.map((p) => p.cylinder).filter((t): t is number => t != null))).sort((a, b) => a - b);
  const onTicked = (list: string[]) => teeth.filter((t) => plates.some((p) => p.cylinder === t && list.includes(p.id)));
  const cylinders = c.cylinders.length ? c.cylinders : onTicked(c.plates);
  // Ticking again starts from what's still there: a record that's gone is let go.
  const here = c.plates.filter((id) => plates.some((p) => p.id === id));
  // A die that fits none of the plates now chosen isn't this job's any more.
  const choosePlates = (patch: Partial<ChosenRecords>) => {
    const fit = rotoQuery.data && flatbedQuery.data && diesOfPlates(chosenPlates(plates, { ...c, ...patch }), rotoQuery.data, flatbedQuery.data).options;
    save({ ...patch, ...(fit && { dies: c.dies.filter((id) => fit.some((o) => o.id === id)) }) });
  };
  const toggleCylinder = (t: number) => {
    const next = toggled(cylinders, t);
    // Taking a cylinder off takes its plates off with it.
    choosePlates({ cylinders: next, plates: next.includes(t) ? here : here.filter((id) => plates.find((p) => p.id === id)?.cylinder !== t) });
  };

  // ── Plates on those cylinders, the dies these can run with, the shade cards ──
  const plateOptions = keepChosen(plates, c.cylinders, (p) => p.cylinder);
  const linePlates = chosenPlates(plates, chosen);
  const { options: dies, linked } = diesOfPlates(linePlates, rotoQuery.data ?? [], flatbedQuery.data ?? []);
  // A die linked to the plate is already the answer, unless another is ticked.
  const allLinked = linePlates.length > 0 && linePlates.every((p) => p.die_id ?? p.flatbed_die_id);
  const shades = shadeQuery.data?.cards ?? [];
  const diesHere = c.dies.filter((id) => dies.some((o) => o.id === id));
  const shadesHere = c.shade_cards.filter((k) => shades.some((s) => shadeKey(s) === k));
  // Chosen once, not among the matches now. Said, or the job would look as if nobody had chosen.
  const gone = [
    [c.plates.length - here.length, 'plate'],
    [rotoQuery.data && flatbedQuery.data ? c.dies.length - diesHere.length : 0, 'die'],
    [shadeQuery.data ? c.shade_cards.length - shadesHere.length : 0, 'shade card'],
  ].filter(([n]) => n).map(([n, one]) => several(n as number, one as string)).join(', ');

  return (
    <Frame note={plates.length || shades.length ? 'Tick what this job uses, then save. The job card fills from it.' : undefined}
      warning={gone && `Chosen for this job before, but deleted or changed since: ${gone}. An issued job card still shows what was used.`}>
      {plates.length === 0 ? <Empty>No plate with PM code {pmCode}, so no cylinder or die either.</Empty> : (
        <>
          {teeth.length > 0 && (
            <Group title="Cylinders" folded={before.cylinders.length > 0 || before.plates.length > 0}
              rows={teeth.map((t) => ({
                key: String(t), ticked: cylinders.includes(t), onTick: () => toggleCylinder(t),
                title: `${t}T`, detail: `${repeatLengthMm(t)} mm round · ${several(plates.filter((p) => p.cylinder === t).length, 'plate')}`,
              }))} />
          )}
          <Group title="Plates" folded={before.plates.length > 0}
            rows={plateOptions.map((p) => ({
              key: p.id, ticked: c.plates.includes(p.id), onTick: () => choosePlates({ plates: toggled(here, p.id) }),
              title: p.location ? `Location ${p.location}` : 'No location', detail: plateDetail(p), href: plateItem(p).href,
            }))} />
          {rotoQuery.isError || flatbedQuery.isError ? <Empty title="Dies">Couldn’t load the dies.</Empty>
            : !rotoQuery.data || !flatbedQuery.data ? <Empty title="Dies">Looking for the dies…</Empty>
            : dies.length === 0 ? <Empty title="Dies">No die of this size and cylinder on record.</Empty>
            : (
              <Group title="Dies" folded={before.dies.length > 0 || allLinked} stands={allLinked ? linked : undefined}
                hint={allLinked && dies.length > 1 ? 'The die linked to the plate is used unless you tick another' : undefined}
                rows={dies.map((o) => {
                  const fits = linePlates.filter((p) => o.type === 'ROTO' && sameMaterial(p.material, o.die.material)).length > 0;
                  const row = { key: o.id, ticked: c.dies.includes(o.id), onTick: () => save({ dies: toggled(diesHere, o.id) }) };
                  if (o.type === 'FLATBED') return {
                    ...row, title: `Flatbed - ${o.die.location || 'no location'}`,
                    detail: [`${o.die.length} × ${o.die.width}`, o.die.ups && `${o.die.ups} ups`, linked.includes(o.id) ? 'Linked to the plate' : 'same size'].filter(Boolean).join(' · '),
                    href: `/admin/dies?tab=flatbed&field=size&q=${encodeURIComponent(o.die.length ?? '')}`,
                  };
                  const r = dieItem(o.die);
                  return {
                    ...row, title: `Roto - ${o.die.location || 'no location'}`, href: r.href,
                    detail: [r.detail, r.tag, linked.includes(o.id) ? 'Linked to the plate' : fits ? 'same size, cylinder and material' : 'same size and cylinder'].filter(Boolean).join(' · '),
                  };
                })} />
            )}
        </>
      )}
      {shadeQuery.isLoading ? <Empty title="Shade cards">Looking for the shade cards…</Empty>
        : shadeQuery.isError ? <Empty title="Shade cards">Couldn’t load the shade cards.</Empty>
        : shades.length === 0 ? <Empty title="Shade cards">No shade card with PM code {pmCode}.</Empty>
        : (
          <Group title="Shade cards" folded={before.shade_cards.length > 0}
            rows={shades.map((s) => {
              const r = shadeItem(s);
              return {
                key: s.id, ticked: c.shade_cards.includes(shadeKey(s)), onTick: () => save({ shade_cards: toggled(shadesHere, shadeKey(s)) }),
                title: s.shade_card_number ?? 'No number yet', detail: r.detail, href: r.href,
                chips: <>
                  <StateChip label={s.status} dot={SHADE_CARD_STATUS_DOT[s.status]} />
                  <StateChip label={s.making_status} dot={MAKING_STATUS_DOT[s.making_status]} />
                </>,
              };
            })} />
        )}
    </Frame>
  );
}

/** Enough to tell two plates of one code apart. */
function plateDetail(p: Plate): string {
  // Older plates have the two sizes either way round; shown as the job card
  // prints it when the cylinder settles it, else as saved.
  const layouts = layoutsFor(p);
  const size = layouts.length === 1 ? `${layouts[0].across} X ${layouts[0].around}` : `${p.across_size ?? '—'} × ${p.around_size ?? '—'}`;
  const inks = p.colors?.filter(Boolean).join(', ');
  return [p.item_name, size, p.cylinder && `${p.cylinder}T`, p.label_per_round && `${p.label_per_round} per round`,
    inks || (p.total_colors ? `${p.total_colors} colours` : 'colours not saved'),
    p.plate_id?.split('\n')[0].trim(), p.plate_date && formatNumericDate(p.plate_date)].filter(Boolean).join(' · ');
}

const eyebrow = 'text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--glass-muted)]';

function Frame({ note, warning, children }: { note?: string; warning?: string; children: React.ReactNode }) {
  return (
    <div>
      <span className={cn('block mb-1.5', eyebrow)}>Matching records</span>
      {note && <p className="mb-2 text-xs text-[var(--glass-muted)]">{note}</p>}
      {warning && <p role="status" className="mb-2"><StateChip label={warning} dot="#B45309" className="whitespace-normal" /></p>}
      <div className="rounded-lg border border-black/[0.08] divide-y divide-black/[0.08]">{children}</div>
    </div>
  );
}

function Empty({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <div className="px-3 py-2.5" aria-live="polite">
      {title && <p className={cn('mb-1', eyebrow)}>{title}</p>}
      <p className="text-xs text-[var(--glass-muted)]">{children}</p>
    </div>
  );
}

type Row = { key: string; title: string; detail?: string; href?: string; chips?: React.ReactNode; ticked: boolean; onTick: () => void };

/** One kind of record. `stands`: rows that count while none is ticked. */
function Group({ title, rows, folded, stands, hint }: {
  title: string; rows: Row[]; folded: boolean; stands?: string[]; hint?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState<boolean | null>(null); // null: not touched, as it starts
  const ticked = rows.filter((r) => r.ticked);
  const used = ticked.length ? ticked : rows.filter((r) => stands?.includes(r.key));
  const canFold = used.length > 0 && used.length < rows.length;
  const isFolded = canFold && !(open ?? !folded);
  const shown = isFolded ? used : rows;
  return (
    <div role="group" aria-labelledby={id}>
      <div className="flex min-h-11 items-center justify-between gap-3 bg-black/[0.02] pl-3 pr-1">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span id={id} className={eyebrow}>{title}</span>
          <span className="text-xs text-[var(--glass-muted)]" aria-live="polite">
            {ticked.length ? `${ticked.length} of ${rows.length} chosen` : hint ?? (rows.length > 1 ? `${rows.length} match, none chosen` : '1 match')}
          </span>
        </p>
        {canFold && (
          <button type="button" aria-expanded={!isFolded} onClick={() => setOpen(isFolded)}
            className="inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-lg px-2 text-xs font-semibold text-brand-primary underline-offset-2 hover:underline">
            {isFolded ? `Show all ${rows.length}` : 'Show chosen only'}
          </button>
        )}
      </div>
      <ul className="divide-y divide-black/[0.06] border-t border-black/[0.06]">
        {shown.map((r) => {
          const text = (
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-sm font-semibold font-mono text-[var(--glass-ink)]">{r.title}</span>
                {r.chips}
              </span>
              {r.detail && <span className="block text-xs text-[var(--glass-muted)] [overflow-wrap:anywhere]">{r.detail}</span>}
            </span>
          );
          return (
            <li key={r.key} className="flex min-h-11 items-stretch">
              {!isFolded ? (
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors hover:bg-black/[0.03]">
                  <input type="checkbox" checked={r.ticked} onChange={r.onTick} className="h-5 w-5 shrink-0 accent-brand-primary" />
                  {text}
                </label>
              ) : <div className="flex min-w-0 flex-1 items-start px-3 py-2.5">{text}</div>}
              {r.href && (
                <a href={r.href} target="_blank" rel="noopener" aria-label={`Open ${r.title} in a new tab`}
                  className="grid w-11 shrink-0 place-items-center text-[var(--glass-muted)] transition-colors hover:bg-black/[0.03] hover:text-[var(--glass-ink)]">
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
