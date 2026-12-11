import { useEffect, useState, type SubmitEvent } from 'react';

import { sendMessage, type ActionResponse } from '@/lib/messaging';
import { PAGE_RECORDING } from '@/lib/page-recording';
import { pageRecordingItem, type PageRecordingState } from '@/lib/page-share-state';

/**
 * "Record what I do": shown inside the page sharing card while sharing is
 * on. Start and Stop, how much was recorded, and a box for notes.
 */
export function RecordingPanel() {
  const [recording, setRecording] = useState<PageRecordingState | null>(null);
  const [title, setTitle] = useState('');
  const [noteText, setNoteText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void pageRecordingItem.getValue().then(setRecording);
    return pageRecordingItem.watch(setRecording);
  }, []);

  async function run(work: Promise<ActionResponse>, done?: () => void) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await work;
      if (result.ok) done?.();
      else setMessage(result.error);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function start(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(sendMessage('startRecording', { title }), () => {
      setTitle('');
    });
  }

  function addNote(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(sendMessage('addRecordingNote', { text: noteText }), () => {
      setNoteText('');
    });
  }

  return (
    <div className="mt-3 border-t border-neutral-200 pt-3 dark:border-neutral-800">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">Record what I do</span>
        {recording ? (
          <span className="flex items-center gap-1 text-red-500" role="status">
            <span className="size-2 animate-pulse rounded-full bg-red-500" aria-hidden />
            Recording
          </span>
        ) : null}
      </div>
      {recording ? (
        <>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
            <dt className="text-neutral-500">Title</dt>
            <dd className="truncate" title={recording.title}>
              {recording.title}
            </dd>
            <dt className="text-neutral-500">Recorded</dt>
            <dd>
              {recording.sent} {recording.sent === 1 ? 'step' : 'steps'}
              {recording.waiting ? ` (${String(recording.waiting)} waiting)` : ''}
            </dd>
          </dl>
          {recording.error ? <p className="mt-1 text-amber-600">{recording.error}</p> : null}
          <form onSubmit={addNote} className="mt-2 flex gap-2">
            <input
              aria-label="Note"
              value={noteText}
              onChange={(e) => {
                setNoteText(e.target.value);
              }}
              maxLength={PAGE_RECORDING.maxNoteChars}
              placeholder="Say what you are doing, or why"
              className="min-w-0 flex-1 rounded border border-neutral-300 bg-transparent px-2 py-1 dark:border-neutral-700"
            />
            <button
              type="submit"
              disabled={busy || !noteText.trim()}
              className="rounded border border-neutral-300 px-2 py-1 disabled:opacity-50 dark:border-neutral-700"
            >
              Add note
            </button>
          </form>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(sendMessage('stopRecording'))}
            className="mt-2 w-full rounded bg-red-500 px-2 py-1 font-medium text-white disabled:opacity-50"
          >
            Stop recording
          </button>
        </>
      ) : (
        <form onSubmit={start} className="mt-2 flex gap-2">
          <input
            aria-label="Recording title"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
            }}
            maxLength={PAGE_RECORDING.maxTitleChars}
            placeholder="What you are about to do (optional)"
            className="min-w-0 flex-1 rounded border border-neutral-300 bg-transparent px-2 py-1 dark:border-neutral-700"
          />
          <button
            type="submit"
            disabled={busy}
            className="bg-primary rounded px-2 py-1 font-medium text-white disabled:opacity-50"
          >
            Record
          </button>
        </form>
      )}
      {message ? <p className="mt-1 text-red-500">{message}</p> : null}
      <p className="mt-2 text-neutral-500">
        While recording, what you do on the shared page is kept on the LuckyPlans server, in order:
        what you click, <strong>the text you type</strong>, the options you pick, Enter and Escape,
        the addresses you open, and your notes, with screenshots of the page. Admins can read it.
        What you type into password, card and code fields is never kept. Stops when sharing stops.
      </p>
    </div>
  );
}
