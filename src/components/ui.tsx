import type { ReactNode } from 'react';

/** Small shared pieces of the side panel: a card, a switch row, a fold. */

export function Card({
  title,
  aside,
  tone,
  children,
}: {
  title?: string;
  aside?: ReactNode;
  /** `attention`: something here waits for the person. */
  tone?: 'attention';
  children: ReactNode;
}) {
  return (
    <section
      className={`rounded-lg border p-3 text-xs ${
        tone === 'attention'
          ? 'border-amber-400 bg-amber-50 dark:border-amber-600 dark:bg-amber-950/40'
          : 'border-neutral-200 dark:border-neutral-800'
      }`}
    >
      {title || aside ? (
        <div className="mb-2 flex items-center justify-between gap-2">
          {title ? <h2 className="text-sm font-semibold">{title}</h2> : <span />}
          {aside}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** A switch with what it does in one line under its name. */
export function SwitchRow({
  label,
  hint,
  checked,
  disabled,
  warn,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  /** Amber when on: this one lets something act. */
  warn?: boolean;
  onChange: () => void;
}) {
  return (
    <label
      className={`flex items-start justify-between gap-3 ${disabled ? 'opacity-50' : 'cursor-pointer'}`}
    >
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-neutral-500">{hint}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className={`mt-0.5 size-4 shrink-0 ${warn ? 'accent-amber-500' : 'accent-primary'}`}
      />
    </label>
  );
}

/** Detail that is there when wanted and out of the way otherwise. */
export function Fold({
  summary,
  name,
  open,
  children,
}: {
  summary: string;
  /** Names the fold for tests and styling (`data-fold`). */
  name?: string;
  /** Opens it (a closed one stays as the person left it). */
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details data-fold={name} open={open || undefined} className="group">
      <summary className="cursor-pointer list-none text-neutral-500 select-none hover:text-neutral-800 dark:hover:text-neutral-200">
        <span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>
        {summary}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}
