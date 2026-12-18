import type { DeploymentOutcome, Message, MessageBody } from '@/api/gen';
import { Avatar, StatusDot } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { at } from '@/lib/time';
import { cn } from '@/lib/utils';
import { to } from '@/router';
import { withMentions } from './parts';

type Body<T extends MessageBody['type']> = Extract<MessageBody, { type: T }>;

const OUTCOME: Record<DeploymentOutcome, { text: string; tone: 'ok' | 'bad' | 'warn' | 'neutral' }> = {
  succeeded: { text: '✓ gesund', tone: 'ok' },
  failed: { text: 'fehlgeschlagen', tone: 'bad' },
  progressing: { text: 'läuft', tone: 'neutral' },
  'rolled-back': { text: 'zurückgerollt', tone: 'warn' },
};

/** A deploy: one line, with its environment, change, commit and outcome. */
function DeployLine({ message, body }: { message: Message; body: Body<'deploy'> }) {
  const outcome = OUTCOME[body.outcome];
  return (
    <li id={`msg-${message.id}`} className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
      <Avatar actor={message.author} size="sm" labelled />
      <strong className="font-[650] text-foreground">{body.env}</strong>
      <span>{body.title}</span>
      {body.commit !== undefined && <code className="font-mono text-xs">{body.commit.slice(0, 7)}</code>}
      <Badge tone={outcome.tone} className="text-[11px]">
        {outcome.text}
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
      <StatusDot health={health} label={resolved ? 'behoben' : body.severity === 'bad' ? 'kritisch' : 'Warnung'} />
      <strong className="font-[650]">{body.title}</strong>
      {body.env !== undefined && <Badge tone="line">{body.env}</Badge>}
      {resolved && <Badge tone="ok">behoben</Badge>}
      <span className="flex-1" />
      {projectId !== undefined && (
        <a href={to(`projekte/${projectId}/monitoring`)} className="jump">
          Monitoring ↗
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

function Byline({ message }: { message: Message }) {
  const agent = message.author.kind === 'agent';
  return (
    <div className="flex flex-wrap items-center gap-2">
      <strong className="text-sm font-[650]">{message.author.name}</strong>
      {agent && (
        <Badge tone="agent" className="text-[11px]">
          Agent
        </Badge>
      )}
      <span className="text-xs text-muted-foreground">{at(message.at)}</span>
    </div>
  );
}

/** One message of a channel: a deploy as a line, text and alerts with their author. */
export function MessageItem({ message, highlighted = false, projectId }: { message: Message; highlighted?: boolean; projectId?: string | undefined }) {
  const body = message.body;
  if (body.type === 'deploy') return <DeployLine message={message} body={body} />;
  return (
    <li id={`msg-${message.id}`} className={cn('flex items-start gap-3 rounded-xl', highlighted && 'bg-accent/50 p-2')}>
      <Avatar actor={message.author} labelled />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <Byline message={message} />
        {body.type === 'text' && <p className="m-0">{withMentions(body.text)}</p>}
        {body.type === 'alert' && <AlertCard body={body} projectId={projectId} />}
        {message.replies > 0 && (
          <span className="text-xs text-muted-foreground">
            {message.replies} {message.replies === 1 ? 'Antwort' : 'Antworten'}
          </span>
        )}
      </div>
    </li>
  );
}
