// src/lib/dataVersions.ts
// ============================================================
// The tables with a change counter (migrations 075, 085). Pages hear a
// counter move over Realtime (hooks/useRefetchOnChange.ts, migration 119).
// ============================================================

/** Must match the trigger list in supabase/migrations/075_data_versions.sql (+ 085). */
export const DATA_VERSION_TABLES = [
  'job_separations', 'bom_costings', 'bom_materials',
  'bom_material_requests', 'bom_material_orders', 'paper_stock_movements',
  'pending_dispatch_notifications',
] as const;
export type DataVersionTable = typeof DATA_VERSION_TABLES[number];
