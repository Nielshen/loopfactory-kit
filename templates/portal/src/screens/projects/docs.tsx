import { useState, type ReactNode } from 'react';
import { Icon, type IconName } from '@/components/icons';
import { Avatar } from '@/components/people';
import { Segmented } from '@/components/segmented';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { DocComment, DocItem, DocKind, DocRun, Project, Visibility } from '@/data/contracts';
import { useActions, useCan, useLoad } from '@/data/source';
import { ago, at } from '@/lib/time';
import { cn } from '@/lib/utils';
import { to } from '@/router';
import { Stub } from '../stub';

const FILTERS = [
  { id: 'alle', label: 'Alle' },
  { id: 'doc', label: 'Dokumente' },
  { id: 'adr', label: 'ADRs' },
  { id: 'rfc', label: 'RFCs' },
  { id: 'presentation', label: 'Präsentationen' },
  { id: 'video', label: 'Videos' },
] as const satisfies readonly { id: DocKind | 'alle'; label: string }[];

const KIND: Record<DocKind, { icon: IconName; label: string }> = {
  doc: { icon: 'file', label: 'Dokument' },
  adr: { icon: 'docs', label: 'ADR' },
  rfc: { icon: 'code', label: 'RFC' },
  presentation: { icon: 'slides', label: 'Präsentation' },
  video: { icon: 'play', label: 'Video' },
};

const firstName = (name: string) => name.split(' ')[0] ?? name;

function VisibilityBadge({ visibility }: { visibility: Visibility }) {
  if (visibility.kind === 'all') {
    return (
      <Badge tone="ok" title="Im Repository des Projekts, versioniert">
        Alle
      </Badge>
    );
  }
  if (visibility.kind === 'private') {
    return (
      <Badge tone="line" title="Nur du siehst es">
        <Icon name="lock" size={12} />
        Nur ich
      </Badge>
    );
  }
  return (
    <Badge tone="info" title={`Geteilt mit ${visibility.people.map((p) => p.name).join(', ')}`}>
      Geteilt mit {visibility.people.map((p) => firstName(p.name)).join(', ')}
    </Badge>
  );
}

/** "Für alle freigeben" opens a pull request; once open, the item shows it until the merge. */
function Share({ project, item }: { project: Project; item: DocItem }) {
  const { shareWithAll } = useActions();
  const canWrite = useCan()('write');
  const hint = `share-${item.id}`;
  if (item.visibility.kind === 'all') return null;
  if (item.share !== undefined) {
    return (
      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <a href={item.share.url} className="jump" title={`Pull Request gegen das Repository von ${project.name}`}>
          PR #{item.share.number} {item.share.state === 'open' ? 'offen' : 'gemergt'} ↗
        </a>
        <span>{item.kind === 'video' ? 'Manifest in git, Datei im Object Storage' : 'für alle nach dem Merge, versioniert'}</span>
      </span>
    );
  }
  if (!canWrite) return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Button size="sm" aria-describedby={hint} onClick={() => void shareWithAll(project.id, item.id)}>
        Für alle freigeben
      </Button>
      <span id={hint} className="text-xs text-muted-foreground">
        {item.kind === 'video' ? 'öffnet einen PR mit dem Manifest; die Datei liegt im Object Storage' : 'öffnet einen PR gegen das Repo'}
      </span>
    </span>
  );
}

/** Every document, ADR, RFC, presentation and video of the project, with who sees it. */
function Library({ project, items, openId }: { project: Project; items: readonly DocItem[]; openId: string | undefined }) {
  const allowed = useCan();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('alle');
  const shown = items.filter((i) => filter === 'alle' || i.kind === filter);
  return (
    <section aria-label="Dokumente und Medien" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <Segmented label="Art filtern" options={FILTERS} value={filter} onChange={setFilter} />
        <span className="flex-1" />
        {allowed('write') && (
          <Button size="sm" title="Der dev-agent erstellt Folien aus Docs und Fahrplan">
            + Präsentation
          </Button>
        )}
      </div>
      <ul aria-label="Docs" className="surface m-0 flex list-none flex-col p-0">
        {shown.map((item) => (
          <li key={item.id} aria-label={item.title} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-2.5 last:border-b-0">
            <span className="flex size-8 flex-none items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <Icon name={KIND[item.kind].icon} size={16} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <a
                href={item.url}
                aria-current={item.id === openId ? 'page' : undefined}
                className={cn('truncate text-sm font-[650] no-underline', item.id === openId ? 'text-primary' : 'text-foreground')}
              >
                {item.title}
              </a>
              <span className="truncate text-xs text-muted-foreground">
                {KIND[item.kind].label}
                {item.meta !== undefined && ` · ${item.meta}`} · {item.author.name} · {ago(item.updatedAt)} · <span className="font-mono">{item.path}</span>
              </span>
            </span>
            <VisibilityBadge visibility={item.visibility} />
            <Share project={project} item={item} />
          </li>
        ))}
      </ul>
    </section>
  );
}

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
  const canWrite = useCan()('write');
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
        {canWrite && comment.kind === 'change' && comment.response === undefined && (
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
            {canWrite && (
              <Button size="sm" variant="ghost" onClick={() => void respond(comment.id, null)}>
                Rückgängig
              </Button>
            )}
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

/**
 * Docs: documents, ADRs, RFCs, presentations and videos with their visibility,
 * then the open document with margin comments and tracked changes; every
 * comment links to its place in the chat.
 */
export function Docs({ project, version }: { project: Project; version: string }) {
  const items = useLoad((s) => s.docs(project.id, version), `docs:${project.id}:${version}`);
  const page = useLoad((s) => s.doc(project.id, version), `doc:${project.id}:${version}`);
  const [selected, setSelected] = useState<string | undefined>(undefined);
  if (items !== undefined && items.length === 0 && page === undefined) {
    return (
      <Stub title="Docs" headingLevel={2}>
        Plan, ADRs und RFCs von {project.name} folgen der Fassung <code className="font-mono text-[13px]">{version}</code>.
      </Stub>
    );
  }
  return (
    <>
      {items !== undefined && <Library project={project} items={items} openId={page?.id} />}
      {page !== undefined && (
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
      )}
    </>
  );
}
