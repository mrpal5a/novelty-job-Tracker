// src/components/admin/Pill.tsx
// The on/off pills the Departments and Person permissions pages pick
// stages with, and the labelled row that holds them.

import { cn } from '@/lib/utils';

export function PillGroup({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5">
      <span className="text-[10px] font-medium uppercase tracking-[0.025em] text-brand-muted">{label}</span>
      <div className="flex flex-wrap gap-2">{children}</div>
      {hint && <p className="text-xs text-brand-muted">{hint}</p>}
    </div>
  );
}

export function Pill({
  on, disabled, onClick, role, children,
}: {
  on: boolean;
  disabled?: boolean;
  onClick: () => void;
  role?: 'radio';
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role={role}
      aria-pressed={role ? undefined : on}
      aria-checked={role ? on : undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'inline-flex min-h-10 items-center rounded-full border px-3 text-[13px] font-medium transition-colors disabled:cursor-not-allowed',
        on ? 'border-brand-primary bg-brand-primary text-white' : 'border-brand-border bg-white text-brand-muted hover:text-brand-ink',
        disabled && on && 'opacity-60',
      )}
    >
      {children}
    </button>
  );
}
