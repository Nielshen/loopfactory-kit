import { StatusDot } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import type { ArchNode, Project } from '@/data/contracts';
import { useLoad } from '@/data/source';
import { cn } from '@/lib/utils';
import { to } from '@/router';

const CHANGE: Record<ArchNode['change'], { label: string; tone: 'ok' | 'info' | 'neutral'; ring: string }> = {
  new: { label: 'neu', tone: 'ok', ring: 'outline-ok' },
  changed: { label: 'geändert', tone: 'info', ring: 'outline-info' },
  same: { label: 'gleich wie main', tone: 'neutral', ring: 'outline-border' },
};

/**
 * Architektur: the diagram as code, compared with main. A stub layout: the
 * services as boxes; the real diagram renders from the repository later.
 */
export function Architecture({ project, version }: { project: Project; version: string }) {
  const nodes = useLoad((s) => s.architecture(project.id, version), `arch:${project.id}:${version}`) ?? [];
  const count = (change: ArchNode['change']) => nodes.filter((n) => n.change === change).length;
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
      <section aria-label="Architekturdiagramm" className="surface flex flex-col gap-3 px-5 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs text-muted-foreground">architecture/{project.id}.ts</span>
          <span className="flex-1" />
          {(['new', 'changed', 'same'] as const).map((c) => (
            <Badge key={c} tone={CHANGE[c].tone}>
              {CHANGE[c].label}
            </Badge>
          ))}
        </div>
        <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3 p-0">
          {nodes.map((n) => (
            <li
              key={n.name}
              className={cn('flex flex-col gap-1 rounded-xl bg-background px-3.5 py-3 outline outline-[1.5px] -outline-offset-[1.5px]', CHANGE[n.change].ring)}
            >
              <strong className="flex items-center gap-1.5 text-sm font-[650]">
                {n.health && <StatusDot health={n.health} />}
                {n.name}
              </strong>
              <span className="font-mono text-xs text-muted-foreground">{n.detail}</span>
              {n.change !== 'same' && (
                <Badge tone={CHANGE[n.change].tone} className="self-start text-[11px]">
                  {CHANGE[n.change].label}
                </Badge>
              )}
            </li>
          ))}
        </ul>
      </section>
      <aside aria-labelledby="arch-diff" className="surface flex flex-col gap-2 px-[18px] py-4 text-sm">
        <h2 id="arch-diff" className="m-0 text-base font-bold">
          Gegenüber main
        </h2>
        <span className="flex items-center gap-2">
          <Badge tone="ok">+{count('new')}</Badge>
          neu
        </span>
        <span className="flex items-center gap-2">
          <Badge tone="info">{count('changed')}</Badge>
          geändert
        </span>
        <span className="flex items-center gap-2">
          <Badge>{count('same')}</Badge>
          gleich
        </span>
        <a href={to(`chat/${project.channelId}`)} className="jump self-start">
          # {project.channelId} ↗
        </a>
      </aside>
    </div>
  );
}
