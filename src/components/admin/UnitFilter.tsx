import { cn } from '@/lib/utils';

/** '' is every unit; '1' / '2' include the shared '1&2' records. */
export type UnitChoice = '' | '1' | '2';

/** One tap per unit, the current one filled. "1&2" is shared work, so it shows
 *  under Unit 1 and Unit 2 alike. Used by Job Separation and Shade Cards. */
export default function UnitFilter({ value, onChange, noun, className }: {
  value: UnitChoice;
  onChange: (unit: UnitChoice) => void;
  /** What is being filtered, for the tooltip: "lines", "cards". */
  noun: string;
  className?: string;
}) {
  return (
    <div role="group" aria-label="Unit" className={cn('flex shrink-0 rounded-xl border border-brand-border bg-white p-0.5', className)}>
      {([['', 'All'], ['1', 'Unit 1'], ['2', 'Unit 2']] as const).map(([unit, label]) => (
        <button
          key={label}
          type="button"
          aria-pressed={value === unit}
          onClick={() => onChange(unit)}
          title={unit ? `Unit ${unit} ${noun}, plus those shared by both units` : 'Every unit'}
          className={cn(
            'min-h-10 [@media(pointer:coarse)]:min-h-11 whitespace-nowrap rounded-[10px] px-2.5 sm:px-3 text-sm font-medium transition-colors',
            value === unit ? 'bg-brand-ink text-white' : 'text-brand-ink hover:bg-brand-surface-alt',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
