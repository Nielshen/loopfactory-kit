import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '@/components/icons';
import { Avatar } from '@/components/people';
import { Button } from '@/components/ui/button';
import type { Channel, Draft } from '@/data/contracts';
import { useActions, useLoad } from '@/data/source';
import { editHint, largelyUnedited } from '@/lib/draft';
import { Sources } from './parts';

/**
 * The ✨ draft: private until sent. Sent as my message it is mine (with
 * "mit KI-Hilfe" when largely unedited); "Agent antworten lassen" lets the
 * agent answer as agent.
 */
function DraftPanel({ channel, draft, onClose }: { channel: Channel; draft: Draft; onClose: () => void }) {
  const { send } = useActions();
  const [text, setText] = useState(draft.text);
  const sendAs = (as: 'me' | 'agent') => {
    const body = as === 'agent' ? draft.text : text.trim();
    if (body === '') return;
    void send(channel.id, { text: body, as, sources: draft.sources, aiAssisted: as === 'me' && largelyUnedited(body, draft.text) }).then(onClose);
  };
  return (
    <section aria-label="Entwurf, nur für dich" className="private-frame mx-4 mb-1 flex flex-col gap-2.5 px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-bold text-muted-foreground">
          <Icon name="lock" size={12} />
          Nur für dich
        </span>
        <strong className="text-sm font-[650]">✨ Entwurf{draft.to ? ` für ${draft.to.name.split(' ')[0]}` : ''}</strong>
        <span className="flex-1" />
        <Button size="sm" variant="ghost" className="w-8 px-0" aria-label="Entwurf schließen" onClick={onClose}>
          ✕
        </Button>
      </div>
      <label className="block">
        <span className="mb-1 block text-xs font-semibold text-muted-foreground">Vorschlag · bearbeitbar</span>
        <textarea
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="box-border w-full resize-y rounded-[10px] border-0 bg-muted px-2.5 py-2 text-base leading-snug outline-none"
        />
      </label>
      {draft.sources.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-semibold text-muted-foreground">Gefunden</span>
          <Sources sources={draft.sources} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="default" onClick={() => sendAs('me')}>
          Als meine Nachricht senden
        </Button>
        <Button size="sm" onClick={() => sendAs('agent')}>
          <Avatar actor={draft.by} size="sm" />
          Agent antworten lassen
        </Button>
        <span className="flex-1" />
        <span className="text-xs text-muted-foreground">{editHint(text, draft.text)}</span>
      </div>
    </section>
  );
}

/** Message field, the ✨ draft (only for me) and send. */
export function Composer({ channel, startWithDraft = false, prefill = '' }: { channel: Channel; startWithDraft?: boolean; prefill?: string }) {
  const { send } = useActions();
  const [text, setText] = useState(prefill);
  const [draftOpen, setDraftOpen] = useState(startWithDraft);
  const draft = useLoad((s) => s.draft(channel.id), `draft:${channel.id}`);
  const title = channel.kind === 'direct' ? channel.name : `#${channel.name}`;

  useEffect(() => setDraftOpen(startWithDraft), [startWithDraft, channel.id]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() === '') return;
    void send(channel.id, { text: text.trim(), as: 'me' });
    setText('');
  };

  return (
    <>
      {draftOpen && draft && <DraftPanel key={channel.id} channel={channel} draft={draft} onClose={() => setDraftOpen(false)} />}
      <form onSubmit={submit} className="flex items-center gap-2 border-t border-border px-4 py-3">
        <label className="flex min-h-[42px] flex-1 items-center rounded-[10px] bg-muted px-3">
          <span className="sr-only">Nachricht an {title}</span>
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`Nachricht an ${title}`}
            className="min-w-0 flex-1 border-0 bg-transparent text-base outline-none"
          />
        </label>
        <Button
          type="button"
          size="icon"
          aria-expanded={draftOpen}
          aria-label="Entwurf mit KI, nur für dich"
          title="Entwurf, nur für dich"
          className={draftOpen ? 'bg-accent text-[17px]' : 'text-[17px]'}
          onClick={() => setDraftOpen(!draftOpen)}
        >
          ✨
        </Button>
        <Button type="submit" size="icon" variant="default" aria-label="Senden">
          <Icon name="send" />
        </Button>
      </form>
    </>
  );
}
