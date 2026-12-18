import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { api, validNoteId, type Result } from '@/lib/api';

const client = api();

function describe<T>(result: Result<T>, ok: (value: T) => string): string {
  return result.ok ? ok(result.value) : `${result.error.message} (${result.status || 'offline'})`;
}

const field = 'w-full rounded-lg border border-input bg-background px-3 py-2 text-sm';

export function App() {
  const [hello, setHello] = useState('…');
  const [noteId, setNoteId] = useState('first');
  const [noteText, setNoteText] = useState('');
  const [noteStatus, setNoteStatus] = useState('');
  const [name, setName] = useState('');
  const [greeting, setGreeting] = useState('');

  useEffect(() => {
    void client.hello().then((r) => setHello(describe(r, (v) => v.message)));
  }, []);

  async function loadNote() {
    const r = await client.getNote(noteId);
    if (r.ok) setNoteText(r.value.text);
    setNoteStatus(describe(r, () => 'Loaded.'));
  }

  async function saveNote(event: FormEvent) {
    event.preventDefault();
    setNoteStatus(describe(await client.putNote(noteId, noteText), () => 'Saved.'));
  }

  async function greet(event: FormEvent) {
    event.preventDefault();
    setGreeting(describe(await client.greet(name), (v) => JSON.stringify(v.reply)));
  }

  const idOk = validNoteId(noteId);

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-4 p-6">
      <h1 className="text-2xl font-semibold">{hello}</h1>

      <Card>
        <form className="flex flex-col gap-3" onSubmit={saveNote}>
          <h2 className="font-semibold">Note, in the key-value bucket</h2>
          <label className="flex flex-col gap-1 text-sm">
            Id
            <input className={field} value={noteId} onChange={(e) => setNoteId(e.target.value)} aria-invalid={!idOk} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Text
            <textarea className={field} rows={3} maxLength={4000} value={noteText} onChange={(e) => setNoteText(e.target.value)} />
          </label>
          <div className="flex gap-2">
            <Button type="submit" disabled={!idOk}>
              Save
            </Button>
            <Button type="button" variant="secondary" disabled={!idOk} onClick={() => void loadNote()}>
              Load
            </Button>
          </div>
          <p role="status" className="text-sm text-muted-foreground">
            {noteStatus}
          </p>
        </form>
      </Card>

      <Card>
        <form className="flex flex-col gap-3" onSubmit={greet}>
          <h2 className="font-semibold">Ask another app, over NATS</h2>
          <label className="flex flex-col gap-1 text-sm">
            Name
            <input className={field} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          </label>
          <div>
            <Button type="submit" disabled={name === ''}>
              Greet
            </Button>
          </div>
          <p role="status" className="text-sm text-muted-foreground">
            {greeting}
          </p>
        </form>
      </Card>
    </main>
  );
}
