import { useCallback, useEffect, useMemo, useState, type FormEvent, type KeyboardEvent, type RefObject } from 'react';
import { actionKey } from '@/api/client';
import type { Channel, Message } from '@/api/gen';
import { Icon } from '@/components/icons';
import { useOffline } from '@/components/state/offline';
import { Button } from '@/components/ui/button';
import { loadDraft, loadUnsent, saveDraft, saveUnsent, type Unsent } from '@/lib/draft';
import { useSend } from '@/resources';
import { t } from '@/text';

/** A message on its way: shown at once, confirmed by the component or not sent. */
export interface Outgoing extends Unsent {
  readonly state: 'sending' | 'sent' | 'failed';
  /** Why it was not sent, in the catalogue's words. */
  readonly error?: string;
}

export interface Outbox {
  readonly entries: readonly Outgoing[];
  send(text: string, replyTo?: string): void;
  /** Sends a failed message again with its key, so it is stored once. */
  retry(key: string): void;
  discard(key: string): void;
}

/**
 * The channel's messages on their way (plan 3.1): one appears as "wird
 * gesendet" at once and stays as "nicht gesendet" with the reason when it
 * fails. Its `Idempotency-Key` is its id, the same on every retry, so a
 * send that reached the component without an answer is stored once. What
 * is not confirmed is kept in `sessionStorage`; after a reload it comes
 * back as not sent, to be sent again or dropped. `shown` are the ids the
 * channel shows: a confirmed message leaves the outbox once it is there.
 */
export function useOutbox(channel: string, shown: ReadonlySet<string> | undefined): Outbox {
  const post = useSend();
  const [entries, setEntries] = useState<readonly Outgoing[]>(() =>
    loadUnsent(channel).map((unsent) => ({ ...unsent, state: 'failed', error: t('chat.composer.unconfirmed') })),
  );
  useEffect(() => {
    saveUnsent(
      channel,
      entries.filter((e) => e.state !== 'sent').map(({ key, text, replyTo }) => (replyTo === undefined ? { key, text } : { key, text, replyTo })),
    );
  }, [channel, entries]);
  useEffect(() => {
    if (shown === undefined) return;
    setEntries((all) => (all.some((e) => shown.has(e.key)) ? all.filter((e) => !shown.has(e.key)) : all));
  }, [shown]);
  const change = useCallback((key: string, next: Partial<Outgoing> | null) => {
    setEntries((all) => (next === null ? all.filter((e) => e.key !== key) : all.map((e) => (e.key === key ? { ...e, ...next } : e))));
  }, []);
  const go = useCallback(
    (entry: Unsent) => {
      void post(channel, entry.replyTo === undefined ? { text: entry.text } : { text: entry.text, replyTo: entry.replyTo }, entry.key).then((result) => {
        change(entry.key, result.ok ? { state: 'sent', error: undefined } : { state: 'failed', error: t(`errors.${result.error.code}`) });
      });
    },
    [post, channel, change],
  );
  return useMemo(
    () => ({
      entries,
      send(text, replyTo) {
        const entry: Unsent = replyTo === undefined ? { key: actionKey(), text } : { key: actionKey(), text, replyTo };
        setEntries((all) => [...all, { ...entry, state: 'sending' }]);
        go(entry);
      },
      retry(key) {
        const entry = entries.find((e) => e.key === key);
        if (entry === undefined || entry.state !== 'failed') return;
        change(key, { state: 'sending', error: undefined });
        go(entry);
      },
      discard(key) {
        change(key, null);
      },
    }),
    [entries, go, change],
  );
}

/**
 * The message field and send. What is typed is the channel's draft until it
 * is sent. `replyTo` answers in a message's thread; Escape leaves it.
 * Without a connection send is disabled and the text stays (plan 3.2).
 */
export function Composer({
  channel,
  prefill = '',
  replyTo,
  onCancelReply,
  onSend,
  input,
}: {
  channel: Channel;
  prefill?: string;
  replyTo: Message | string | undefined;
  onCancelReply: () => void;
  onSend: (text: string, replyTo?: string) => void;
  input: RefObject<HTMLInputElement | null>;
}) {
  const [text, setText] = useState(() => (prefill === '' ? loadDraft(channel.id) : prefill));
  const title = `#${channel.name}`;
  const replyId = typeof replyTo === 'string' ? replyTo : replyTo?.id;
  const offline = useOffline();

  useEffect(() => {
    saveDraft(channel.id, text);
  }, [channel.id, text]);
  useEffect(() => {
    if (replyId !== undefined) input.current?.focus();
  }, [replyId, input]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = text.trim();
    if (body === '' || offline) return;
    setText('');
    onSend(body, replyId);
    onCancelReply();
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && replyId !== undefined) {
      event.preventDefault();
      onCancelReply();
    }
  };
  const to = replyTo === undefined ? undefined : t('chat.composer.inThread', typeof replyTo === 'string' ? undefined : replyTo.author.name);

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
      {to !== undefined && (
        <p className="m-0 flex w-full items-center gap-2 text-[13px] text-muted-foreground">
          <span>{t('chat.composer.replyLine', to)}</span>
          <Button type="button" size="sm" variant="ghost" onClick={onCancelReply}>
            {t('chat.composer.cancel')}
          </Button>
        </p>
      )}
      <label className="flex min-h-[42px] flex-1 items-center rounded-[10px] bg-muted px-3">
        <span className="sr-only">{to === undefined ? t('chat.composer.to', title) : t('chat.composer.reply', to)}</span>
        <input
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={keys}
          placeholder={to === undefined ? t('chat.composer.to', title) : t('chat.composer.reply', to)}
          className="min-w-0 flex-1 border-0 bg-transparent text-base outline-none"
        />
      </label>
      <Button type="submit" size="icon" variant="default" aria-label={t('chat.composer.send')} disabled={offline} aria-describedby={offline ? 'lf-composer-offline' : undefined}>
        <Icon name="send" />
      </Button>
      {offline && (
        <p id="lf-composer-offline" className="m-0 w-full text-[13px] text-muted-foreground">
          {t('states.offlineSend')}
        </p>
      )}
    </form>
  );
}
