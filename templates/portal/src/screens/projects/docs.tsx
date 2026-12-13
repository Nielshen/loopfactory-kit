import { useState, type ReactNode } from 'react';
import { Avatar } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { DocComment, DocRun, Project } from '@/data/contracts';
import { useActions, useLoad } from '@/data/source';
import { at } from '@/lib/time';
import { cn } from '@/lib/utils';
import { to } from '@/router';
import { Stub } from '../stub';

function Run({ run, selected }: { run: DocRun; selected: string | undefined }): ReactNode {
  if ('text' in run) return run.text;
  if ('mark' in run)
    return (
      <mark className={cn(selected === run.commentId && 'shadow-[0_0_0_2px_var(--warn)]')} title="Kommentar am Rand">
        {run.mark}
      </mark>
    );
  if ('ins' in run) return <ins title="Eingefügt, noch nicht angenommen">{run.ins}</ins>;
  return <del title="Entfernt, noch nicht angenommen">{run.del}</del>;
}

function Margin({ comment, selected, onPick }: { comment: DocComment; selected: boolean; onPick: () => void }) {
  const { respond } = useActions();
  const chat = to(`chat/${comment.anchor.channelId}`, comment.anchor.messageId ? { m: comment.anchor.messageId } : {});
  return (
    <li className={cn('surface flex flex-col gap-1.5 px-3 py-2.5', comment.author.kind === 'agent' && 'surface-agent', selected && 'shadow-[var(--shadow-selected)]')}>
      <button type="button" onClick={onPick} className="flex cursor-pointer flex-col gap-1 border-0 bg-transparent p-0 text-left">
        <span className="flex flex-wrap items-center gap-1.5 text-sm">
          <Avatar actor={comment.author} size="sm" labelled />
          <strong className="font-[650]">{comment.author.name}</strong>
          {comment.kind === 'change' ? (
            <Badge tone="info" className="text-[11px]">
              Änderung
            </Badge>
          ) : (
            <span className="text-xs text-muted-foreground">{at(comment.at)}</span>
          )}
        </span>
        <span className="text-sm">{comment.text}</span>
      </button>
      <span className="flex flex-wrap items-center gap-1.5">
        {comment.kind === 'change' && comment.response === undefined && (
          <>
            <Button size="sm" variant="default" onClick={() => void respond(comment.id, 'accept')}>
              Annehmen
            </Button>
            <Button size="sm" onClick={() => void respond(comment.id, 'reject')}>
              Ablehnen
            </Button>
          </>
        )}
        {comment.kind === 'change' && comment.response !== undefined && (
          <>
            <Badge tone={comment.response === 'accept' ? 'ok' : 'neutral'}>{comment.response === 'accept' ? '✓ Angenommen' : 'Abgelehnt'}</Badge>
            <Button size="sm" variant="ghost" onClick={() => void respond(comment.id, null)}>
              Rückgängig
            </Button>
          </>
        )}
        {comment.kind !== 'change' && <span className="text-xs text-muted-foreground">{comment.meta}</span>}
        <span className="flex-1" />
        <a href={chat} className="jump" aria-label={`${comment.text} im Chat`}>
          Im Chat ↗
        </a>
      </span>
    </li>
  );
}

/** Docs: the page with margin comments and tracked changes; every comment links to its place in the chat. */
export function Docs({ project, version }: { project: Project; version: string }) {
  const page = useLoad((s) => s.doc(project.id, version), `doc:${project.id}:${version}`);
  const [selected, setSelected] = useState<string | undefined>(undefined);
  if (page === undefined) {
    return (
      <Stub title="Docs" headingLevel={2}>
        Plan und ADRs von {project.name} folgen der Fassung <code className="font-mono text-[13px]">{version}</code>.
      </Stub>
    );
  }
  return (
    <>
      <nav aria-label="Dokumente" className="flex flex-wrap items-center gap-1.5">
        {page.files.map((f, i) => (
          <a
            key={f}
            href={to(`projekte/${project.id}/docs`)}
            aria-current={i === 0 ? 'page' : undefined}
            className={cn(
              'inline-flex min-h-8 items-center rounded-full px-2.5 font-mono text-xs font-semibold no-underline',
              i === 0 ? 'bg-accent text-accent-foreground' : 'bg-muted text-foreground',
            )}
          >
            {f}
          </a>
        ))}
      </nav>
      <article aria-labelledby="doc-title" className="surface grid gap-6 px-6 py-5 lg:grid-cols-[1fr_320px]">
        <div className="flex min-w-0 flex-col gap-3 text-[15px] leading-relaxed">
          <span className="font-mono text-xs text-muted-foreground">{page.path}</span>
          <h2 id="doc-title" className="m-0 text-2xl font-[650]">
            {page.title}
          </h2>
          {page.blocks.map((b, i) => {
            const runs = b.runs.map((r, j) => <Run key={j} run={r} selected={selected} />);
            if (b.kind === 'h3')
              return (
                <h3 key={i} className="m-0 mt-2 text-base font-bold">
                  {runs}
                </h3>
              );
            return (
              <p key={i} className="m-0">
                {runs}
              </p>
            );
          })}
        </div>
        <aside aria-label="Kommentare am Rand" className="flex flex-col gap-2.5">
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {page.comments.map((c) => (
              <Margin key={c.id} comment={c} selected={selected === c.id} onPick={() => setSelected(c.id)} />
            ))}
          </ul>
          <label className="flex min-h-9 items-center rounded-[10px] bg-muted px-2.5 text-sm">
            <span className="sr-only">Stelle markieren, kommentieren</span>
            <input placeholder="Stelle markieren, kommentieren" className="min-w-0 flex-1 border-0 bg-transparent outline-none" />
          </label>
        </aside>
      </article>
    </>
  );
}
