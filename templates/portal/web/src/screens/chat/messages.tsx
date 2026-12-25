import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { DeploymentOutcome, Message, MessageBody } from '@/api/gen';
import { Avatar, StatusDot } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { at } from '@/lib/time';
import { cn } from '@/lib/utils';
import { to } from '@/router';
import { alertAnchor, monitoringHref } from '@/screens/projects/project';
import { t } from '@/text';
import type { Outgoing } from './composer';
import { withMentions } from './parts';

type Body<T extends MessageBody['type']> = Extract<MessageBody, { type: T }>;

const OUTCOME: Record<DeploymentOutcome, 'ok' | 'bad' | 'warn' | 'neutral'> = {
  succeeded: 'ok',
  failed: 'bad',
  progressing: 'neutral',
  'rolled-back': 'warn',
};

/** What makes a message a row of the channel for `j`, `k` and `r`. */
function row(message: Pick<Message, 'id'>) {
  return { id: `msg-${message.id}`, 'data-row': '', 'data-message': message.id, tabIndex: -1 };
}

const ROW = 'rounded-xl outline-offset-2';

/** A deploy: one line, with its environment, change, commit and outcome. */
function DeployLine({ message, body }: { message: Message; body: Body<'deploy'> }) {
  return (
    <li {...row(message)} className={cn('flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground', ROW)}>
      <Avatar actor={message.author} size="sm" labelled />
      <strong className="font-[650] text-foreground">{body.env}</strong>
      <span>{body.title}</span>
      {body.commit !== undefined && <code className="font-mono text-xs">{body.commit.slice(0, 7)}</code>}
      <Badge tone={OUTCOME[body.outcome]} className="text-[11px]">
        {t(`chat.outcome.${body.outcome}`)}
      </Badge>
      <a href={to(`projekte/${body.project}`)} className="jump">
        {body.project} ↗
      </a>
      <span className="text-xs">{at(message.at)}</span>
    </li>
  );
}

/** An alert: severity, title, environment, where its numbers are. */
function AlertCard({ body, projectId }: { body: Body<'alert'>; projectId: string | undefined }) {
  const resolved = body.state === 'resolved';
  const health = resolved ? 'ok' : body.severity === 'bad' ? 'bad' : 'warn';
  return (
    <div className={cn('flex max-w-[600px] flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-sm', !resolved && (body.severity === 'bad' ? 'bg-bad-soft' : 'bg-warn-soft'))}>
      <StatusDot health={health} label={resolved ? t('chat.alert.resolved') : body.severity === 'bad' ? t('chat.alert.bad') : t('chat.alert.warn')} />
      <strong className="font-[650]">{body.title}</strong>
      {body.env !== undefined && <Badge tone="line">{body.env}</Badge>}
      {resolved && <Badge tone="ok">{t('chat.alert.resolved')}</Badge>}
      <span className="flex-1" />
      {projectId !== undefined && (
        <a href={monitoringHref(projectId, { env: body.env }, alertAnchor(body.alert))} className="jump">
          {t('chat.alert.monitoring')}
        </a>
      )}
      {body.link !== undefined && (
        <a href={body.link.url} className="jump">
          {body.link.label} ↗
        </a>
      )}
    </div>
  );
}

function Byline({ author, when }: { author: Message['author']; when: ReactNode }) {
  const agent = author.kind === 'agent';
  return (
    <div className="flex flex-wrap items-center gap-2">
      <strong className="text-sm font-[650]">{author.name}</strong>
      {agent && (
        <Badge tone="agent" className="text-[11px]">
          {t('people.agent')}
        </Badge>
      )}
      <span className="text-xs text-muted-foreground">{when}</span>
    </div>
  );
}

/** "↪ Antwort an Jonas Falk": a reply, shown in the channel under its thread's name. */
function ThreadLine({ parent }: { parent: Message | undefined }) {
  return <span className="text-xs text-muted-foreground">{t('chat.message.thread', parent?.author.name)}</span>;
}

/**
 * One message of a channel: a deploy as a line, text and alerts with their
 * author. `parent` is the message a reply answers, when the page has it.
 * `onReply`, when the user may write: Antworten, for touch and mouse, does
 * what `r` does on the message.
 */
export function MessageItem({
  message,
  highlighted = false,
  projectId,
  parent,
  onReply,
}: {
  message: Message;
  highlighted?: boolean;
  projectId?: string | undefined;
  parent?: Message | undefined;
  onReply?: ((id: string) => void) | undefined;
}) {
  const body = message.body;
  if (body.type === 'deploy') return <DeployLine message={message} body={body} />;
  return (
    <li {...row(message)} className={cn('flex items-start gap-3', ROW, highlighted && 'bg-accent/50 p-2')}>
      <Avatar actor={message.author} labelled />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <Byline author={message.author} when={at(message.at)} />
        {message.replyTo !== undefined && <ThreadLine parent={parent} />}
        {body.type === 'text' && <p className="m-0">{withMentions(body.text)}</p>}
        {body.type === 'alert' && <AlertCard body={body} projectId={projectId} />}
        {(message.replies > 0 || onReply !== undefined) && (
          <div className="flex flex-wrap items-center gap-3">
            {message.replies > 0 && <span className="text-xs text-muted-foreground">{t('chat.message.replies', message.replies)}</span>}
            {onReply !== undefined && (
              <button
                type="button"
                onClick={() => onReply(message.id)}
                className="-mx-1.5 -my-1 inline-flex min-h-8 cursor-pointer items-center rounded-md border-0 bg-transparent px-1.5 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {t('chat.message.reply')}
                {/* Whom the answer goes to, as the composer says it: a reply's thread is its parent's. */}
                <span className="sr-only"> {t('chat.composer.inThread', message.replyTo === undefined ? message.author.name : parent?.author.name)}</span>
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * A message of mine on its way: greyed while it is sent, with the reason
 * and Erneut senden when it was not. It has the id it will have, so the
 * row stays where it is when the server confirms it. The element is
 * another one then: `onLeave(focused)` says, while this one is still in
 * the page, whether the focus was in it, so that it can go with the row.
 */
export function OutgoingItem({
  entry,
  author,
  parent,
  onRetry,
  onDiscard,
  onLeave,
}: {
  entry: Outgoing;
  author: Message['author'];
  parent: Message | undefined;
  onRetry: () => void;
  onDiscard: () => void;
  onLeave?: (focused: boolean) => void;
}) {
  const when = t(`chat.message.${entry.state}`);
  const item = useRef<HTMLLIElement>(null);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useLayoutEffect(() => {
    const element = item.current;
    return () => leave.current?.(element?.contains(document.activeElement) === true);
  }, []);
  return (
    <li ref={item} {...row({ id: entry.key })} className={cn('flex items-start gap-3', ROW)}>
      <Avatar actor={author} labelled />
      <div className={cn('flex min-w-0 flex-1 flex-col gap-1.5', entry.state === 'sending' && 'opacity-60')}>
        <Byline author={author} when={when} />
        {entry.replyTo !== undefined && <ThreadLine parent={parent} />}
        <p className="m-0">{withMentions(entry.text)}</p>
        {entry.state === 'failed' && (
          <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-bad">
            <span>{t('chat.message.notSent', entry.error ?? '')}</span>
            <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
              {t('chat.message.resend')}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={onDiscard}>
              {t('chat.message.discard')}
            </Button>
          </p>
        )}
      </div>
    </li>
  );
}
