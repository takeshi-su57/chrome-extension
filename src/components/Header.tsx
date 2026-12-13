import iconUrl from '@/assets/icon.svg';

export type HeaderState = { tone: 'ok' | 'off' | 'problem' | 'checking'; label: string };

const DOT: Record<HeaderState['tone'], string> = {
  ok: 'bg-primary',
  off: 'bg-neutral-400',
  problem: 'bg-red-500',
  checking: 'bg-neutral-400 animate-pulse',
};

export function Header({
  title,
  subtitle,
  state,
}: {
  title: string;
  subtitle?: string;
  /** Whether the extension reaches LuckyPlans, in a word. */
  state?: HeaderState;
}) {
  return (
    <header className="flex items-center gap-2 border-b border-neutral-200 px-4 py-3 dark:border-neutral-800">
      <img src={iconUrl} alt="" className="size-6 rounded" />
      <div className="min-w-0 flex-1">
        <h1 className="text-base leading-tight font-semibold">{title}</h1>
        {subtitle ? <p className="truncate text-xs text-neutral-500">{subtitle}</p> : null}
      </div>
      {state ? (
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-300">
          <span className={`size-2 rounded-full ${DOT[state.tone]}`} aria-hidden />
          {state.label}
        </span>
      ) : null}
    </header>
  );
}
