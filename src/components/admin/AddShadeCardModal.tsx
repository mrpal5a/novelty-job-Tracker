'use client';
// src/components/admin/AddShadeCardModal.tsx
// Adding a shade card, correcting one, or superseding one with a revision.
//
// All three use the same field set, so they share one form and differ only in
// where it posts and what it says. Revising deliberately starts from the
// current values: a revision is nearly always a small correction to the card
// that came back from the party, not a blank re-entry.
//
// Approval status is part of the form too, so a card that comes back already
// approved can be entered in one pass. The same departments may change it
// either way, and the DB trigger records every change in the status trail.

import React, { useState, useEffect, useId, useRef } from 'react';
import { useParties } from '@/hooks/useReferenceData';
import { findParties } from '@/lib/search';
import Link from 'next/link';
import { Check, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { ModalShell } from './modals';
import { MAKING_STATUSES, SHADE_CARD_STATUSES, type ShadeCardStatus, SHADE_CARD_STATUS_DOT } from '@/lib/constants/shadeCards';
import { StateChip } from '@/components/ui/StateChip';
import type { JobSeparation, Party, ShadeCard } from '@/lib/types';
import { useListKeys } from '@/hooks/useListKeys';
import { istToday } from '@/lib/jobViews';

// Matches the shared field style used by every other modal and form in the
// admin panel (see modals/index.tsx and AddJobForm.tsx) — this form used to
// define its own, smaller variant (px-3 py-2, no backdrop-blur, no option
// styling), which made it the one form in the app with undersized fields and
// unstyled <select> options.
const inputCls = cn(
  'w-full px-3.5 py-2.5 rounded-xl text-sm bg-[var(--field-bg)] border border-[var(--field-border)]',
  'text-[var(--glass-ink)] placeholder:text-[var(--glass-muted)] backdrop-blur-md',
  'focus:outline-none focus:border-emerald-300/70 focus:bg-white/[0.14]',
  'focus:shadow-[0_0_0_4px_rgba(124,240,190,0.22)] transition-all',
  '[&>option]:bg-white [&>option]:text-[var(--glass-ink)]',
);
const labelCls = 'block text-xs font-medium text-[var(--glass-muted)] uppercase tracking-wide mb-1.5';

export type ShadeCardModalMode = 'create' | 'edit' | 'revise';

/** Existing cards that look like the one being typed, and which field found
 *  them — the callout says which, because a PM code match is near-certain
 *  while a product name match may just be a similar name. */
type DuplicateHit = {
  cards: ShadeCard[];
  /** Every match, not just the page returned — the list is capped for display. */
  total: number;
  basis: 'pm_code' | 'product_name' | 'shade_card_number';
};

/** Ask the register whether anything already matches. Reuses the list
 *  endpoint's field-scoped search (?field=&search=&match=contains, ilike '%…%', current
 *  versions only) rather than adding a second way to query the same table.
 *  Best-effort throughout: a failed check must never block card entry. */
async function lookupExisting(
  basis: DuplicateHit['basis'],
  value: string,
): Promise<DuplicateHit | null> {
  try {
    const params = new URLSearchParams({ field: basis, search: value, match: 'contains' });
    const res = await fetch(`/api/shade-cards?${params.toString()}`);
    if (!res.ok) return null;

    const data  = await res.json();
    const cards: ShadeCard[] = data.cards ?? [];
    return cards.length > 0
      ? { cards, total: data.total ?? cards.length, basis }
      : null;
  } catch {
    return null;
  }
}

type Props = {
  mode:    ShadeCardModalMode;
  /** The card being edited or revised. Absent when creating. */
  card?:   ShadeCard;
  onClose: () => void;
  onSaved: () => void;
};

const COPY: Record<ShadeCardModalMode, { title: string; blurb: string; save: string; done: string }> = {
  create: {
    title: 'Add shade card',
    blurb: 'Start with the PM code: party, product and unit fill in from Job Separation. A new card normally starts as Pending Approval.',
    save:  'Add card',
    done:  'Shade card added',
  },
  edit: {
    title: 'Edit shade card',
    blurb: 'Corrects this version in place. Use Revise instead if the party has been sent a new card.',
    save:  'Save changes',
    done:  'Shade card updated',
  },
  revise: {
    title: 'Revise shade card',
    blurb: 'Creates the next version and retires this one. The approval status carries over unless you change it; the old version stays readable in the lineage.',
    save:  'Create revision',
    done:  'Revision created',
  },
};

export default function AddShadeCardModal({ mode, card, onClose, onSaved }: Props) {
  const titleId = useId();
  const copy = COPY[mode];

  const [party,            setParty]            = useState(card?.party ?? '');
  const [productName,      setProductName]      = useState(card?.product_name ?? '');
  const [pmCode,           setPmCode]           = useState(card?.pm_code ?? '');
  const [shadeCardNumber,  setShadeCardNumber]  = useState(card?.shade_card_number ?? '');
  const [docketNumber,     setDocketNumber]     = useState(card?.docket_number ?? '');
  const [unit,             setUnit]             = useState(card?.unit ?? '');
  const [status,           setStatus]           = useState<ShadeCardStatus>(card?.status ?? 'Pending Approval');
  const [makingStatus,     setMakingStatus]     = useState(card?.making_status ?? 'Pending');
  // A new card is normally entered the day it is made.
  const [preparedDate,     setPreparedDate]     = useState(card?.prepared_date ?? (mode === 'create' ? istToday() : ''));
  const [approvalDate,     setApprovalDate]     = useState(card?.approval_date ?? '');
  const [sentToPartyDate,  setSentToPartyDate]  = useState(card?.sent_to_party_date ?? '');
  const [receivedBackDate, setReceivedBackDate] = useState(card?.received_back_date ?? '');
  const [qnapPath,         setQnapPath]         = useState(card?.qnap_path ?? '');
  const [notes,            setNotes]            = useState(card?.notes ?? '');
  const [saving,           setSaving]           = useState(false);

  // Already-made is one-way, so the control is locked rather than merely
  // ignored — the API rejects the downgrade either way, and a disabled field
  // explains that up front instead of at save time.
  const makingLocked = card?.making_status === 'Already Made';

  // Imported cards can carry a status that is no longer offered (Revision
  // Requested, Expired). Keep it in the list so opening the form doesn't
  // silently swap it for the first option; the API leaves it untouched.
  const statusOptions = SHADE_CARD_STATUSES.includes(status)
    ? SHADE_CARD_STATUSES
    : [status, ...SHADE_CARD_STATUSES];

  // ── Party typeahead ─────────────────────────────────────────
  // Suggests from the same master list Job Separation uses, so a party is
  // picked rather than typed. Unlike Job Separation, a name off the list is
  // still accepted: most imported cards carry party spellings that predate
  // the master list, QC can't add parties, and editing an old card must not
  // force its party to change. Picking from the list keeps new cards'
  // spelling consistent for the party + PM code job match.
  const [partySuggestions,     setPartySuggestions]     = useState<Party[]>([]);
  const [showPartySuggestions, setShowPartySuggestions] = useState(false);
  // The name last picked from the list (or the card's saved party), so the
  // effect below doesn't re-open the list for a name that is already chosen.
  // A value comparison rather than a one-shot flag: dev StrictMode runs the
  // effect twice on mount, which would consume a flag and open the list.
  const chosenParty = useRef(card?.party ?? '');
  const parties = useParties().data;

  useEffect(() => {
    const q = party.trim();
    if (q && party === chosenParty.current) {
      setShowPartySuggestions(false);
      return;
    }
    if (!q) {
      setPartySuggestions([]);
      setShowPartySuggestions(false);
      return;
    }
    // The list is cached in the browser, so suggestions follow each key.
    // Still loading: this runs again when it arrives.
    if (!parties) return;
    setPartySuggestions(findParties(parties, q));
    setShowPartySuggestions(true);
  }, [party, parties]);

  function selectParty(p: Party) {
    chosenParty.current = p.name;
    setParty(p.name);
    setShowPartySuggestions(false);
  }

  // ↓ / ↑ / Enter / Escape on the party field (Escape closes the list, not the modal).
  const partyKeys = useListKeys({
    items: partySuggestions, open: showPartySuggestions,
    onPick: selectParty, onClose: () => setShowPartySuggestions(false),
  });

  // Exact (case-insensitive) match against what the last lookup returned —
  // drives the quiet "not on the party list" hint.
  const partyOnList = partySuggestions.some(
    (p) => p.name.toLowerCase() === party.trim().toLowerCase(),
  );

  // ── PM code → Job Separation ────────────────────────────────
  // A new card is entered by PM code first: the worksheet already holds the
  // party, material and unit for it, so those fill in rather than being retyped.
  // Create only, and only into a field that is empty or still holds the last
  // fill: a party, product or unit entered by hand is never overwritten.
  const [jobMatch, setJobMatch] = useState<JobSeparation | 'none' | null>(null);
  const lastFill = useRef({ party: '', product: '', unit: '' });

  useEffect(() => {
    if (mode !== 'create') return;
    const code = pmCode.trim();
    if (code.length < 3) {
      setJobMatch(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ field: 'pm_code', search: code, range: 'all', limit: '20' });
        const res = await fetch(`/api/job-separations?${params.toString()}`);
        if (!res.ok) return;
        const rows: JobSeparation[] = (await res.json()).job_separations ?? [];
        if (cancelled) return;

        // The search is a substring match, newest first: take the newest row
        // whose code is exactly this one ("PM-45" must not fill from
        // "PM-450"), preferring one that wasn't cancelled.
        const exact = rows.filter((r) => r.pm_code?.trim().toLowerCase() === code.toLowerCase());
        const row = exact.find((r) => !r.cancelled_at) ?? exact[0];
        if (!row) {
          setJobMatch('none');
          return;
        }
        setJobMatch(row);

        // Captured first: the updaters below run later, after lastFill moves on.
        const prev    = lastFill.current;
        const product = row.material_name ?? '';
        const rowUnit = row.unit ?? '';
        lastFill.current = { party: row.party, product, unit: rowUnit };
        chosenParty.current = row.party; // a filled party mustn't pop the suggestion list
        setParty((p) => (!p.trim() || p === prev.party ? row.party : p));
        setProductName((p) => (!p.trim() || p === prev.product ? product : p));
        setUnit((u) => (!u || u === prev.unit ? rowUnit : u));
      } catch {
        // Best-effort — all three can still be entered by hand.
      }
    }, 350);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [pmCode, mode]);

  // ── Duplicate check ─────────────────────────────────────────
  // 3,000+ cards came across in the import and the same product gets re-carded
  // for the same party more than once, so a card that already exists is easy
  // to add a second time. This surfaces the existing ones while the card is
  // being typed rather than after it is saved.
  const [dupes, setDupes] = useState<DuplicateHit | null>(null);

  useEffect(() => {
    // Create only. Edit and revise both start from an existing card, so every
    // lookup would match that card itself — noise, not a warning.
    if (mode !== 'create') return;

    const code = pmCode.trim();
    const name = productName.trim();
    if (code.length < 3 && name.length < 4) {
      setDupes(null);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      // Same two-pass precedence as /api/shade-cards/for-job: pm_code is the
      // reliable identifier, product name the looser fallback for the ~19% of
      // cards that carry no PM code.
      const hit =
        (code.length >= 3 ? await lookupExisting('pm_code', code) : null) ??
        (name.length >= 4 ? await lookupExisting('product_name', name) : null);

      if (!cancelled) setDupes(hit);
    }, 350);

    return () => { cancelled = true; clearTimeout(timer); };
  }, [pmCode, productName, mode]);

  // ── Shade card # is one card's own ──────────────────────────
  // Every mode: a number typed on an edit or a revision can clash too. Only
  // current versions count (a revision keeps its card's number), and never
  // the card being edited or revised itself.
  const [numberTaken, setNumberTaken] = useState<DuplicateHit | null>(null);

  useEffect(() => {
    const n = shadeCardNumber.trim();
    if (!n) {
      setNumberTaken(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const hit = await lookupExisting('shade_card_number', n);
      // Digits are matched exactly by the API; anything else is a contains
      // search, so keep only the exact number.
      const cards = (hit?.cards ?? []).filter((c) =>
        c.id !== card?.id && c.shade_card_number?.trim().toUpperCase() === n.toUpperCase());
      if (!cancelled) setNumberTaken(cards.length ? { cards, total: cards.length, basis: 'shade_card_number' } : null);
    }, 350);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [shadeCardNumber, card?.id]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    if (!party.trim()) {
      toast.error('Enter the party this shade card is for');
      return;
    }
    if (!productName.trim()) {
      toast.error('Enter the product name');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        action:             'fields',
        party:              party.trim(),
        product_name:       productName.trim(),
        pm_code:            pmCode.trim(),
        shade_card_number:  shadeCardNumber.trim(),
        docket_number:      docketNumber.trim(),
        unit,
        status,
        making_status:      makingStatus,
        prepared_date:      preparedDate,
        approval_date:      approvalDate,
        sent_to_party_date: sentToPartyDate,
        received_back_date: receivedBackDate,
        qnap_path:          qnapPath.trim(),
        notes:              notes.trim(),
      };

      // create -> POST the collection; edit -> PATCH the card;
      // revise -> POST the card, which supersedes it.
      const [url, method] =
        mode === 'create' ? ['/api/shade-cards', 'POST'] :
        mode === 'edit'   ? [`/api/shade-cards/${card!.id}`, 'PATCH'] :
                            [`/api/shade-cards/${card!.id}`, 'POST'];

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();

      if (!res.ok && res.status !== 207) {
        toast.error(data.error ?? 'Failed to save shade card');
        return;
      }
      // 207: the revision saved but the old version could not be retired.
      // Surface that instead of a plain success — the list will show both.
      if (data.warning) toast(data.warning, { icon: '⚠️', duration: 8000 });
      else toast.success(copy.done);

      onSaved();
    } catch {
      toast.error('Network error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalShell titleId={titleId} onClose={saving ? undefined : onClose}>
      {/* Header and footer are sticky within .modal-panel's own scroll
          container (see ModalShell) so the primary action stays reachable
          without hunting for it once the form scrolls — this is the longest
          form in the admin panel (10 fields + notes). */}
      <form onSubmit={handleSubmit} className="flex flex-col">
        <div className="sticky top-0 z-10 border-b border-[var(--glass-border)] bg-[var(--glass-bg-strong)] px-6 py-5">
          <h2 id={titleId} className="text-base font-semibold text-[var(--glass-ink)]">
            {copy.title}
          </h2>
          <p className="text-xs text-[var(--glass-muted)] mt-1">{copy.blurb}</p>
        </div>

        <div className="px-6 py-5 space-y-5">
          {/* Identity — PM code first: on a new card it fills party and product
              from Job Separation. Then the two required fields, full-width. */}
          <div className="space-y-4">
            <div>
              <label htmlFor="sc-pm" className={labelCls}>PM code</label>
              <input
                id="sc-pm" className={cn(inputCls, 'font-mono')} value={pmCode} autoFocus={mode === 'create'}
                autoComplete="off"
                onChange={(e) => setPmCode(e.target.value)}
              />
              <p className="text-[11px] text-[var(--glass-muted)] mt-1" aria-live="polite">
                {jobMatch === 'none'
                  ? 'Not in Job Separation: enter party, product and unit by hand.'
                  : jobMatch
                    ? `${jobMatch.unit ? 'Party, product and unit' : 'Party and product'} filled from Job Separation${jobMatch.sr_no ? ` ${jobMatch.sr_no}` : ''}.`
                    : 'Matches this card to its job.'}
              </p>
            </div>

            <div>
              <label htmlFor="sc-party" className={labelCls}>Party <span aria-hidden="true">*</span></label>
              <div className="relative">
                <input
                  id="sc-party" className={inputCls} value={party} required autoFocus={mode !== 'create'}
                  autoComplete="off"
                  {...partyKeys.inputProps}
                  onChange={(e) => setParty(e.target.value)}
                  onFocus={() => partySuggestions.length > 0 && !partyOnList && setShowPartySuggestions(true)}
                  onBlur={() => setTimeout(() => setShowPartySuggestions(false), 150)}
                />
                {showPartySuggestions && (
                  <div
                    {...partyKeys.listProps}
                    className="absolute z-20 top-full left-0 right-0 mt-1 glass-strong glass rounded-xl shadow-lg overflow-hidden max-h-56 overflow-y-auto"
                  >
                    {partySuggestions.length > 0 ? (
                      partySuggestions.map((p, i) => (
                        <button
                          key={p.id}
                          type="button"
                          {...partyKeys.optionProps(i)}
                          // onMouseDown fires before the input's onBlur closes the list
                          onMouseDown={(e) => { e.preventDefault(); selectParty(p); }}
                          className={cn(
                            'w-full min-h-[44px] text-left px-3.5 py-2.5 text-sm text-[var(--glass-ink)]',
                            'transition-colors border-b border-white/10 last:border-0',
                            i === partyKeys.active && 'bg-brand-surface-hover shadow-[inset_3px_0_0_#10553F]',
                          )}
                        >
                          {p.name}
                        </button>
                      ))
                    ) : (
                      <p className="px-3.5 py-2.5 text-xs text-[var(--glass-muted)]">
                        Not on the party list — the name will be saved as typed.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="sc-product" className={labelCls}>Product name <span aria-hidden="true">*</span></label>
              <input
                id="sc-product" className={inputCls} value={productName} required
                onChange={(e) => setProductName(e.target.value)}
              />
            </div>
          </div>

          {/* Identifiers — how this card is looked up and matched to a job */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="sc-number" className={labelCls}>Shade card #</label>
              <input
                id="sc-number" className={inputCls} value={shadeCardNumber}
                onChange={(e) => setShadeCardNumber(e.target.value)}
                aria-invalid={numberTaken ? true : undefined}
                aria-describedby={numberTaken ? 'sc-number-taken' : undefined}
              />
            </div>

            <div>
              <label htmlFor="sc-docket" className={labelCls}>Docket #</label>
              <input
                id="sc-docket" className={inputCls} value={docketNumber}
                onChange={(e) => setDocketNumber(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="sc-unit" className={labelCls}>Unit</label>
              <select
                id="sc-unit" className={inputCls} value={unit}
                onChange={(e) => setUnit(e.target.value)}
              >
                <option value="">Not set</option>
                <option value="1">Unit 1</option>
                <option value="2">Unit 2</option>
                <option value="1&2">Unit 1&amp;2</option>
              </select>
            </div>
          </div>

          {numberTaken && <div id="sc-number-taken"><DuplicateCallout hit={numberTaken} /></div>}
          {dupes && <DuplicateCallout hit={dupes} />}

          {/* Status — the party's approval, and whether the physical card exists.
              Independent of each other: a card can be approved before it is made. */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="sc-status" className={labelCls}>Status</label>
              <select
                id="sc-status" className={inputCls} value={status}
                onChange={(e) => setStatus(e.target.value as ShadeCardStatus)}
              >
                {statusOptions.map((s) => (
                  <option key={s} value={s}>
                    {SHADE_CARD_STATUSES.includes(s) ? s : `${s} (retired)`}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="sc-making" className={labelCls}>Card made?</label>
              <select
                id="sc-making" className={inputCls} value={makingStatus} disabled={makingLocked}
                onChange={(e) => setMakingStatus(e.target.value as ShadeCard['making_status'])}
              >
                {MAKING_STATUSES.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              {makingLocked && (
                <p className="text-[11px] text-[var(--glass-muted)] mt-1">
                  Already made — this can&apos;t be moved back to pending.
                </p>
              )}
            </div>
          </div>

          {/* Approval timeline — in the order these dates actually happen */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="sc-prepared" className={labelCls}>Prepared</label>
              <input
                id="sc-prepared" type="date" className={inputCls} value={preparedDate}
                onChange={(e) => setPreparedDate(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="sc-sent" className={labelCls}>Sent to party</label>
              <input
                id="sc-sent" type="date" className={inputCls} value={sentToPartyDate}
                onChange={(e) => setSentToPartyDate(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="sc-received" className={labelCls}>Received back</label>
              <input
                id="sc-received" type="date" className={inputCls} value={receivedBackDate}
                onChange={(e) => setReceivedBackDate(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="sc-approval" className={labelCls}>Approved</label>
              <input
                id="sc-approval" type="date" className={inputCls} value={approvalDate}
                onChange={(e) => setApprovalDate(e.target.value)}
              />
            </div>
          </div>

          {/* Reference — free-text, last */}
          <div className="space-y-4">
            <div>
              <label htmlFor="sc-qnap" className={labelCls}>File location</label>
              <input
                id="sc-qnap" className={inputCls} value={qnapPath}
                onChange={(e) => setQnapPath(e.target.value)}
              />
              <p className="text-xs text-[var(--glass-muted)] mt-1.5">Reference only — where the artwork sits.</p>
            </div>

            <div>
              <label htmlFor="sc-notes" className={labelCls}>Notes</label>
              <textarea
                id="sc-notes" rows={3} className={inputCls} value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="sticky bottom-0 z-10 flex items-center justify-end gap-2 border-t border-[var(--glass-border)] bg-[var(--glass-bg-strong)] px-6 py-4">
          <Button type="button" intent="ghost" icon={X} onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" intent="primary" icon={Check} busy={saving}>
            {copy.save}
          </Button>
        </div>
      </form>
    </ModalShell>
  );
}

/**
 * "This may already exist" — shown while a new card is being typed.
 *
 * Amber, not red, and nothing is blocked: a second card for the same product
 * is often legitimate (a re-card for a different party, or a fresh card after
 * a rejection). The panel exists so that call is made knowingly rather than by
 * accident — the same reasoning as the shelf-stock callout on AddJobForm.
 */
function DuplicateCallout({ hit }: { hit: DuplicateHit }) {
  const { cards, total, basis } = hit;

  // Four is enough to recognise a duplicate; the rest are a count and a link.
  const shown = cards.slice(0, 4);
  const more  = total - shown.length;

  return (
    <div
      role="status"
      className="rounded-xl border border-amber-300/40 bg-amber-400/[0.12] px-4 py-3 space-y-2"
    >
      <p className="text-sm text-[var(--glass-ink)]">
        <strong className="font-semibold">
          {total} card{total === 1 ? '' : 's'}
        </strong>{' '}
        {basis === 'shade_card_number'
          ? <>already {total === 1 ? 'has' : 'have'} shade card # {cards[0]?.shade_card_number}. Each card needs its own number: give this one another.</>
          : <>
              {basis === 'pm_code'
                ? <>already {total === 1 ? 'carries' : 'carry'} this PM code.</>
                : <>already {total === 1 ? 'has' : 'have'} a matching product name.</>}
              {' '}Check the party before adding another.
            </>}
      </p>

      <ul className="space-y-1.5">
        {shown.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            {/* Leads the row: this is the number written on the physical card,
                so it is what someone acts on to go and pull it from the file.
                Absent on many imported cards — say so rather than leaving a
                gap that reads as "not checked". */}
            {c.shade_card_number ? (
              <span className="font-mono font-semibold text-[var(--glass-ink)]">
                #{c.shade_card_number}
              </span>
            ) : (
              <span className="text-[var(--glass-muted)] italic">no card #</span>
            )}
            <Link
              href={`/admin/shade-cards/${c.id}`} prefetch={false}
              target="_blank"
              className={cn(
                'font-medium text-[var(--glass-ink)] underline underline-offset-[3px]',
                'decoration-current/40 hover:decoration-current rounded',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70',
              )}
            >
              {c.party} · {c.product_name}
            </Link>
            {c.pm_code && (
              <span className="font-mono text-[var(--glass-muted)]">{c.pm_code}</span>
            )}
            {/* Approval status only. Whether the card was physically made is
                a detail of the existing card, not a signal about whether this
                new one is a duplicate — and a second chip wraps every row. */}
            <StateChip label={c.status} dot={SHADE_CARD_STATUS_DOT[c.status]} />
          </li>
        ))}
      </ul>

      {more > 0 && (
        <p className="text-[11px] text-[var(--glass-muted)]">
          + {more} more — search the register to see them all.
        </p>
      )}

      {/* The product-name rule matches on a substring, so two differently
          specced labels with similar names can both land here. */}
      {basis === 'product_name' && (
        <p className="text-[11px] text-[var(--glass-muted)]">
          Matched on product name alone — check the party and PM code to be sure.
        </p>
      )}
    </div>
  );
}
