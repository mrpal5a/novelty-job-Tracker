// src/lib/export/backupWorkbook.ts
// ============================================================
// The whole app as one linked Excel file, so the team can keep working while
// the app is down: a Home page, a Find page, then one sheet per page of the
// app, with the same column names and the same links between records.
//
// readBackup() loads the tables; buildBackup() is pure and lays them out.
// Not included: messages, the activity log, shade card status history,
// artwork pictures, logins and permissions.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAll } from './adminExport';
import {
  colName, columnIndex, columnRange, createWorkbook, excelDate, excelTimestamp, lastRow, FIRST_ROW,
  type AnySheet, type Cell, type Column, type FreeSheet, type RecordSheet, type Refs, type Value,
} from './xlsx';
import { materialExpense, orderDifference } from '@/lib/bom';
import { dispatchedByLine, lineMatcher, TRACKED_FROM } from '@/lib/dispatchLedger';
import { cardState, JOB_CARD_STATE, listNumber, type PrintedCard } from '@/lib/jobCard';
import { DIRECTIONS } from '@/lib/plateDie';
import { CYLINDER_TYPES, repeatLengthMm } from '@/lib/cylinders';
import { STAGES } from '@/lib/constants/stages';
import { RUN_STAGES } from '@/lib/constants/runStages';
import { MAKING_STATUSES, SHADE_CARD_STATUSES } from '@/lib/constants/shadeCards';
import {
  DIE_STATUSES, PRINTING_METHODS, STOCK_KINDS,
  type BomMaterial, type BomMaterialOrder, type BomMaterialRequest, type Cylinder, type Die, type DispatchSchedule,
  type FlatbedDie, type Job, type JobSeparation, type LabelStock, type Machine, type MachineQueueItem, type PaperRoll,
  type PaperStockMovement, type Party, type PartyContact, type PendingDispatchNotification, type Plate,
  type PrepressTodo, type PrintingUnit, type PrintRun, type RegisterAccount, type RegisterActivity,
  type RegisterDeal, type ShadeCard, type StageComment,
} from '@/lib/types';

// ── Reading ───────────────────────────────────────────────────

type CardRow = {
  id: string; card_number: string | null; job_separation_id: string | null; manual: any; part: number; part_name: string | null;
  party: string | null; pm_code: string | null; job_name: string | null; po_no: string | null;
  plate_id: string | null; die_id: string | null; flatbed_die_id: string | null; shade_card_id: string | null;
  material: string | null; material_width_mm: number | null; labels_per_roll: number | null;
  roll_sheet: string | null; direction: string | null; delivery_date: string | null;
  details: PrintedCard | null; edit_request: any;
  issued_at: string | null; issued_by: string | null; accepted_at: string | null; accepted_by: string | null; created_at: string;
};
type CostingRow = { job_separation_id: string; material_id: string | null; material_width_mm: number | null; running_meter: number | null; updated_at: string };
type OrderRow = Omit<BomMaterialOrder, 'requests'>;

export type BackupData = {
  jobs: Job[]; schedules: DispatchSchedule[]; runs: PrintRun[]; notes: StageComment[]; units: PrintingUnit[];
  lines: JobSeparation[]; cards: CardRow[]; plates: Plate[]; dies: Die[]; flatbedDies: FlatbedDie[]; cylinders: Cylinder[];
  machines: Machine[]; queue: MachineQueueItem[]; shadeCards: ShadeCard[]; stock: LabelStock[];
  rolls: PaperRoll[]; movements: PaperStockMovement[]; dispatch: PendingDispatchNotification[];
  costings: CostingRow[]; requests: BomMaterialRequest[]; orders: OrderRow[]; bomMaterials: BomMaterial[]; materials: { id: string; name: string }[];
  accounts: RegisterAccount[]; deals: RegisterDeal[]; activities: RegisterActivity[];
  todos: PrepressTodo[]; parties: Party[]; contacts: PartyContact[];
};

export const TABLES: Record<keyof BackupData, [table: string, orderBy: string, key?: string]> = {
  jobs: ['jobs', 'created_at'], schedules: ['dispatch_schedules', 'created_at'], runs: ['print_runs', 'created_at'],
  notes: ['stage_comments', 'created_at'], units: ['printing_units', 'sort_order'],
  lines: ['job_separations', 'created_at'], cards: ['job_cards', 'created_at'],
  plates: ['plates', 'created_at'], dies: ['dies', 'created_at'], flatbedDies: ['flatbed_dies', 'serial_no'], cylinders: ['cylinders', 'created_at'],
  machines: ['machines', 'created_at'], queue: ['machine_queue_items', 'position'],
  shadeCards: ['shade_cards', 'created_at'], stock: ['label_stock', 'created_at'],
  rolls: ['paper_rolls', 'ref'], movements: ['paper_stock_movements', 'created_at'],
  dispatch: ['pending_dispatch_notifications', 'created_at'],
  costings: ['bom_costings', 'updated_at', 'job_separation_id'], requests: ['bom_material_requests', 'created_at'],
  orders: ['bom_material_orders', 'created_at'], bomMaterials: ['bom_materials', 'name'], materials: ['materials', 'name'],
  accounts: ['register_accounts', 'name'], deals: ['register_deals', 'created_at'], activities: ['register_activities', 'created_at'],
  todos: ['prepress_todos', 'created_at'], parties: ['parties', 'name'], contacts: ['party_contacts', 'party'],
};

export async function readBackup(client: SupabaseClient<any>): Promise<BackupData> {
  const entries = await Promise.all(Object.entries(TABLES).map(async ([name, [table, orderBy, key]]) =>
    [name, await fetchAll(client, table, orderBy, key)] as const));
  return Object.fromEntries(entries) as unknown as BackupData;
}

// ── Column shorthands ─────────────────────────────────────────

type Opts = Partial<Pick<Column<any>, 'width' | 'list' | 'strict' | 'formula'>>;
type Get<T> = (row: T) => Value;
const text  = <T>(header: string, value: Get<T>, o: Opts = {}): Column<T> => ({ header, value, ...o });
const int   = <T>(header: string, value: Get<T>, o: Opts = {}): Column<T> => ({ header, value, kind: 'int', ...o });
const num   = <T>(header: string, value: Get<T>, o: Opts = {}): Column<T> => ({ header, value, kind: 'num', ...o });
const money = <T>(header: string, value: Get<T>, o: Opts = {}): Column<T> => ({ header, value, kind: 'money', ...o });
const date  = <T>(header: string, value: (row: T) => string | null | undefined): Column<T> => ({ header, value: (r) => excelDate(value(r)), kind: 'date' });
const stamp = <T>(header: string, value: (row: T) => string | null | undefined): Column<T> => ({ header, value: (r) => excelTimestamp(value(r)), kind: 'datetime' });
const open  = (header: string, by: string, sheet: string, column: string, o: { count?: boolean; pm?: boolean } = {}): Column<any> =>
  ({ header, link: { by, to: [{ sheet, column }], ...o } });

const CHANGED: Column<any> = { header: 'Changed', width: 14, list: 'List_Changed', strict: true };
/** The app's own id, out of sight: what a later import would match rows on. */
const APP_ID: Column<any> = { header: 'App ID', value: (r) => r.id, hidden: true };

/** Short, unique and the same in every export: the start of the record's id. */
function references(prefix: string, rows: { id: string }[]): Map<string, string> {
  const taken = new Set<string>();
  return new Map(rows.map(({ id }) => {
    const hex = id.replace(/-/g, '').toUpperCase();
    let n = 8;
    while (taken.has(hex.slice(0, n)) && n < hex.length) n++;
    taken.add(hex.slice(0, n));
    return [id, `${prefix}-${hex.slice(0, n)}`];
  }));
}

const newestFirst = <T>(rows: T[]) => [...rows].reverse();   // every table is read oldest first
const byPm = (a: { pm_code: string | null }, b: { pm_code: string | null }) =>
  (a.pm_code ?? '').trim().toLowerCase().localeCompare((b.pm_code ?? '').trim().toLowerCase());
const list = (values: (string | null | undefined)[]) => Array.from(new Set(values.map((v) => v?.trim()).filter((v): v is string => Boolean(v))));

const SEP = 'Job Separation', JOBS = 'Jobs', CARDS = 'Job Cards', PLATES = 'Plates', DIES = 'Dies', FLAT = 'Flatbed Dies',
  SHADE = 'Shade Cards', STOCK = 'Label Stock', ROLLS = 'Paper Stock', MOVES = 'Paper Movements', DISPATCH = 'Dispatch',
  COSTS = 'BOM Costing', BOM_MATERIALS = 'BOM Materials', MACHINES = 'Machines', ACCOUNTS = 'Accounts', DEALS = 'Deals';

/** A cell that looks another sheet up by this row's `by`. */
const lookup = (sheet: string, column: string, by: string, match: string) => ({ cell, col }: Refs) => {
  const hit = `INDEX(${col(sheet, column)},MATCH(${cell(by)},${col(sheet, match)},0))`;
  return `IF(${cell(by)}="","",IFERROR(IF(${hit}="","",${hit}),""))`;
};

// ── The sheets ────────────────────────────────────────────────

function recordSheets(d: BackupData): RecordSheet[] {
  const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));
  const get  = <V>(m: Map<string, V>, id: string | null | undefined) => (id ? m.get(id) : undefined);

  const lines = byId(d.lines), jobs = byId(d.jobs), schedules = byId(d.schedules), rolls = byId(d.rolls);
  const bomMaterials = byId(d.bomMaterials), machines = byId(d.machines), units = byId(d.units);
  const accounts = byId(d.accounts), deals = byId(d.deals), orders = byId(d.orders);
  const plateRef = references('PL', d.plates), dieRef = references('DI', d.dies), flatRef = references('FD', d.flatbedDies);
  const shadeRef = references('SC', d.shadeCards), jobRef = references('JOB', d.jobs);
  const jobNo = (id: string | null | undefined) => { const j = get(jobs, id); return j ? j.job_card_number ?? jobRef.get(j.id) : null; };
  const lineNo = (id: string | null | undefined) => get(lines, id)?.sr_no ?? null;
  const ref = (prefix: string, rows: { id: string }[]): Column<any> => {
    const refs = references(prefix, rows);
    return text('Ref', (r: { id: string }) => refs.get(r.id), { width: 14 });
  };
  const dieOf = (r: { die_id: string | null; flatbed_die_id: string | null }) => get(dieRef, r.die_id) ?? get(flatRef, r.flatbed_die_id);
  const openDie: Column<any> = { header: 'Die', link: { by: 'Die Ref', to: [{ sheet: DIES, column: 'Ref' }, { sheet: FLAT, column: 'Ref' }] } };

  // Matched as the app matches them, so the totals here equal the ones on screen.
  const live    = d.lines.filter((l) => !l.cancelled_at);
  const match   = lineMatcher(live);
  const shipped = dispatchedByLine(live, d.dispatch.filter((e) => e.confirmed_at && !e.removed_at));
  const [ty, tm, td] = TRACKED_FROM.split('-').map(Number);
  const balance = (l: JobSeparation) =>
    l.cancelled_at || l.quantity == null || !l.po_date || l.po_date < TRACKED_FROM ? null : Math.max(0, l.quantity - (shipped.get(l.id) ?? 0));

  const jobColumns = (id: (r: any) => string | null): Column<any>[] => [
    text('Job No', (r) => jobNo(id(r)), { width: 13 }),
    open('Job', 'Job No', JOBS, 'Job No'),
    text('PO No', (r) => get(jobs, id(r))?.po_number),
    text('Party', (r) => get(jobs, id(r))?.party, { width: 24, list: 'List_Party' }),
  ];

  const priced = (c: CostingRow) => {
    const line = get(lines, c.job_separation_id), material = get(bomMaterials, c.material_id);
    const rate = material?.rate_per_sqm ?? null;
    const expense = materialExpense(c.running_meter, c.material_width_mm, rate);
    return { material, rate, expense, difference: orderDifference(line?.order_value, expense) };
  };
  const fromLine = (header: string, column: string, value: (l: JobSeparation | undefined) => Value, make = text, o: Opts = {}): Column<CostingRow> =>
    make(header, (c: CostingRow) => value(get(lines, c.job_separation_id)), { ...o, formula: lookup(SEP, column, 'Sr. No.', 'Sr. No.') });

  const colours = (c: (string | null)[] | null | undefined) => (c ?? []).filter(Boolean).join(', ');
  const printed = (k: keyof PrintedCard) => (c: CardRow): Value => {
    const v = c.details?.[k];
    return Array.isArray(v) ? colours(v) : (v as Value);
  };

  return [
    {
      name: SEP, rows: newestFirst(d.lines), blank: 300,
      note: `Dispatched adds up from the Dispatch sheet. Balance is shown for POs dated ${td}-${tm}-${ty} or later, when every dispatch began to be logged.`,
      columns: [
        CHANGED,
        text('Sr. No.', (l: JobSeparation) => l.sr_no, { width: 13 }),
        text('Party', (l) => l.party, { width: 24, list: 'List_Party' }),
        text('Po No', (l) => l.po_no),
        date('Po Date', (l) => l.po_date),
        text('PM Code', (l) => l.pm_code),
        text('Material Name', (l) => l.material_name, { width: 38 }),
        int('Quantity', (l) => l.quantity),
        int('Dispatched', (l) => shipped.get(l.id) || null, {
          formula: ({ cell, col }) => {
            const sum = `SUMPRODUCT(--(${col(DISPATCH, 'Sep. Line')}=${cell('Sr. No.')}),--(${col(DISPATCH, 'State')}="Dispatched"),${col(DISPATCH, 'Qty')})`;
            return `IF(${cell('Sr. No.')}="","",IF(${sum}=0,"",${sum}))`;
          },
        }),
        int('Balance', balance, {
          formula: ({ cell }) => `IF(OR(${cell('Cancelled')}="Yes",${cell('Quantity')}="",${cell('Po Date')}<DATE(${ty},${tm},${td})),"",MAX(0,${cell('Quantity')}-N(${cell('Dispatched')})))`,
        }),
        text('Unit', (l) => l.unit, { width: 8, list: 'List_LineUnit' }),
        text('Artwork Status', (l) => l.job_status, { width: 26 }),
        num('Rate', (l) => l.rate),
        money('Order Value', (l) => l.order_value, {
          formula: ({ cell }) => `IF(OR(${cell('Quantity')}="",${cell('Rate')}=""),"",ROUND(${cell('Quantity')}*${cell('Rate')},2))`,
        }),
        text('Job Card Status', (l) => l.jc_status, { width: 18, list: 'List_JcStatus' }),
        text('AW SENT to U1', (l) => l.aw_send_to, { width: 18, list: 'List_AwSent' }),
        open('Job Card', 'Sr. No.', CARDS, 'Sep. Line', { count: true }),
        open('Plates', 'PM Code', PLATES, 'PM Code', { count: true, pm: true }),
        open('Shade Card', 'PM Code', SHADE, 'PM Code', { count: true, pm: true }),
        text('Job No', (l) => jobNo(l.linked_job_id) ?? l.linked_job_card_number, { width: 13 }),
        open('Job', 'Job No', JOBS, 'Job No'),
        text('Cancelled', (l) => (l.cancelled_at ? 'Yes' : null), { width: 11, list: 'List_Yes' }),
        text('Cancel Reason', (l) => l.cancel_reason, { width: 24 }),
        stamp('Added', (l) => l.created_at), APP_ID,
      ],
    },
    {
      name: JOBS, rows: newestFirst(d.jobs), blank: 100, note: 'The Dashboard in the app: every job and the stage it has reached.',
      columns: [
        CHANGED,
        text('Job No', (j: Job) => jobNo(j.id), { width: 13 }),
        text('Status', (j) => j.status, { width: 20, list: 'List_Stage', strict: true }),
        text('PO No', (j) => j.po_number),
        text('PM Code', (j) => j.pm_code),
        text('Party', (j) => j.party, { width: 24, list: 'List_Party' }),
        text('Job Name', (j) => j.job_name, { width: 38 }),
        int('Label Qty', (j) => j.label_qty),
        int('Dispatched Qty', (j) => Math.max(j.dispatched_qty ?? 0, j.total_qty_dispatched ?? 0)),
        int('Remaining Qty', (j) => j.remaining_qty),
        date('PO Date', (j) => j.po_date),
        date('Delivery Date', (j) => j.delivery_date),
        text('Job Type', (j) => j.job_type, { list: 'List_JobType', strict: true }),
        text('Printing', (j) => j.printing_method, { width: 10, list: 'List_Method', strict: true }),
        text('Printing Unit', (j) => get(units, j.printing_unit_id)?.name, { width: 13, list: 'List_Unit' }),
        text('Urgent', (j) => (j.urgent ? 'Yes' : null), { width: 9, list: 'List_Yes' }),
        int('Urgent Priority', (j) => j.urgent_priority, { width: 10 }),
        open('Order Line', 'Job No', SEP, 'Job No', { count: true }),
        open('Plates', 'PM Code', PLATES, 'PM Code', { count: true, pm: true }),
        open('Shade Card', 'PM Code', SHADE, 'PM Code', { count: true, pm: true }),
        open('Stock', 'PM Code', STOCK, 'PM Code', { count: true, pm: true }),
        text('Halt Remark', (j) => j.halt_remark, { width: 26 }),
        text('QC Remark', (j) => j.qc_remark, { width: 26 }),
        text('Notes', (j) => j.notes, { width: 30 }),
        text('Closed', (j) => (j.is_closed ? 'Yes' : null), { width: 9, list: 'List_Yes' }),
        stamp('Added', (j) => j.created_at), stamp('Last Updated', (j) => j.updated_at), APP_ID,
      ],
    },
    {
      name: CARDS, rows: newestFirst(d.cards), blank: 100, note: 'An issued card shows what was printed on it. A draft shows only what had been typed.',
      columns: [
        CHANGED,
        text('Number', (c: CardRow) => listNumber({ ...c, job_separations: { sr_no: lineNo(c.job_separation_id), cancelled_at: null } }) ?? 'No number yet', { width: 15 }),
        text('State', (c) => JOB_CARD_STATE[cardState({ ...c, edited: c.details?.edited ?? null })].label, { width: 24, list: 'List_CardState' }),
        text('Sep. Line', (c) => lineNo(c.job_separation_id), { width: 13 }),
        open('Order Line', 'Sep. Line', SEP, 'Sr. No.'),
        text('Part', (c) => c.part_name, { width: 10 }),
        text('Party', (c) => c.party, { width: 24, list: 'List_Party' }),
        text('PM Code', (c) => c.pm_code),
        text('Job Name', (c) => c.job_name, { width: 38 }),
        text('PO No', (c) => c.po_no),
        int('Label Qty', printed('labelQty')),
        text('Plate Ref', (c) => get(plateRef, c.plate_id), { width: 14 }),
        open('Plate', 'Plate Ref', PLATES, 'Ref'),
        text('Die Ref', dieOf, { width: 14 }), openDie,
        text('Shade Card Ref', (c) => get(shadeRef, c.shade_card_id), { width: 14 }),
        open('Shade Card', 'Shade Card Ref', SHADE, 'Ref'),
        text('Plate No', printed('plateNo'), { width: 11 }), text('Die Number', printed('dieNumber')),
        text('Label Size', printed('labelSize')), text('Cylinder', printed('cylinder'), { width: 10 }), text('Gap', printed('gap'), { width: 9 }),
        text('Material', (c) => printed('material')(c) ?? c.material, { width: 28, list: 'List_Material' }),
        num('Material Width', (c) => printed('materialWidth')(c) ?? c.material_width_mm),
        int('Metres', printed('metres')),
        int('Labels Per Roll', (c) => printed('labelsPerRoll')(c) ?? c.labels_per_roll), int('Metres Per Roll', printed('rollMetres')),
        text('Roll / Sheet', (c) => printed('rollSheet')(c) ?? c.roll_sheet, { width: 10, list: 'List_Form' }),
        text('Unwind', (c) => printed('direction')(c) ?? c.direction, { width: 12, list: 'List_Direction' }),
        text('Colours', printed('colors'), { width: 34 }), text('Varnish', printed('varnish'), { width: 14 }),
        date('Delivery Date', (c) => (c.details?.deliveryDate as string | null | undefined) ?? c.delivery_date),
        text('Note', printed('note'), { width: 30 }),
        text('Edit Asked', (c) => c.edit_request?.note, { width: 26 }),
        stamp('Issued At', (c) => c.issued_at), text('Issued By', (c) => c.issued_by),
        stamp('Accepted At', (c) => c.accepted_at), text('Accepted By', (c) => c.accepted_by), APP_ID,
      ],
    },
    {
      name: PLATES, rows: newestFirst(d.plates).sort(byPm), blank: 100, note: 'In PM code order, newest first, so all plates of one code sit together.',
      columns: [
        CHANGED,
        text('Ref', (p: Plate) => plateRef.get(p.id), { width: 14 }),
        text('Plate ID', (p) => p.plate_id, { width: 18 }),
        text('Party', (p) => p.party, { width: 24, list: 'List_Party' }),
        text('PM Code', (p) => p.pm_code),
        text('Item Name', (p) => p.item_name, { width: 38 }),
        text('Location', (p) => p.location, { width: 11 }),
        text('Height', (p) => p.across_size, { width: 10 }), text('Width', (p) => p.around_size, { width: 10 }),
        int('Cylinder', (p) => p.cylinder, { width: 10 }),
        int('Label Per Round', (p) => p.label_per_round, { width: 11 }),
        int('Height Ups', (p) => p.across_ups, { width: 9 }), num('Height Gap', (p) => p.across_gap, { width: 9 }),
        int('Width Ups', (p) => p.around_ups, { width: 9 }), num('Width Gap', (p) => p.around_gap, { width: 9 }),
        text('Material', (p) => p.material, { width: 24, list: 'List_Material' }),
        text('Roll / Sheet', (p) => p.roll_sheet, { width: 10, list: 'List_Form', strict: true }),
        text('Unwind', (p) => p.direction, { width: 12, list: 'List_Direction', strict: true }),
        int('Total Colours', (p) => p.total_colors, { width: 10 }), text('Colours', (p) => colours(p.colors), { width: 34 }),
        text('Die Ref', dieOf, { width: 14 }), openDie,
        open('Shade Card', 'PM Code', SHADE, 'PM Code', { pm: true }),
        open('Latest Order', 'PM Code', SEP, 'PM Code', { pm: true }),
        date('Plate Date', (p) => p.plate_date), stamp('Added', (p) => p.created_at), APP_ID,
      ],
    },
    {
      name: DIES, rows: newestFirst(d.dies), blank: 50,
      columns: [
        CHANGED,
        text('Ref', (r: Die) => dieRef.get(r.id), { width: 14 }),
        text('Status', (r) => r.status, { width: 11, list: 'List_DieStatus', strict: true }),
        text('Serial No', (r) => r.serial_no), text('Location', (r) => r.location, { width: 11 }),
        text('Job Name', (r) => r.job_name, { width: 34 }),
        text('Height', (r) => r.length, { width: 10 }), text('Width', (r) => r.width, { width: 10 }),
        int('Cylinder', (r) => r.cylinder, { width: 10 }), int('Label Per Round', (r) => r.ups, { width: 11 }),
        int('Height Ups', (r) => r.across_ups, { width: 9 }), num('Height Gap', (r) => r.across_gap, { width: 9 }),
        int('Width Ups', (r) => r.around_ups, { width: 9 }), num('Width Gap', (r) => r.around_gap, { width: 9 }),
        text('Material', (r) => r.material, { width: 24, list: 'List_Material' }),
        text('Corner', (r) => r.corner, { width: 12 }), text('Shape', (r) => r.shape, { width: 14 }),
        open('Plates', 'Ref', PLATES, 'Die Ref', { count: true }),
        date('Die Received On', (r) => r.die_received_on), date('Damage Date', (r) => r.damage_date),
        text('Damage Reason', (r) => r.damage_reason, { width: 26 }), stamp('Added', (r) => r.created_at), APP_ID,
      ],
    },
    {
      name: FLAT, rows: d.flatbedDies, blank: 50,
      columns: [
        CHANGED,
        text('Ref', (r: FlatbedDie) => flatRef.get(r.id), { width: 14 }),
        int('Serial No', (r) => r.serial_no, { width: 10 }), text('Location', (r) => r.location, { width: 11 }),
        text('Shape', (r) => r.shape), text('Corner', (r) => r.corner, { width: 12 }),
        text('Height', (r) => r.length, { width: 10 }), text('Width', (r) => r.width, { width: 10 }), text('Repeat Length', (r) => r.repeat_length),
        int('Ups', (r) => r.ups, { width: 8 }), text('Gap', (r) => r.gap, { width: 10 }),
        open('Plates', 'Ref', PLATES, 'Die Ref', { count: true }),
        date('Die Received On', (r) => r.die_received_on), stamp('Added', (r) => r.created_at), APP_ID,
      ],
    },
    {
      name: 'Cylinders', rows: d.cylinders, blank: 50,
      columns: [
        CHANGED,
        text('Serial No', (c: Cylinder) => c.serial_no), int('Teeth', (c) => c.teeth, { width: 9 }),
        num('Repeat Length (mm)', (c) => repeatLengthMm(c.teeth), { formula: ({ cell }) => `IF(${cell('Teeth')}="","",ROUND(${cell('Teeth')}*3.175,3))` }),
        text('Type', (c) => c.type, { width: 12, list: 'List_Cylinder', strict: true }),
        text('Manufacturer', (c) => c.manufacturer, { width: 24 }), date('Purchase Date', (c) => c.purchase_date), APP_ID,
      ],
    },
    {
      name: MACHINES, rows: d.machines.filter((m) => !m.is_retired), blank: 10,
      columns: [
        CHANGED,
        text('Machine', (m: Machine) => m.name, { width: 22 }), text('Location', (m) => m.location, { width: 18 }),
        text('Working', (m) => (m.is_active ? 'Yes' : 'No'), { width: 10, list: 'List_YesNo', strict: true }),
        int('Labels Per Hour', (m) => m.labels_per_hour),
        open('Queue', 'Machine', 'Machine Queue', 'Machine', { count: true }), APP_ID,
      ],
    },
    {
      name: 'Machine Queue', rows: d.queue.filter((q) => q.status !== 'done'), blank: 50, note: 'What is waiting or printing on each machine, in order.',
      columns: [
        CHANGED, ref('MQ', d.queue),
        text('Machine', (q: MachineQueueItem) => get(machines, q.machine_id)?.name, { width: 22 }), int('Position', (q) => q.position, { width: 10 }),
        text('Status', (q) => q.status, { width: 11, list: 'List_Queue', strict: true }), ...jobColumns((q) => q.job_id),
        stamp('Planned Start', (q) => q.est_start_at), stamp('Planned End', (q) => q.est_end_at), stamp('Started', (q) => q.started_at), APP_ID,
      ],
    },
    {
      name: SHADE, note: 'In PM code order, with the current card first.', blank: 50,
      rows: newestFirst(d.shadeCards).sort((a, b) => byPm(a, b) || Number(b.is_current) - Number(a.is_current)),
      columns: [
        CHANGED,
        text('Ref', (s: ShadeCard) => shadeRef.get(s.id), { width: 14 }),
        text('Shade Card Number', (s) => s.shade_card_number, { width: 13 }), text('Docket Number', (s) => s.docket_number, { width: 13 }),
        text('Party', (s) => s.party, { width: 24, list: 'List_Party' }), text('Product Name', (s) => s.product_name, { width: 38 }), text('PM Code', (s) => s.pm_code),
        text('Unit', (s) => s.unit, { width: 8, list: 'List_LineUnit' }),
        text('Status', (s) => s.status, { width: 18, list: 'List_Shade', strict: true }), text('Making Status', (s) => s.making_status, { width: 14, list: 'List_Making', strict: true }),
        int('Version', (s) => s.version, { width: 9 }), text('Current', (s) => (s.is_current ? 'Yes' : 'No'), { width: 9, list: 'List_YesNo', strict: true }),
        open('Plates', 'PM Code', PLATES, 'PM Code', { count: true, pm: true }), open('Latest Order', 'PM Code', SEP, 'PM Code', { pm: true }),
        date('Prepared', (s) => s.prepared_date), date('Sent To Party', (s) => s.sent_to_party_date),
        date('Received Back', (s) => s.received_back_date), date('Approved', (s) => s.approval_date),
        text('QNAP Path', (s) => s.qnap_path, { width: 26 }), text('Notes', (s) => s.notes, { width: 30 }), APP_ID,
      ],
    },
    {
      name: STOCK, rows: newestFirst(d.stock), blank: 50, note: 'Printed labels on the shelf.',
      columns: [
        CHANGED, ref('LS', d.stock),
        text('Kind', (s: LabelStock) => s.kind, { width: 12, list: 'List_Stock', strict: true }), int('Qty', (s) => s.qty), text('Location', (s) => s.location, { width: 12 }),
        text('Party', (s) => s.party, { width: 24, list: 'List_Party' }), text('Job Name', (s) => s.job_name, { width: 38 }),
        text('PO No', (s) => s.po_number), text('PM Code', (s) => s.pm_code), text('Job No', (s) => s.job_card_number, { width: 13 }), open('Job', 'Job No', JOBS, 'Job No'),
        open('Latest Order', 'PM Code', SEP, 'PM Code', { pm: true }),
        text('Dispatched', (s) => (s.is_dispatched ? 'Yes' : null), { width: 11, list: 'List_Yes' }), stamp('Dispatched At', (s) => s.dispatched_at),
        text('Remark', (s) => s.remark, { width: 30 }), stamp('Added', (s) => s.created_at), APP_ID,
      ],
    },
    {
      name: ROLLS, rows: d.rolls, blank: 100, note: 'Remaining adds up from the Paper Movements sheet: log what goes out there.',
      columns: [
        CHANGED,
        text('Roll', (r: PaperRoll) => r.ref, { width: 12 }),
        text('Material', (r) => get(bomMaterials, r.material_id)?.name, { width: 32, list: 'List_BomMaterial' }), num('Width (mm)', (r) => r.width_mm),
        num('Initial (m)', (r) => r.initial_meter),
        num('Remaining (m)', (r) => r.remaining_meter, {
          formula: ({ cell, col }) => {
            const mine = `--(${col(MOVES, 'Roll')}=${cell('Roll')})`;
            return `IF(${cell('Roll')}="","",IF(SUMPRODUCT(${mine})=0,${cell('Initial (m)')},SUMPRODUCT(${mine},${col(MOVES, 'Metres')})))`;
          },
        }),
        open('Movements', 'Roll', MOVES, 'Roll', { count: true }),
        text('Location', (r) => r.location, { width: 12 }), text('Supplier', (r) => r.supplier, { width: 20 }), text('Note', (r) => r.note, { width: 26 }),
        stamp('Received At', (r) => r.received_at), APP_ID,
      ],
    },
    {
      name: MOVES, rows: newestFirst(d.movements), blank: 200, note: 'Metres: type a minus for paper going out (issue), a plus for paper coming in (receive, return).',
      columns: [
        CHANGED, ref('MV', d.movements),
        text('Roll', (m: PaperStockMovement) => get(rolls, m.roll_id)?.ref, { width: 12 }), open('Open Roll', 'Roll', ROLLS, 'Roll'),
        text('Kind', (m) => m.kind, { width: 10, list: 'List_Move', strict: true }), num('Metres', (m) => m.meters),
        text('Sep. Line', (m) => lineNo(m.job_separation_id), { width: 13 }), open('Order Line', 'Sep. Line', SEP, 'Sr. No.'),
        text('Note', (m) => m.note, { width: 30 }), text('By', (m) => m.created_by), stamp('When', (m) => m.created_at), APP_ID,
      ],
    },
    {
      name: DISPATCH, rows: newestFirst(d.dispatch), blank: 200, note: 'Type the Sr. No. in Sep. Line and set State to Dispatched: the order’s Dispatched and Balance then update.',
      columns: [
        CHANGED, ref('DN', d.dispatch),
        text('State', (e: PendingDispatchNotification) => (e.removed_at ? 'Removed' : e.confirmed_at ? 'Dispatched' : 'Waiting for email'), { width: 18, list: 'List_Dispatch', strict: true }),
        text('Sep. Line', (e) => match(e.po_number, e.pm_code, e.line_id)?.sr_no, { width: 13 }), open('Order Line', 'Sep. Line', SEP, 'Sr. No.'),
        text('Party', (e) => e.party, { width: 24, list: 'List_Party' }), text('PO No', (e) => e.po_number), text('PM Code', (e) => e.pm_code),
        text('Job Name', (e) => e.job_name, { width: 38 }), int('Qty', (e) => e.qty),
        text('Full / Part', (e) => e.status, { width: 17, list: 'List_FullPart' }), text('Remark', (e) => e.remark, { width: 30 }),
        stamp('Entered', (e) => e.created_at), stamp('Counted From', (e) => e.confirmed_at), stamp('Team Email', (e) => e.internal_notified_at),
        text('Remove Reason', (e) => e.remove_reason, { width: 24 }), APP_ID,
      ],
    },
    {
      name: 'Releases', rows: d.schedules, blank: 50, note: 'Planned part deliveries of a job.',
      columns: [
        CHANGED, ref('RL', d.schedules), ...jobColumns((s) => s.job_id),
        int('Release', (s: DispatchSchedule) => s.release_number, { width: 9 }), int('Planned Qty', (s) => s.planned_qty), date('Planned Date', (s) => s.planned_date),
        int('Actual Qty', (s) => s.actual_qty), stamp('Actual Date', (s) => s.actual_date), text('Status', (s) => s.status, { list: 'List_Release', strict: true }),
        text('Notes', (s) => s.notes, { width: 30 }), APP_ID,
      ],
    },
    {
      name: 'Print Runs', rows: d.runs, blank: 50,
      columns: [
        CHANGED, ref('RN', d.runs), ...jobColumns((r) => r.job_id),
        int('Run', (r: PrintRun) => r.run_number, { width: 8 }), int('For Release', (r) => get(schedules, r.schedule_id)?.release_number, { width: 10 }),
        int('Qty This Run', (r) => r.qty_this_run), int('Qty Remaining After', (r) => r.qty_remaining_after),
        text('Stage', (r) => r.current_stage, { width: 18, list: 'List_RunStage', strict: true }), stamp('Started', (r) => r.started_at), stamp('Dispatched At', (r) => r.dispatched_at),
        text('QC Remark', (r) => r.qc_remark, { width: 26 }), text('Notes', (r) => r.notes, { width: 30 }), APP_ID,
      ],
    },
    {
      name: COSTS, rows: newestFirst(d.costings).filter((c) => lines.has(c.job_separation_id)), blank: 100,
      note: 'Type the Sr. No., material, width and metres: the order’s details, rate and expense fill themselves.',
      columns: [
        CHANGED,
        text('Sr. No.', (c: CostingRow) => lineNo(c.job_separation_id), { width: 13 }), open('Order Line', 'Sr. No.', SEP, 'Sr. No.'),
        fromLine('Party', 'Party', (l) => l?.party, text, { width: 24 }), fromLine('PO No', 'Po No', (l) => l?.po_no), fromLine('PM Code', 'PM Code', (l) => l?.pm_code),
        fromLine('Product', 'Material Name', (l) => l?.material_name, text, { width: 38 }),
        fromLine('Quantity', 'Quantity', (l) => l?.quantity, int), fromLine('Order Value', 'Order Value', (l) => l?.order_value, money),
        text('Material', (c) => priced(c).material?.name, { width: 32, list: 'List_BomMaterial' }),
        num('Width (mm)', (c) => c.material_width_mm), num('Running (m)', (c) => c.running_meter),
        money('Rate per sq m', (c) => priced(c).rate, { formula: lookup(BOM_MATERIALS, 'Rate per sq m', 'Material', 'Name') }),
        money('Expense', (c) => priced(c).expense, {
          formula: ({ cell }) => `IF(OR(N(${cell('Running (m)')})<=0,N(${cell('Width (mm)')})<=0,N(${cell('Rate per sq m')})<=0),"",ROUND(${cell('Running (m)')}*${cell('Width (mm)')}/1000*${cell('Rate per sq m')},2))`,
        }),
        money('Difference', (c) => priced(c).difference, {
          formula: ({ cell }) => `IF(OR(${cell('Expense')}="",${cell('Order Value')}=""),"",ROUND(${cell('Order Value')}-${cell('Expense')},2))`,
        }),
        { ...APP_ID, value: (c: CostingRow) => c.job_separation_id },
      ],
    },
    {
      name: 'BOM Requests', rows: newestFirst(d.requests), blank: 50,
      columns: [
        CHANGED,
        text('Ref', (r: BomMaterialRequest) => r.ref, { width: 12 }), text('Status', (r) => r.status, { width: 12, list: 'List_Request', strict: true }),
        text('Sr. No.', (r) => lineNo(r.job_separation_id), { width: 13 }), open('Order Line', 'Sr. No.', SEP, 'Sr. No.'),
        text('Material', (r) => r.material_name, { width: 32, list: 'List_BomMaterial' }), num('Width (mm)', (r) => r.material_width_mm), num('Running (m)', (r) => r.running_meter),
        money('Rate per sq m', (r) => r.rate_per_sqm), money('Expense', (r) => r.expense), money('Order Value', (r) => r.order_value),
        text('Message', (r) => r.message, { width: 30 }), text('Requested By', (r) => r.requested_by ?? r.requested_by_department), stamp('Requested At', (r) => r.created_at),
        text('Decision Note', (r) => r.decision_note, { width: 26 }), stamp('Decided At', (r) => r.decided_at),
        text('Order Ref', (r) => get(orders, r.order_id)?.ref, { width: 12 }), open('Order', 'Order Ref', 'BOM Orders', 'Ref'), APP_ID,
      ],
    },
    {
      name: 'BOM Orders', rows: newestFirst(d.orders), blank: 50, note: 'Paper bought.',
      columns: [
        CHANGED,
        text('Ref', (o: OrderRow) => o.ref, { width: 12 }), text('Status', (o) => o.status, { width: 12, list: 'List_PaperOrder', strict: true }),
        text('Material', (o) => o.material_name, { width: 32, list: 'List_BomMaterial' }), num('Width (mm)', (o) => o.width_mm), num('Ordered (m)', (o) => o.ordered_meter),
        num('Received (m)', (o) => o.received_meter), stamp('Received At', (o) => o.received_at), text('Ordered By', (o) => o.ordered_by), stamp('Ordered At', (o) => o.created_at), APP_ID,
      ],
    },
    {
      name: BOM_MATERIALS, rows: d.bomMaterials, blank: 30, note: 'Change a rate here and every costing that uses the material follows.',
      columns: [
        CHANGED,
        text('Name', (m: BomMaterial) => m.name, { width: 34 }), text('Specification', (m) => m.specification, { width: 30 }), money('Rate per sq m', (m) => m.rate_per_sqm),
        text('Active', (m) => (m.is_active ? 'Yes' : 'No'), { width: 9, list: 'List_YesNo', strict: true }),
        open('Rolls', 'Name', ROLLS, 'Material', { count: true }), APP_ID,
      ],
    },
    {
      name: ACCOUNTS, rows: d.accounts, blank: 50, note: 'Follow-ups: customers.',
      columns: [
        CHANGED,
        text('Account', (a: RegisterAccount) => a.name, { width: 28 }), text('Contact Name', (a) => a.contact_name, { width: 20 }), text('Contact Role', (a) => a.contact_role),
        text('Phone', (a) => a.phone), text('Email', (a) => a.email, { width: 26 }), text('Segment', (a) => a.segment), text('City', (a) => a.city),
        open('Deals', 'Account', DEALS, 'Account', { count: true }), text('Notes', (a) => a.notes, { width: 30 }), APP_ID,
      ],
    },
    {
      name: DEALS, rows: newestFirst(d.deals), blank: 50, note: 'Follow-ups: enquiries and quotations.',
      columns: [
        CHANGED, ref('DL', d.deals),
        text('Account', (x: RegisterDeal) => get(accounts, x.account_id)?.name, { width: 28 }), open('Open Account', 'Account', ACCOUNTS, 'Account'),
        text('Title', (x) => x.title, { width: 34 }), text('Stage', (x) => x.stage, { width: 12, list: 'List_DealStage', strict: true }), text('Status', (x) => x.status, { width: 10, list: 'List_DealStatus', strict: true }),
        text('Owner', (x) => x.owner), text('Qty', (x) => x.qty), money('Value', (x) => x.value), text('Substrate', (x) => x.substrate),
        text('Next Action', (x) => x.next_action, { width: 28 }), date('Next Action Date', (x) => x.next_action_date), text('Lost Reason', (x) => x.lost_reason, { width: 24 }), APP_ID,
      ],
    },
    {
      name: 'Follow-up Log', rows: newestFirst(d.activities), blank: 50,
      columns: [
        CHANGED, ref('AC', d.activities),
        text('Account', (a: RegisterActivity) => get(accounts, a.account_id)?.name, { width: 28 }), open('Open Account', 'Account', ACCOUNTS, 'Account'),
        text('Deal', (a) => get(deals, a.deal_id)?.title, { width: 34 }), date('Date', (a) => a.date), text('Type', (a) => a.type), text('By', (a) => a.by),
        text('Note', (a) => a.note, { width: 44 }), APP_ID,
      ],
    },
    {
      name: 'Job Notes', rows: newestFirst(d.notes), blank: 100,
      columns: [
        CHANGED, ref('NT', d.notes), ...jobColumns((n) => n.job_id),
        text('Stage', (n: StageComment) => n.stage, { width: 20, list: 'List_Stage' }), text('Note', (n) => n.comment, { width: 60 }),
        text('By', (n) => n.created_by_email ?? n.created_by, { width: 24 }), stamp('When', (n) => n.created_at), APP_ID,
      ],
    },
    {
      name: 'Prepress To-do', rows: d.todos, blank: 50,
      columns: [
        CHANGED, ref('TD', d.todos),
        text('Task', (t: PrepressTodo) => t.task, { width: 70 }), stamp('Marked Read At', (t) => t.marked_read_at), stamp('Added', (t) => t.created_at), APP_ID,
      ],
    },
    {
      name: 'Parties', rows: d.parties, blank: 50,
      columns: [
        CHANGED,
        text('Party', (p: Party) => p.name, { width: 34 }), open('Orders', 'Party', SEP, 'Party', { count: true }), open('All Plates', 'Party', PLATES, 'Party', { count: true }), APP_ID,
      ],
    },
    {
      name: 'Party Contacts', rows: d.contacts, blank: 50,
      columns: [
        CHANGED, ref('PC', d.contacts),
        text('Party', (c: PartyContact) => c.party, { width: 34, list: 'List_Party' }), text('Contact Name', (c) => c.contact_name, { width: 22 }),
        text('Email', (c) => c.email, { width: 28 }), text('WhatsApp', (c) => c.whatsapp), APP_ID,
      ],
    },
  ];
}

function dropdowns(d: BackupData): Record<string, readonly string[]> {
  return {
    List_Changed: ['New', 'Edited', 'Entered in app'], List_Yes: ['Yes'], List_YesNo: ['Yes', 'No'],
    List_Stage: STAGES, List_RunStage: RUN_STAGES, List_JobType: ['New', 'Repeat', 'Artwork Changed'], List_Method: PRINTING_METHODS,
    List_Unit: list(d.units.map((u) => u.name)), List_LineUnit: ['1', '2', '1&2'],
    // These two are free text in the app; the usual answers are offered, anything may be typed.
    List_JcStatus: ['DONE', 'N/A'], List_AwSent: ['N/A', 'KAROMI', 'REPEAT', 'DONE'],
    List_CardState: Object.values(JOB_CARD_STATE).map((s) => s.label), List_Form: ['ROLL', 'SHEET'], List_Direction: DIRECTIONS,
    List_DieStatus: DIE_STATUSES, List_Cylinder: CYLINDER_TYPES, List_Queue: ['queued', 'printing', 'done'],
    List_Shade: SHADE_CARD_STATUSES, List_Making: MAKING_STATUSES, List_Stock: STOCK_KINDS,
    List_Move: ['receive', 'issue', 'return', 'adjust'], List_Dispatch: ['Dispatched', 'Waiting for email', 'Removed'], List_FullPart: ['Dispatched', 'Partial Dispatch'],
    List_Release: ['Pending', 'In Progress', 'Dispatched'], List_Request: ['pending', 'ordered', 'declined', 'cancelled'],
    List_PaperOrder: ['ordered', 'received', 'cancelled'], List_DealStage: ['enquiry', 'artwork', 'quotation', 'approval', 'po'], List_DealStatus: ['open', 'won', 'lost'],
    List_Party: list(d.parties.map((p) => p.name)), List_Material: list(d.materials.map((m) => m.name)), List_BomMaterial: list(d.bomMaterials.map((m) => m.name)),
  };
}

// ── Home ──────────────────────────────────────────────────────

/** The app's menu, in its order. Every record sheet is listed here once. */
const MENU: [group: string, pages: [sheet: string, what: string][]][] = [
  ['Orders', [[SEP, 'Every order line, with its job card, plates and shade card'], [JOBS, 'The Dashboard: jobs and their stage'], ['Job Notes', 'Notes written on jobs'], ['Prepress To-do', 'The Prepress checklist']]],
  ['Production', [[CARDS, 'Job cards, with their plate, die and shade card'], [MACHINES, 'Machines and whether they are working'], ['Machine Queue', 'What each machine prints next'], [PLATES, 'Plates, their rack and their die'], [DIES, 'Roto dies'], [FLAT, 'Flatbed dies'], ['Cylinders', 'Press cylinders']]],
  ['Shade cards and stock', [[SHADE, 'Shade cards and their approval'], [STOCK, 'Printed labels on the shelf'], [ROLLS, 'Paper rolls and metres left'], [MOVES, 'Paper received, issued and returned']]],
  ['Dispatch', [[DISPATCH, 'What has gone out, against which order line'], ['Releases', 'Planned part deliveries'], ['Print Runs', 'Print runs of a job']]],
  ['Bill of Material', [[COSTS, 'Order value against paper cost'], ['BOM Requests', 'Paper asked for'], ['BOM Orders', 'Paper bought'], [BOM_MATERIALS, 'Materials and rates']]],
  ['Customers', [['Parties', 'Party names'], ['Party Contacts', 'Emails and phone numbers'], [ACCOUNTS, 'Follow-ups: customers'], [DEALS, 'Follow-ups: enquiries'], ['Follow-up Log', 'Follow-ups: calls and visits']]],
];

const HOW_TO = [
  'Keep ONE shared copy of this file. Two copies edited apart cannot be joined again.',
  'To add a record, open its page and click "+ Add a row". Type in the first empty row.',
  'Columns with a grey heading work themselves out. Do not type in them.',
  'Whatever you add or change, set its Changed column to New or Edited. The row turns yellow.',
  'When the app is back, filter Changed on each page, enter those rows in the app, then set them to Entered in app.',
  'The app gives its own Sr. No. and job card numbers, so a number made up here may change when it is entered.',
  'Not in this file: messages, the activity log, old shade card statuses, artwork pictures, logins and permissions.',
];

function homeSheet(sheets: Map<string, RecordSheet>, company: string, at: Date): FreeSheet {
  const cells: Record<string, Cell> = {
    B1: { v: company, s: 'title' },
    B2: { v: 'Offline copy. Data as of', s: 'muted' }, C2: { v: excelTimestamp(at.toISOString()), s: 'datetime' },
    B4: { v: 'Find a job →', s: 'bigLink' }, C4: { v: 'Type a Sr. No., PO number, PM code, party or item and see everything about it', s: 'body' },
    B6: { v: 'Page', s: 'header' }, C6: { v: 'What is in it', s: 'header' }, D6: { v: 'Records', s: 'header' }, E6: { v: 'Still to enter in app', s: 'header' },
  };
  const links: Record<string, string> = { B4: "'Find'!B3" };
  let r = 7;
  for (const [group, pages] of MENU) {
    for (const c of ['B', 'C', 'D', 'E']) cells[`${c}${r}`] = { v: c === 'B' ? group : '', s: 'section' };
    r++;
    for (const [name, what] of pages) {
      const s = sheets.get(name)!;
      const changed = columnRange(s, 'Changed');
      cells[`B${r}`] = { v: name, s: 'link' };
      links[`B${r}`] = `'${name}'!B${FIRST_ROW}`;
      cells[`C${r}`] = { v: what, s: 'text' };
      cells[`D${r}`] = { f: `COUNTA(${columnRange(s, s.columns[1].header)})`, v: s.rows.length, s: 'int' };
      cells[`E${r}`] = { f: `COUNTIF(${changed},"New")+COUNTIF(${changed},"Edited")`, v: 0, s: 'int' };
      r++;
    }
  }
  cells[`B${r}`] = { v: 'Total', s: 'section' };
  cells[`C${r}`] = { v: '', s: 'section' };
  const total = Array.from(sheets.values()).reduce((n, s) => n + s.rows.length, 0);
  for (const c of ['D', 'E']) cells[`${c}${r}`] = { f: `SUM(${c}7:${c}${r - 1})`, v: c === 'D' ? total : 0, s: 'section' };
  r += 2;
  for (const c of ['B', 'C', 'D', 'E']) cells[`${c}${r}`] = { v: c === 'B' ? 'Working from this file' : '', s: 'section' };
  r++;
  HOW_TO.forEach((line, i) => { cells[`B${r++}`] = { v: `${i + 1}. ${line}`, s: 'body' }; });
  return { name: 'Home', free: true, cells, links, widths: [3, 30, 72, 14, 22], active: 'B4', heights: { 1: 34, 4: 24, 6: 22 } };
}

// ── Find ──────────────────────────────────────────────────────
// Plain MATCH and INDEX, no FILTER or XLOOKUP, so it works in every Excel.
// Column N (hidden) holds the row each result came from: a row's search
// starts just below the previous hit.

function findSheet(sheets: Map<string, RecordSheet>): FreeSheet {
  const sheet = (name: string) => sheets.get(name)!;
  const idx   = (name: string, header: string) => columnIndex(sheet(name), header);
  const range = (name: string, header: string) => columnRange(sheet(name), header);
  const cells: Record<string, Cell> = {
    A1: { v: '← Home', s: 'bigLink' }, B1: { v: 'Find a job', s: 'title' },
    A3: { v: 'Search', s: 'section' }, B3: { v: '', s: 'input' },
    C3: { v: 'Sr. No., PO number, PM code, party or item name. Use * for part of it, like *6407 or CENT*', s: 'muted' },
    A4: { v: 'Show line', s: 'section' }, B4: { v: '1', s: 'input' },
  };
  const has = (header: string) => `ISNUMBER(MATCH($N$3,${range(SEP, header)},0))`;

  // N3: the search. N4: which Job Separation column it was found in.
  cells.N3 = { f: 'TRIM($B$3)&""', v: '' };
  cells.N4 = {
    f: `IF($N$3="",0,${['Sr. No.', 'Po No', 'PM Code', 'Party', 'Material Name'].reduceRight((no, h) => `IF(${has(h)},${idx(SEP, h)},${no})`, '0')})`,
    v: 0,
  };

  let r = 6;
  const section = (title: string, name: string, key: string, column: string, size: number, headers: string[]) => {
    const s = sheet(name), rows = lastRow(s) - FIRST_ROW + 1;
    const block = `'${name}'!$A$${FIRST_ROW}:$${colName(s.columns.length)}$${lastRow(s)}`;
    const first = r + 2, last = first + size - 1;
    const hits = `$N$${first}:$N$${last}`;
    cells[`A${r}`] = { f: `"${title} ("&COUNT(${hits})&IF(COUNT(${hits})=${size}," or more: open the page and filter it","")&")"`, v: `${title} (0)`, s: 'section' };
    for (let c = 2; c <= 12; c++) cells[`${colName(c)}${r}`] = { v: '', s: 'section' };
    cells[`A${r + 1}`] = { v: name === SEP ? 'Line' : 'Page', s: 'header' };
    for (let i = 0; i < 11; i++) cells[`${colName(i + 2)}${r + 1}`] = { v: headers[i] ?? '', s: 'header' };
    for (let i = 0; i < size; i++) {
      const row = first + i, hit = `$N${row}`;
      const from = i === 0 ? '0' : `$N${row - 1}`;
      const search = `IFERROR(${from}+MATCH(${key},INDEX(${block},${from}+1,${column}):INDEX(${block},${rows},${column}),0),"")`;
      cells[`N${row}`] = { f: `IF(OR(${key}="",${i === 0 ? `${column}=0` : `${from}=""`}),"",${search})`, v: '' };
      cells[`A${row}`] = { f: `IF(${hit}="","",HYPERLINK("#'${name}'!B"&(${hit}+${FIRST_ROW - 1}),${name === SEP ? `"${i + 1}. Open →"` : '"Open →"'}))`, v: '', s: 'link' };
      headers.forEach((h, j) => {
        const value = `INDEX(${range(name, h)},${hit})`;
        const kind = s.columns[columnIndex(s, h) - 1].kind ?? 'text';
        cells[`${colName(j + 2)}${row}`] = { f: `IF(${hit}="","",IF(${value}="","",${value}))`, v: '', s: kind === 'text' ? 'num' : kind };
      });
    }
    r = last + 2;
    return `$N$${first}:$N$${last}`;
  };

  const lineHits = section('Order lines', SEP, '$N$3', '$N$4', 12,
    ['Sr. No.', 'Party', 'Po No', 'Po Date', 'PM Code', 'Material Name', 'Quantity', 'Dispatched', 'Balance', 'Job Card Status', 'Cancelled']);

  // O3: the chosen line's row. O4: its Sr. No. O5: the PM code everything below is found by;
  // with no order line, the search itself may be a job card, a job or an old plate's code.
  cells.O3 = { f: `IFERROR(INDEX(${lineHits},IF($B$4="",1,VALUE($B$4))),"")`, v: '' };
  cells.O4 = { f: `IF($O$3="","",INDEX(${range(SEP, 'Sr. No.')},$O$3)&"")`, v: '' };
  const pmOf = (name: string, header: string, otherwise: string) =>
    `IFERROR(INDEX(${range(name, 'PM Code')},MATCH($N$3,${range(name, header)},0))&"",${otherwise})`;
  cells.N5 = { f: `IF($O$3="",${pmOf(CARDS, 'Number', pmOf(JOBS, 'Job No', '$N$3'))},INDEX(${range(SEP, 'PM Code')},$O$3)&"")`, v: '' };
  cells.O5 = { f: 'IF(OR($N$5="",ISNUMBER(MATCH($N$5,NoCode,0))),"",$N$5)', v: '' };
  const pick = 'Choose which order line the sections below are about';
  cells.C4 = {
    f: `IF($N$3="","${pick}",IF($O$3="",IF($N$4=0,"No order line has this. Below: anything else found under it","There is no line "&$B$4&" in the list"),"Below: everything for "&$O$4&IF($O$5="",", which has no PM code",", PM code "&$O$5)))`,
    v: pick, s: 'muted',
  };

  // Job cards: by the order line, else by PM code.
  cells.O6 = { f: 'IF($O$4="",$O$5,$O$4)', v: '' };
  cells.P6 = { f: `IF($O$4="",${idx(CARDS, 'PM Code')},${idx(CARDS, 'Sep. Line')})`, v: 0 };
  section('Job cards', CARDS, '$O$6', '$P$6', 4, ['Number', 'State', 'Plate No', 'Die Number', 'Label Size', 'Material', 'Material Width', 'Metres', 'Labels Per Roll', 'Unwind', 'Colours']);
  const byPmCode = (name: string) => String(idx(name, 'PM Code'));
  section('Plates', PLATES, '$O$5', byPmCode(PLATES), 10, ['Ref', 'Party', 'Location', 'Height', 'Width', 'Item Name', 'Cylinder', 'Label Per Round', 'Material', 'Die Ref', 'Colours']);
  section('Shade cards', SHADE, '$O$5', byPmCode(SHADE), 6, ['Ref', 'Party', 'Shade Card Number', 'Docket Number', 'Status', 'Product Name', 'Making Status', 'Current', 'Version', 'Approved', 'Notes']);
  section('Dispatched', DISPATCH, '$O$4', String(idx(DISPATCH, 'Sep. Line')), 8, ['Ref', 'Party', 'PO No', 'State', 'PM Code', 'Job Name', 'Qty', 'Full / Part', 'Counted From', 'Remark']);
  section('Jobs on the Dashboard', JOBS, '$O$5', byPmCode(JOBS), 4, ['Job No', 'Party', 'PO No', 'Status', 'PM Code', 'Job Name', 'Label Qty', 'Remaining Qty', 'Delivery Date', 'Printing Unit', 'Notes']);
  section('Labels on the shelf', STOCK, '$O$5', byPmCode(STOCK), 4, ['Ref', 'Party', 'Location', 'Kind', 'PM Code', 'Job Name', 'Qty', 'PO No', 'Dispatched', 'Remark']);

  return {
    name: 'Find', free: true, cells, links: { A1: "'Home'!A1" }, merge: ['C3:L3', 'C4:L4'], active: 'B3',
    widths: [13, 26, 22, 17, 15, 17, 36, 15, 15, 17, 18, 26, 3, 9, 9, 9], hiddenColumns: [14, 15, 16], heights: { 1: 30, 3: 24, 4: 24 },
  };
}

// ── All together ──────────────────────────────────────────────

export function buildBackup(data: BackupData, company: string, at: Date = new Date()): { file: Buffer; records: number } {
  const records = recordSheets(data);
  const byName  = new Map(records.map((s) => [s.name, s]));
  const ordered = MENU.flatMap(([, pages]) => pages.map(([name]) => byName.get(name)!));
  if (ordered.length !== records.length) throw new Error('A sheet is missing from the Home menu');
  const sheets: AnySheet[] = [homeSheet(byName, company, at), findSheet(byName), ...ordered];
  return { file: createWorkbook(sheets, dropdowns(data), at), records: records.reduce((n, s) => n + s.rows.length, 0) };
}
