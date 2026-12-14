// src/lib/constants/features.ts
// Every feature permission a department (or, as an exception, one person —
// migration 121) can be given, with the words the admin screens show for it.
// The Departments and Team pages both list from here.

// Each *_delete (migration 122) sits right after its area's edit permission;
// deleting also needs that edit permission.
export const FEATURES: { key: string; label: string }[] = [
  { key: 'printing_edit',                 label: 'Set printing method' },
  { key: 'job_detail_edit',                label: 'Edit job details' },
  { key: 'job_delete',                     label: 'Delete jobs' },
  { key: 'stock_view',                     label: 'See label stock' },
  { key: 'stock_edit',                     label: 'Manage label stock (add, edit, dispatch)' },
  { key: 'stock_delete',                   label: 'Delete label stock' },
  { key: 'dispatch_notifications',         label: 'Send dispatch emails' },
  { key: 'dispatch_notifications_delete',  label: 'Remove dispatch entries' },
  { key: 'dispatch_qty_view',              label: 'See dispatched quantities on Job Separation' },
  { key: 'dispatch_qty_edit',              label: 'Add dispatched quantities on Job Separation (includes seeing them)' },
  { key: 'box_slip_print',                 label: 'Print box slips' },
  { key: 'roll_slip_print',                label: 'Print roll slips' },
  { key: 'party_contacts_manage',          label: 'Manage party contacts' },
  { key: 'party_contacts_delete',          label: 'Delete party contacts' },
  { key: 'dies_plates_edit',               label: 'Manage dies & plates' },
  { key: 'dies_plates_delete',             label: 'Delete dies & plates' },
  { key: 'cylinders_edit',                 label: 'Manage cylinders' },
  { key: 'cylinders_delete',               label: 'Delete cylinders' },
  { key: 'shade_card_manage',              label: 'Manage shade cards' },
  { key: 'shade_card_delete',              label: 'Delete shade cards' },
  { key: 'job_separation_edit',            label: 'Manage job separation' },
  { key: 'job_separation_delete',          label: 'Job Separation: cancel lines, delete parties & materials' },
  { key: 'job_card_edit',                  label: 'Make & edit job cards (everyone can view)' },
  { key: 'job_card_delete',                label: 'Delete job cards' },
  { key: 'job_card_accept',                label: 'Accept job cards for production (an accepted card is locked; only Admin can cancel)' },
  { key: 'job_separation_total_view',      label: 'See money totals (Job Separation total, BOM totals, paper stock value)' },
  { key: 'prepress_todo_manage',           label: 'Manage Prepress Todo checklist' },
  { key: 'prepress_todo_delete',           label: 'Delete Prepress Todo items' },
  { key: 'meter_calculator_use',           label: 'Use Meter Calculator' },
  { key: 'register_manage',                label: 'Access Register (Follow-ups)' },
  { key: 'register_view',                  label: 'See Register (Follow-ups) without changing it' },
  { key: 'register_delete',                label: 'Delete Register accounts & deals' },
  { key: 'bom_use',                        label: 'Access Bill of Material (cost jobs, request material)' },
  { key: 'bom_decide',                     label: 'Answer BOM requests & manage material rates' },
  { key: 'bom_delete',                     label: 'Delete BOM materials & requests' },
  { key: 'bom_rates_view',                 label: 'See material rates (₹/m², expense, stock value)' },
  { key: 'paper_stock_manage',             label: 'Manage paper stock (receive, adjust rolls)' },
  { key: 'paper_stock_delete',             label: 'Delete paper rolls' },
  { key: 'notification_recipients_manage', label: 'Manage Dispatch Alerts recipients' },
  { key: 'notification_recipients_delete', label: 'Remove Dispatch Alerts recipients' },
  { key: 'team_manage',                    label: 'Manage team logins' },
  { key: 'export_data',                    label: 'Run data export' },
  { key: 'delivery_date_edit',             label: 'Edit delivery date' },
  { key: 'slitting_confirm',               label: 'Confirm slitting' },
  { key: 'print_run_manage',               label: 'Manage print runs' },
  { key: 'machine_board_manage',           label: 'Manage machine board' },
  { key: 'machine_board_delete',           label: 'Delete machines' },
  { key: 'po_closed_override',             label: 'Override PO Closed' },
  { key: 'printing_units_edit',            label: 'Add & edit printing units' },
  { key: 'printing_units_delete',          label: 'Delete printing units' },
];

/**
 * The areas people keep records in, each with an edit and a delete
 * permission (delete needs edit), and for some a "see it" permission.
 * Unticking one for a person unticks the ones after it (see → edit → delete).
 */
export type Area = { key: string; label: string; view?: string; edit: string; del: string };

export const AREAS: Area[] = [
  { key: 'job_separation',  label: 'Job Separation (lines, parties, materials)', edit: 'job_separation_edit', del: 'job_separation_delete' },
  { key: 'jobs',            label: 'Jobs',                                 edit: 'job_detail_edit',        del: 'job_delete' },
  { key: 'job_cards',       label: 'Job cards',                            edit: 'job_card_edit',          del: 'job_card_delete' },
  { key: 'dies_plates',     label: 'Plates & dies (roto and flatbed)',     edit: 'dies_plates_edit',       del: 'dies_plates_delete' },
  { key: 'cylinders',       label: 'Cylinders',                            edit: 'cylinders_edit',         del: 'cylinders_delete' },
  { key: 'shade_cards',     label: 'Shade cards',                          edit: 'shade_card_manage',      del: 'shade_card_delete' },
  { key: 'stock',           label: 'Label stock',  view: 'stock_view',     edit: 'stock_edit',             del: 'stock_delete' },
  { key: 'paper_stock',     label: 'Paper stock',                          edit: 'paper_stock_manage',     del: 'paper_stock_delete' },
  { key: 'bom',             label: 'Bill of Material: rates & requests',   edit: 'bom_decide',             del: 'bom_delete' },
  { key: 'dispatch_emails', label: 'Dispatch emails',                      edit: 'dispatch_notifications', del: 'dispatch_notifications_delete' },
  { key: 'party_contacts',  label: 'Party contacts',                       edit: 'party_contacts_manage',  del: 'party_contacts_delete' },
  { key: 'alert_recipients',label: 'Dispatch Alerts recipients',           edit: 'notification_recipients_manage', del: 'notification_recipients_delete' },
  { key: 'prepress_todo',   label: 'Prepress Todo',                        edit: 'prepress_todo_manage',   del: 'prepress_todo_delete' },
  { key: 'register',        label: 'Follow-ups (Register)', view: 'register_view', edit: 'register_manage', del: 'register_delete' },
  { key: 'machine_board',   label: 'Machine board',                        edit: 'machine_board_manage',   del: 'machine_board_delete' },
  { key: 'printing_units',  label: 'Printing units',                       edit: 'printing_units_edit',    del: 'printing_units_delete' },
];

export type AreaKey = (typeof AREAS)[number]['key'];
