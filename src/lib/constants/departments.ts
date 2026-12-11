// src/lib/constants/departments.ts
// ============================================================
// Department → permission mapping.
// Departments and their permissions are DB-configurable (departments,
// department_feature_permissions, department_stage_permissions,
// department_run_stage_permissions tables — see migrations 039/040) and
// managed from /admin/departments. This file loads that data (cached,
// see loadDeptCache below) and exposes the same canDeptXxx(...) helper
// names every call site already used — they now take a loaded
// DeptPermissions object instead of a bare department string.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Stage } from './stages';
import type { RunStage } from './runStages';
import type { PrintingMethod } from '../types';

export type Department = string;

export type DeptPermissions = {
  key: string;
  displayName: string;
  clientFacingName: string;
  isSuperAdmin: boolean;
  isReadOnly: boolean;
  allStages: boolean;
  printingMethodScope: PrintingMethod | null;
  features: string[];
  stages: Stage[];
  runStages: RunStage[];
};

// ── Cache ─────────────────────────────────────────────────────
// Small dataset (a handful of departments, a few dozen permission rows),
// readable by every signed-in user (RLS: SELECT true). Two layers:
// - CACHE_TTL_MS in this server instance's memory (as before);
// - the shared Data Cache for LOOKUP_TTL_S, keyed by the user's id and read
//   with their own token (lib/supabase/cached.ts) — no service key.
// invalidateDeptCache() runs after every department/permission save: it
// clears this instance and the shared cache (tag), so other instances pick
// the change up within CACHE_TTL_MS.
const CACHE_TTL_MS = 60_000;
let cache: { byKey: Map<string, DeptPermissions>; expiresAt: number } | null = null;

export async function invalidateDeptCache(): Promise<void> {
  cache = null;
  const [{ revalidateTag }, { DEPT_TAG }] = await Promise.all([import('next/cache'), import('@/lib/supabase/cached')]);
  revalidateTag(DEPT_TAG);
}

type DeptRows = {
  depts:     Record<string, any>[];
  features:  { department_id: string; feature_key: string }[];
  stages:    { department_id: string; stage: string }[];
  runStages: { department_id: string; run_stage: string }[];
};

/**
 * The four tables, read as the signed-in user. `supabase` is the request's
 * client (middleware passes its own; elsewhere it's made from the cookies).
 * Server-only modules are imported here, not at the top: this file also
 * reaches client bundles for the canDeptXxx helpers.
 */
async function readDeptRows(supabase?: SupabaseClient): Promise<DeptRows> {
  const [{ createServerSupabaseClient }, cached, { getClaimsUser }] = await Promise.all([
    import('@/lib/supabase/server'), import('@/lib/supabase/cached'), import('@/lib/supabase/claims'),
  ]);
  const client = supabase ?? await createServerSupabaseClient();
  // Verified user (signature + live session, both cached), and their token.
  const [user, { data: { session } }] = await Promise.all([getClaimsUser(client), client.auth.getSession()]);
  const userId = user?.id;
  if (!userId || !session?.access_token) throw new Error('Department permissions need a signed-in user');

  const asUser = cached.userClient(session.access_token);
  return cached.cachedLookup(['dept-permissions', userId], [cached.DEPT_TAG, cached.userTag(userId)], async () => {
    const [depts, features, stages, runStages] = await Promise.all([
      asUser.from('departments').select('*'),
      asUser.from('department_feature_permissions').select('department_id, feature_key'),
      asUser.from('department_stage_permissions').select('department_id, stage'),
      asUser.from('department_run_stage_permissions').select('department_id, run_stage'),
    ]);
    const failed = depts.error ?? features.error ?? stages.error ?? runStages.error;
    if (failed) throw failed; // never cache a failed read
    return { depts: depts.data ?? [], features: features.data ?? [], stages: stages.data ?? [], runStages: runStages.data ?? [] };
  });
}

async function loadDeptCache(supabase?: SupabaseClient): Promise<Map<string, DeptPermissions>> {
  if (cache && cache.expiresAt > Date.now()) return cache.byKey;

  let rows: DeptRows;
  try {
    rows = await readDeptRows(supabase);
  } catch (error) {
    // Unknown department → no permissions (null), as before; not cached, so
    // the next request reads again.
    console.error('[departments] permissions read failed:', error);
    return new Map();
  }
  const { depts, features, stages, runStages } = rows;

  const byId = new Map<string, DeptPermissions>();
  const byKey = new Map<string, DeptPermissions>();

  for (const d of depts) {
    const perms: DeptPermissions = {
      key: d.key,
      displayName: d.display_name,
      clientFacingName: d.client_facing_name ?? d.display_name,
      isSuperAdmin: d.is_super_admin,
      isReadOnly: d.is_read_only,
      allStages: d.all_stages,
      printingMethodScope: d.printing_method_scope,
      features: [],
      stages: [],
      runStages: [],
    };
    byId.set(d.id, perms);
    byKey.set(d.key, perms);
  }
  for (const f of features) byId.get(f.department_id)?.features.push(f.feature_key);
  for (const s of stages) byId.get(s.department_id)?.stages.push(s.stage as Stage);
  for (const r of runStages) byId.get(r.department_id)?.runStages.push(r.run_stage as RunStage);

  cache = { byKey, expiresAt: Date.now() + CACHE_TTL_MS };
  return byKey;
}

/**
 * Resolves the raw department string from JWT app_metadata into its
 * full loaded permission set. Returns null for anything that isn't a
 * non-empty string, or doesn't match a department that currently exists
 * in the `departments` table — the same "reject bad tokens" contract
 * `parseDepartment` used to have, now backed by a DB lookup instead of
 * a hardcoded array. Every server-side call site that used to do
 * `parseDepartment(...)` now does `await getDeptPermissions(...)`.
 */
export async function getDeptPermissions(rawDept: unknown, supabase?: SupabaseClient): Promise<DeptPermissions | null> {
  if (typeof rawDept !== 'string' || !rawDept) return null;
  const byKey = await loadDeptCache(supabase);
  return byKey.get(rawDept) ?? null;
}

function hasFeature(perms: DeptPermissions | null, featureKey: string): boolean {
  return perms !== null && (perms.isSuperAdmin || perms.features.includes(featureKey));
}

/** Who may set a job's printing method / unit. */
export function canDeptSetPrinting(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'printing_edit');
}

/** Who may correct a job's detail fields (PO#, party, PM code, name, qty, type, PO date, notes). */
export function canDeptEditJobDetails(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'job_detail_edit');
}

/** Who may change the label stock shelf — add, edit, dispatch out, delete. */
export function canDeptManageStock(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'stock_edit');
}

/** Who may see Label Stock at all. Managing it implies seeing it — migration 071. */
export function canDeptViewStock(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'stock_view') || hasFeature(perms, 'stock_edit');
}

/** Who may print box slips for a carton. Seeded to Dispatch — migration 052. */
export function canDeptPrintBoxSlips(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'box_slip_print');
}

/** Who may print roll slips. Seeded to Dispatch — migration 053. */
export function canDeptPrintRollSlips(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'roll_slip_print');
}

/** Who may view/send the queued, party-consolidated dispatch email. */
export function canDeptManageDispatchNotifications(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'dispatch_notifications');
}

/** Who sees the Dispatched column on Job Separation (labels dispatched per
 *  line). Granted by Admin per department; no department starts with it.
 *  Adding quantities implies seeing them, as stock_edit implies stock_view. */
export function canDeptSeeDispatchedQty(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'dispatch_qty_view') || hasFeature(perms, 'dispatch_qty_edit');
}

/** Who may add dispatched quantities from Job Separation (the + in the
 *  Dispatched column). Its own Admin-granted feature, separate from
 *  seeing the column. */
export function canDeptRecordDispatchedQty(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'dispatch_qty_edit');
}

/** Who may add/correct/remove a party's dispatch-email contact. */
export function canDeptManagePartyContacts(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'party_contacts_manage');
}

/** Who may add/correct/remove a die/plate reference entry. */
export function canDeptManageDiesPlates(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'dies_plates_edit');
}

/** Who may add/correct/remove a cylinder. Everyone can see the list. */
export function canDeptManageCylinders(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'cylinders_edit');
}

/** Who may add/correct/remove a Job Separation row. */
export function canDeptManageJobSeparation(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'job_separation_edit');
}

/** Who may make, change, issue and reopen a job card. Everyone can see issued
 *  ones; removing one is Admin's alone (isSuperAdmin). */
export function canDeptEditJobCards(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'job_card_edit');
}

/** Who may accept an issued job card for production. From then on nobody
 *  changes it; only Admin can cancel the acceptance (migration 113). */
export function canDeptAcceptJobCards(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'job_card_accept');
}

/** Who may add/complete/log entries on the Prepress-Todo checklist. */
export function canDeptManagePrepressTodo(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'prepress_todo_manage');
}

/** Who may open Register (the customer follow-up CRM) at all — read and write. */
export function canDeptManageRegister(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'register_manage');
}

/** Who may open the Bill of Material section at all — read and write. */
export function canDeptUseBOM(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'bom_use');
}

/** Who may answer a BOM line — order it, cut it short, swap in an alternative, or refuse it. */
export function canDeptDecideBOM(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'bom_decide');
}

/** Who may receive, adjust and remove paper rolls in BOM → Inventory. Issuing stock to a job only needs bom_use. */
export function canDeptManagePaperStock(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'paper_stock_manage');
}

/** Who may manage the internal dispatch-notification recipient list ("Dispatch Alerts"). */
export function canDeptManageNotificationRecipients(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'notification_recipients_manage');
}

/** Who may add/remove team logins (and who counts toward the "last super-admin" safety check). */
export function canDeptManageTeam(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'team_manage');
}

/** Who may run the data export. */
export function canDeptExportData(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'export_data');
}

/** Who may edit a job's delivery date. */
export function canDeptEditDeliveryDate(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'delivery_date_edit');
}

/** Who may confirm a job's slitting completion. */
export function canDeptConfirmSlitting(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'slitting_confirm');
}

/** Who may manage print runs (create/edit/schedule a run). */
export function canDeptManagePrintRuns(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'print_run_manage');
}

/** Who may manage the machine board (machines + their queues). */
export function canDeptManageMachineBoard(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'machine_board_manage');
}

/** Who may override a job to PO Closed ahead of its normal prerequisite. */
export function canDeptOverridePOClosed(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'po_closed_override');
}

/**
 * Whether `perms` may set a job to `stage`. `printingMethodScope` generalizes
 * the old Unit1Admin-only "full access but Offset jobs only" rule to any
 * department: when set, it restricts stage-setting to jobs whose
 * printing_method matches, regardless of whether access comes from
 * `allStages` or an explicit stage grant. Pass the job's printing_method
 * wherever it's known so the UI can grey out stages the department can't
 * touch on that job; the actual enforcement point is always the server-side
 * check in POST /api/jobs/[id]/status, which re-checks after fetching the job.
 */
export function canDeptSetStage(
  perms: DeptPermissions,
  stage: Stage,
  printingMethod?: PrintingMethod
): boolean {
  if (perms.printingMethodScope && printingMethod && printingMethod !== perms.printingMethodScope) {
    return false;
  }
  if (perms.allStages) return true;
  return perms.stages.includes(stage);
}

/**
 * Display names of the floor departments (Admin left out) that may set
 * `stage` on a job of `printingMethod` — for the "Only Dispatch can…" reply
 * when someone else tries.
 */
export async function deptNamesForStage(stage: Stage, printingMethod?: PrintingMethod): Promise<string[]> {
  const byKey = await loadDeptCache();
  return Array.from(byKey.values())
    .filter((p) => !p.isSuperAdmin && canDeptSetStage(p, stage, printingMethod))
    .map((p) => p.displayName);
}

/** Whether `perms` may advance a print run to `runStage` (see constants/runStages.ts). */
export function canDeptSetRunStage(perms: DeptPermissions | null, runStage: RunStage): boolean {
  return perms !== null && (perms.isSuperAdmin || perms.runStages.includes(runStage));
}

/** Who may open the Meter Calculator from Job Separation. */
export function canDeptUseMeterCalculator(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'meter_calculator_use');
}

/**
 * Who sees money totals: the "Total order value" sum on Job Separation and
 * the BOM costing totals (order value, paper expense, difference). Per-row
 * values stay visible to everyone who can see the rows.
 *
 * The key keeps its original name (job_separation_total_view, migration 065)
 * so every department that already had the Job Separation total keeps it —
 * no migration; it simply covers BOM's totals too now.
 */
export function canDeptSeeMoneyTotals(perms: DeptPermissions | null): boolean {
  return canDeptSeePrices(perms) && hasFeature(perms, 'job_separation_total_view');
}

/** Who sees a Job Separation line's rate and order value. Everyone but a
 *  read-only (Viewer) login, which may be handed to people outside the
 *  office: the APIs leave the two out, the pages hide where they'd show. */
export function canDeptSeePrices(perms: DeptPermissions | null): boolean {
  return !!perms && !perms.isReadOnly;
}

/** Who sees material ₹/m² rates and anything computed from them (expense,
 *  difference, paper stock value). Setting rates implies seeing them —
 *  migration 081. */
export function canDeptSeeMaterialRates(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'bom_rates_view') || hasFeature(perms, 'bom_decide');
}

/** Who may add, edit, revise and change the status of shade cards.
 *  Prepress and QC (seeded in migration 055), plus the super-admin
 *  department. Deleting a card is separate and stricter — super admin only,
 *  matching the source app where delete was admin-only. */
export function canDeptManageShadeCards(perms: DeptPermissions | null): boolean {
  return hasFeature(perms, 'shade_card_manage');
}
