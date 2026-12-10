import { useState, type SubmitEvent } from 'react';

import { sendMessage } from '@/lib/messaging';

export function SignInForm({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await sendMessage('signIn', { email, password });
      if (result.ok) {
        setPassword('');
        onSignedIn();
      } else {
        setError(result.error);
      }
    } finally {
      setBusy(false);
    }
  }

  const input =
    'rounded-md border border-neutral-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700';

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2">
      <label htmlFor="email" className="text-xs font-medium text-neutral-500">
        Email
      </label>
      <input
        id="email"
        type="email"
        autoComplete="username"
        required
        value={email}
        onChange={(e) => {
          setEmail(e.target.value);
        }}
        className={input}
      />
      <label htmlFor="password" className="text-xs font-medium text-neutral-500">
        Password
      </label>
      <input
        id="password"
        type="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
        }}
        className={input}
      />
      {error && (
        <p role="alert" className="text-xs text-red-600">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy}
        className="bg-primary text-primary-foreground mt-1 rounded-md px-3 py-2 text-sm font-medium disabled:opacity-50"
      >
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
