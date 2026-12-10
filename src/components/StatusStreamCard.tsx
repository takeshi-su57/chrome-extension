import { useStatusStream } from './useStatusStream';

const STATE_LABEL = {
  idle: 'Stopped',
  connecting: 'Connecting…',
  streaming: 'Live',
  error: 'Error',
} as const;

export function StatusStreamCard() {
  const { state, error, ticks, start, stop } = useStatusStream();
  const running = state === 'connecting' || state === 'streaming';

  return (
    <section className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-xs font-medium tracking-wide text-neutral-500 uppercase">
          Live status
        </h2>
        <span className="text-xs text-neutral-500">{STATE_LABEL[state]}</span>
      </div>
      <button
        type="button"
        onClick={running ? stop : start}
        className={`rounded-md px-3 py-1.5 text-xs font-medium ${
          running
            ? 'border border-neutral-300 dark:border-neutral-700'
            : 'bg-primary text-primary-foreground'
        }`}
      >
        {running ? 'Stop' : 'Start live status'}
      </button>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
      {ticks.length > 0 && (
        <ol className="mt-3 flex max-h-80 flex-col gap-1 overflow-y-auto font-mono text-xs">
          {ticks.map((tick) => (
            <li
              key={`${String(tick.index)}-${tick.sentAt}`}
              className="flex justify-between gap-2 rounded bg-neutral-100 px-2 py-1 dark:bg-neutral-900"
            >
              <span>#{tick.index}</span>
              <span>{tick.runState}</span>
              <span>v{tick.version}</span>
              <span>{new Date(tick.sentAt).toLocaleTimeString()}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
