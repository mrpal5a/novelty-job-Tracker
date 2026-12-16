// src/lib/recycleBin.ts
// ============================================================
// What the Recycle Bin holds and what each record is called. Admin only. The
// copying and the putting back are database functions (migration 124).
// ============================================================

export const RECYCLE_DAYS = 30;

/** Every table with the recycle_delete trigger. */
export const RECYCLE_TABLES: Record<string, string> = {
  job_separations:                  'Order line',
  parties:                          'Party',
  materials:                        'Material',
  jobs:                             'Job',
  job_cards:                        'Job card',
  plates:                           'Plate',
  dies:                             'Die',
  flatbed_dies:                     'Flatbed die',
  cylinders:                        'Cylinder',
  shade_cards:                      'Shade card',
  label_stock:                      'Label stock',
  paper_rolls:                      'Paper roll',
  bom_materials:                    'BOM material',
  bom_material_requests:            'Material request',
  pending_dispatch_notifications:   'Dispatch entry',
  party_contacts:                   'Party contact',
  internal_notification_recipients: 'Email recipient',
  prepress_todos:                   'Prepress task',
  register_accounts:                'Account',
  register_deals:                   'Enquiry',
  machines:                         'Machine',
  machine_queue_items:              'Machine queue item',
  printing_units:                   'Printing unit',
  stage_comments:                   'Note',
  departments:                      'Department',
};

export type RecycleItem = {
  id:         number;
  deleted_at: string;
  actor_name: string | null;
  table_name: string;
  label:      string | null;
  extra:      number;
};

/** Whole days before it is removed for good; the last day reads 1. */
export function daysLeft(deletedAt: string, now = Date.now()): number {
  return Math.max(1, Math.ceil((Date.parse(deletedAt) - now) / 86_400_000 + RECYCLE_DAYS));
}

/** recycle_restore's refusals in words; null = an unexpected failure. */
export function restoreRefusal(
  e: { code?: string; details?: string | null }, tableName: string,
): { error: string; status: number } | null {
  const name = RECYCLE_TABLES[tableName]?.toLowerCase() ?? 'record';
  if (e.code === 'RB001') return { error: 'This item is no longer in the Recycle Bin. It may already be restored.', status: 404 };
  if (e.code === 'RB002') {
    const parent = RECYCLE_TABLES[e.details ?? '']?.toLowerCase() ?? 'record';
    return { error: `The ${parent} this ${name} belongs to is deleted. Restore that ${parent} first.`, status: 409 };
  }
  if (e.code === '23505') {
    // Ids mean nothing to a person, and some rules are on two of them.
    const key = /=\((.*)\) already exists/.exec(e.details ?? '')?.[1];
    const used = key && !/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(key) ? key : null;
    return { error: `Another record already uses ${used ? `"${used}"` : `this ${name}'s number or name`}. Change that one first, then restore.`, status: 409 };
  }
  return null;
}
