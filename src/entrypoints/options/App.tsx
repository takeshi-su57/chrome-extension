import { useEffect, useState, type SubmitEvent } from 'react';
import { browser } from 'wxt/browser';

import { Header } from '@/components/Header';
import {
  DEFAULT_SERVER_URL,
  normaliseServerUrl,
  originPattern,
  serverUrlItem,
} from '@/lib/settings';

export function App() {
  const [value, setValue] = useState('');
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    void serverUrlItem.getValue().then(setValue);
  }, []);

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    let origin: string;
    try {
      origin = normaliseServerUrl(value);
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
      return;
    }
    // A server other than the default needs a host permission. Ask for it
    // now, from this click (Chrome only allows the prompt on a user gesture).
    const granted = await browser.permissions.request({ origins: [originPattern(origin)] });
    if (!granted) {
      setMessage({ kind: 'error', text: 'Permission for that server was not granted.' });
      return;
    }
    await serverUrlItem.setValue(origin);
    setValue(origin);
    setMessage({ kind: 'ok', text: 'Saved.' });
  }

  return (
    <div className="mx-auto max-w-xl">
      <Header title="LuckyPlans settings" />
      <form onSubmit={(e) => void save(e)} className="flex flex-col gap-3 p-4">
        <label htmlFor="server-url" className="text-xs font-medium text-neutral-500">
          Server URL
        </label>
        <input
          id="server-url"
          type="url"
          required
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
          }}
          placeholder={DEFAULT_SERVER_URL}
          className="rounded-md border border-neutral-300 bg-transparent px-3 py-2 font-mono text-xs dark:border-neutral-700"
        />
        <div className="flex items-center gap-3">
          <button
            type="submit"
            className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => {
              setValue(DEFAULT_SERVER_URL);
            }}
            className="text-xs text-neutral-500 underline"
          >
            Reset to default
          </button>
          {message && (
            <span
              role="status"
              className={`text-xs ${message.kind === 'ok' ? 'text-primary' : 'text-red-600'}`}
            >
              {message.text}
            </span>
          )}
        </div>
      </form>
    </div>
  );
}
