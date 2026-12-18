import { useState, type FormEvent } from 'react';
import type { Channel } from '@/api/gen';
import { Icon } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { useSend } from '@/resources';
import { de } from '@/text/de';

/** The message field and send. A message that did not go out stays in the field, with the reason. */
export function Composer({ channel, prefill = '' }: { channel: Channel; prefill?: string }) {
  const send = useSend();
  const [text, setText] = useState(prefill);
  const [failed, setFailed] = useState<string | null>(null);
  const title = `#${channel.name}`;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = text.trim();
    if (body === '') return;
    setText('');
    setFailed(null);
    void send(channel.id, { text: body }).then((result) => {
      if (result.ok) return;
      setText(body);
      setFailed(de.errors[result.error.code]);
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
      <label className="flex min-h-[42px] flex-1 items-center rounded-[10px] bg-muted px-3">
        <span className="sr-only">Nachricht an {title}</span>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={`Nachricht an ${title}`}
          className="min-w-0 flex-1 border-0 bg-transparent text-base outline-none"
        />
      </label>
      <Button type="submit" size="icon" variant="default" aria-label="Senden">
        <Icon name="send" />
      </Button>
      {failed !== null && (
        <p role="status" className="m-0 w-full text-sm text-bad">
          Nicht gesendet · {failed}
        </p>
      )}
    </form>
  );
}
