import { describe, it, expect } from 'vitest';
import { DATA_VERSION_TABLES } from './dataVersions';

describe('change-aware refresh', () => {
  it('watches the same tables the migrations put triggers on (075 + 085)', () => {
    expect([...DATA_VERSION_TABLES].sort()).toEqual([
      'bom_costings', 'bom_material_orders', 'bom_material_requests',
      'bom_materials', 'job_separations', 'paper_stock_movements',
      'pending_dispatch_notifications',
    ]);
  });
});
