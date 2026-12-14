'use client';
// src/components/admin/PeoplePermissionsManager.tsx
// The Person permissions page: people on the left (by department), the
// chosen person's stages and features on the right, laid out like the
// Departments page. The ticks start at what the person has today (their
// department plus their exceptions); whatever differs from the department
// is saved as their exceptions (migrations 121, 122) and marked
// "added" / "removed". Admins and your own login aren't listed: Admin always
// has everything, and /api/team/[id]/permissions refuses both anyway.

import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Member } from '@/lib/types';
import { ConfirmModal } from './modals';
import { Pill, PillGroup } from './Pill';
import { useDepartments } from '@/hooks/useReferenceData';
import { AREAS, FEATURES } from '@/lib/constants/features';
import { STAGES } from '@/lib/constants/stages';
import { RUN_STAGES, RUN_STAGE_LABELS } from '@/lib/constants/runStages';
import { applyOverrides, type DeptPermissions, type PermissionKind, type PermissionOverride } from '@/lib/constants/departments';

type DepartmentOption = { key: string; display_name: string; is_super_admin: boolean };

const LISTED = FEATURES.filter((f) => f.key !== 'team_manage'); // never per person

// Unticking one takes these with it (seeing → editing → deleting), and
// ticking a delete ticks its edit: delete always needs edit.
const TAKES: Record<string, string[]> = { dispatch_qty_view: ['dispatch_qty_edit'], bom_rates_view: ['bom_decide'] };
const NEEDS: Record<string, string> = {};
for (const a of AREAS) {
  if (a.view) TAKES[a.view] = [...(TAKES[a.view] ?? []), a.edit];
  TAKES[a.edit] = [...(TAKES[a.edit] ?? []), a.del];
  NEEDS[a.del] = a.edit;
}
function withChain(key: string): string[] {
  const out = [key];
  for (let i = 0; i < out.length; i++) for (const k of TAKES[out[i]] ?? []) if (!out.includes(k)) out.push(k);
  return out;
}

type Picked = { features: string[]; stages: string[]; runStages: string[] };

function picksOf(p: DeptPermissions): Picked {
  return {
    features:  p.features,
    stages:    STAGES.filter((s) => p.allStages || (p.stages as string[]).includes(s)),
    runStages: p.runStages as string[],
  };
}

/** The exceptions that turn the department's picks into these picks. */
function diff(dept: Picked, mine: Picked): PermissionOverride[] {
  const one = (kind: PermissionKind, all: readonly string[], d: string[], m: string[]) => all.flatMap((key) =>
    d.includes(key) === m.includes(key) ? [] : [{ kind, key, effect: m.includes(key) ? 'allow' as const : 'deny' as const }]);
  return [
    ...one('feature', LISTED.map((f) => f.key), dept.features, mine.features),
    ...one('stage', STAGES, dept.stages, mine.stages),
    ...one('run_stage', RUN_STAGES, dept.runStages, mine.runStages),
  ];
}

// "shadecard", "shade card" and "Shade cards" all find the same features:
// every typed word must appear in the label or key, spaces ignored.
const squash = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
const SEARCH_TEXT = Object.fromEntries(LISTED.map((f) => [f.key, squash(f.label + f.key)]));
function matches(key: string, query: string) {
  return query.split(/\s+/).map(squash).filter(Boolean).every((w) => SEARCH_TEXT[key].includes(w));
}

const samePicks = (a: Picked, b: Picked) =>
  (['features', 'stages', 'runStages'] as const).every((k) => a[k].length === b[k].length && a[k].every((x) => b[k].includes(x)));

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export default function PeoplePermissionsManager({ currentUserId, initialId }: {
  currentUserId: string;
  initialId: string | null;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(initialId);
  const [dirty, setDirty] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  // Kept when you switch person, so one search can be applied to several people.
  const [query, setQuery] = useState('');

  const { data: departments = [] } = useDepartments<DepartmentOption>();
  const deptName = useCallback(
    (key: string) => departments.find((d) => d.key === key)?.display_name ?? key,
    [departments],
  );

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/team');
        const data = await res.json();
        if (res.ok) setMembers(data.members ?? []);
        else toast.error(data.error ?? 'Failed to load the team');
      } catch {
        toast.error('Network error');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // Grouped by department, in the Departments page's order; Admins and you left out.
  const groups = useMemo(() => {
    const admins = new Set(departments.filter((d) => d.is_super_admin).map((d) => d.key));
    const people = members.filter((m) => m.id !== currentUserId && m.department && !admins.has(m.department));
    const order = departments.map((d) => d.key);
    const keys = Array.from(new Set(people.map((m) => m.department!)))
      .sort((a, b) => (order.indexOf(a) + 1 || 999) - (order.indexOf(b) + 1 || 999));
    return keys.map((key) => ({
      key,
      people: people.filter((m) => m.department === key).sort((a, b) => a.username.localeCompare(b.username)),
    }));
  }, [members, departments, currentUserId]);

  const everyone = groups.flatMap((g) => g.people);
  const selected = everyone.find((m) => m.id === selectedId) ?? everyone[0] ?? null;

  function pick(id: string) {
    if (id === selected?.id) return;
    if (dirty) { setPendingSwitch(id); return; }
    setSelectedId(id);
  }

  return (
    <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
      <nav
        aria-label="People"
        className="flex flex-col gap-0.5 rounded-2xl border border-brand-border bg-white p-2 shadow-[0_2px_8px_rgba(12,42,32,0.04)] lg:sticky lg:top-24 lg:max-h-[calc(100dvh-7rem)] lg:w-[280px] lg:shrink-0 lg:overflow-y-auto"
      >
        {loading ? (
          Array.from({ length: 6 }).map((_, i) => <div key={i} className="m-1 h-11 rounded-[10px] bg-brand-sunken" aria-hidden="true" />)
        ) : everyone.length === 0 ? (
          <p className="px-3.5 py-4 text-sm text-brand-muted">No one to set yet. People outside Admin show here once they’re on the Team page.</p>
        ) : (
          groups.map((g) => (
            <div key={g.key} className="flex flex-col gap-0.5">
              <span className="px-3.5 pb-1 pt-3 text-[10px] font-medium uppercase tracking-[0.025em] text-brand-muted first:pt-1.5">
                {deptName(g.key)}
              </span>
              {g.people.map((m) => {
                const on = m.id === selected?.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => pick(m.id)}
                    aria-current={on ? 'true' : undefined}
                    className={cn(
                      'flex min-h-[52px] items-center justify-between gap-2 rounded-[10px] px-3.5 text-left text-[15px] text-brand-ink transition-colors hover:bg-[#F4F8F5]',
                      on && 'bg-[#F4F8F5] font-semibold shadow-[inset_3px_0_0_#10553F]',
                    )}
                  >
                    <span className="min-w-0 truncate">@{m.username}</span>
                    {!!m.exceptions && (
                      <span className="shrink-0 rounded-full border border-brand-border bg-[#F1F5F2] px-2 py-0.5 text-[11px] font-normal text-brand-muted">
                        {plural(m.exceptions, 'change')}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))
        )}
      </nav>

      <div className="min-w-0 flex-1">
        {selected && (
          <PersonEditor
            key={selected.id}
            member={selected}
            query={query}
            onQuery={setQuery}
            onDirty={setDirty}
            onSaved={(count) => {
              setMembers((prev) => prev.map((m) => (m.id === selected.id ? { ...m, exceptions: count } : m)));
              toast.success(`@${selected.username} saved. It applies on their next page, within a minute.`);
            }}
          />
        )}
      </div>

      {pendingSwitch && (
        <ConfirmModal
          title={`Discard changes to @${selected?.username}?`}
          message="You have unsaved changes for this person."
          confirmLabel="Discard"
          cancelLabel="Keep editing"
          tone="danger"
          onCancel={() => setPendingSwitch(null)}
          onConfirm={() => { setDirty(false); setSelectedId(pendingSwitch); setPendingSwitch(null); }}
        />
      )}
    </div>
  );
}

/** "added" / "removed" against the department, for ticks. */
function Change({ on, was }: { on: boolean; was: boolean }) {
  if (on === was) return null;
  return (
    <span className={cn('ml-1.5 text-[11px] font-semibold', on ? 'text-brand-primary' : 'text-brand-danger')}>
      {on ? 'added' : 'removed'}
    </span>
  );
}

/** The same for pills: + / −, read out as words. */
function PillMark({ on, was }: { on: boolean; was: boolean }) {
  if (on === was) return null;
  return <><span className="ml-1 font-semibold" aria-hidden="true">{on ? '+' : '−'}</span><span className="sr-only">{on ? ', added' : ', removed'}</span></>;
}

function PersonEditor({ member, query, onQuery: setQuery, onDirty, onSaved }: {
  member: Member;
  query: string;
  onQuery: (q: string) => void;
  onDirty: (dirty: boolean) => void;
  onSaved: (exceptions: number) => void;
}) {
  const [dept, setDept] = useState<DeptPermissions | null>(null);
  const [saved, setSaved] = useState<Picked | null>(null);
  const [mine, setMine] = useState<Picked | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const shown = query.trim() ? LISTED.filter((f) => matches(f.key, query)) : LISTED;

  useEffect(() => {
    let live = true;
    fetch(`/api/team/${member.id}/permissions`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        if (!live) return;
        const d = body.department as DeptPermissions;
        const now = picksOf(applyOverrides(d, body.overrides as PermissionOverride[]) ?? d);
        setDept(d); setSaved(now); setMine(now);
      })
      .catch((e: Error) => live && setFailed(e.message));
    return () => { live = false; };
  }, [member.id]);

  const base = useMemo(() => (dept ? picksOf(dept) : null), [dept]);
  const overrides = useMemo(() => (base && mine ? diff(base, mine) : []), [base, mine]);
  const dirty = !!saved && !!mine && !samePicks(saved, mine);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);

  const readOnly = !!dept?.isReadOnly;
  // A read-only department can only lose access: what it lacks can't be added.
  const locked = (was: boolean, on: boolean) => saving || (readOnly && !was && !on);

  function toggle(list: keyof Picked, key: string) {
    setMine((m) => {
      if (!m) return m;
      const on = m[list].includes(key);
      if (list !== 'features') return { ...m, [list]: on ? m[list].filter((k) => k !== key) : [...m[list], key] };
      if (on) {
        const drop = withChain(key);
        return { ...m, features: m.features.filter((k) => !drop.includes(k)) };
      }
      const add = [key, NEEDS[key]].filter((k): k is string => !!k && !m.features.includes(k));
      return { ...m, features: [...m.features, ...add] };
    });
  }

  async function save() {
    setSaving(true);
    try {
      const res = await fetch(`/api/team/${member.id}/permissions`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ overrides }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setSaved(mine);
      onSaved(overrides.length);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-labelledby={`person-${member.id}`}
      className="flex flex-col gap-6 rounded-2xl border border-brand-border bg-white p-5 shadow-[0_2px_8px_rgba(12,42,32,0.04)] sm:p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={`person-${member.id}`} className="text-lg font-semibold text-brand-ink">@{member.username}</h2>
          {member.email && <span className="truncate text-xs text-brand-muted">{member.email}</span>}
        </div>
        {dept && (
          <span className="shrink-0 rounded-full border border-brand-border bg-[#F1F5F2] px-2.5 py-0.5 text-xs text-brand-muted">
            {dept.displayName}{readOnly ? ' · read-only' : ''}
          </span>
        )}
      </div>

      {failed ? (
        <p role="alert" className="rounded-xl bg-[#FEF2F2] px-4 py-3.5 text-sm text-brand-danger">Couldn’t load permissions: {failed}</p>
      ) : !dept || !base || !mine ? (
        <div className="flex flex-col gap-3" role="status" aria-label="Loading permissions">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-10 rounded-[10px] bg-brand-sunken" aria-hidden="true" />)}
        </div>
      ) : <>
        <p className="rounded-xl bg-brand-surface-alt px-4 py-3.5 text-sm leading-relaxed text-brand-muted">
          Starts from <span className="font-medium text-brand-ink">{dept.displayName}</span>. Tick or untick what’s different for this person.
          {readOnly && ' This department is read-only, so permissions can only be taken away.'}
        </p>

        <PillGroup label="Stages they can set" hint={dept.allStages ? `${dept.displayName} can set every stage. Untick any this person shouldn’t.` : undefined}>
          {STAGES.map((s) => {
            const was = base.stages.includes(s), on = mine.stages.includes(s);
            return (
              <Pill key={s} on={on} disabled={locked(was, on)} onClick={() => toggle('stages', s)}>
                {s}<PillMark on={on} was={was} />
              </Pill>
            );
          })}
        </PillGroup>

        <PillGroup label="Print-run stages">
          {RUN_STAGES.map((r) => {
            const was = base.runStages.includes(r), on = mine.runStages.includes(r);
            return (
              <Pill key={r} on={on} disabled={locked(was, on)} onClick={() => toggle('runStages', r)}>
                {RUN_STAGE_LABELS[r]}<PillMark on={on} was={was} />
              </Pill>
            );
          })}
        </PillGroup>

        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1.5 text-[10px] font-medium uppercase tracking-[0.025em] text-brand-muted">Features</legend>
          <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <div className="relative w-full sm:max-w-[340px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-brand-muted" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); setQuery(''); } }}
                placeholder="Search features, e.g. shade card"
                aria-label="Search features"
                className="h-11 w-full rounded-[10px] border border-brand-border bg-white pl-9 pr-10 text-[15px] text-brand-ink focus:border-brand-primary focus:outline-none focus:shadow-[0_0_0_4px_rgba(16,85,63,0.18)] [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <button type="button" onClick={() => setQuery('')} aria-label="Clear search"
                  className="absolute right-0.5 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-[8px] text-brand-muted hover:text-brand-ink">
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
            {query.trim() && (
              <span className="text-xs text-brand-muted" role="status">{shown.length} of {LISTED.length} features</span>
            )}
          </div>
          <p className="mb-1 text-xs text-brand-muted">Deleting needs editing: ticking a delete ticks its edit, and unticking an edit unticks its delete.</p>
          {shown.length === 0 && (
            <p className="py-3 text-sm text-brand-muted">No feature matches “{query.trim()}”.</p>
          )}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-x-6">
            {shown.map((f) => {
              const was = base.features.includes(f.key), on = mine.features.includes(f.key);
              return (
                <label key={f.key} className={cn('flex min-h-11 items-center gap-3 text-sm text-brand-ink', locked(was, on) ? 'cursor-not-allowed opacity-50' : 'cursor-pointer')}>
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={locked(was, on)}
                    onChange={() => toggle('features', f.key)}
                    className="h-5 w-5 shrink-0 accent-brand-primary"
                  />
                  <span>{f.label}<Change on={on} was={was} /></span>
                </label>
              );
            })}
          </div>
        </fieldset>
      </>}

      {dept && base && mine && (
        <div className="flex flex-wrap items-center gap-2 border-t border-brand-line-soft pt-4">
          <span className="text-sm text-brand-muted" role="status">
            {overrides.length ? `${plural(overrides.length, 'change')} from ${dept.displayName}` : `Same as ${dept.displayName}`}
          </span>
          <div className="ml-auto flex flex-wrap gap-2">
            {overrides.length > 0 && (
              <button
                type="button"
                onClick={() => setMine(base)}
                disabled={saving}
                className="inline-flex min-h-11 items-center rounded-[10px] px-3 text-sm font-medium text-brand-muted transition-colors hover:bg-brand-surface-alt hover:text-brand-ink disabled:opacity-40"
              >
                Reset to {dept.displayName}
              </button>
            )}
            <button
              type="button"
              onClick={() => saved && setMine(saved)}
              disabled={!dirty || saving}
              className="min-h-11 rounded-[10px] border border-brand-border bg-white px-4 text-sm font-medium text-brand-ink transition-colors hover:bg-brand-surface-alt disabled:opacity-40"
            >
              Discard
            </button>
            <button
              type="button"
              onClick={save}
              disabled={!dirty || saving}
              className="min-h-11 rounded-[10px] bg-brand-primary px-[18px] text-sm font-semibold text-white transition-colors hover:bg-brand-primary-hover disabled:opacity-40"
            >
              {saving ? 'Saving…' : `Save @${member.username}`}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
