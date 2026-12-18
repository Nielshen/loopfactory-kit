import { Icon } from '@/components/icons';
import { Monogram, StatusDot } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { BallItem, Project, Tone } from '@/data/contracts';
import { useCan, useLoad } from '@/data/source';
import { Notices } from './platform-status';
import { concerns } from '@/lib/open';
import { byStage } from '@/lib/stages';
import { cn } from '@/lib/utils';
import { to } from '@/router';

/** How far prod is from dev, as the list shows it. */
export function prodState(project: Project): { text: string; tone: Tone } {
  const prod = project.environments.find((e) => e.kind === 'prod');
  if (prod === undefined) return { text: 'keine', tone: 'neutral' };
  if (prod.health === 'bad') return { text: 'Störung', tone: 'bad' };
  if (prod.behindDev > 0) return { text: `${prod.behindDev} hinter dev`, tone: 'warn' };
  return { text: 'auf Stand', tone: 'ok' };
}

/** What waits on me in the project. */
export function openFor(ball: readonly BallItem[] | undefined, projectId: string, meId: string | undefined): number {
  return ball?.filter((item) => item.holder.id === meId && concerns(item, projectId)).length ?? 0;
}

const TONE_TILE: Record<Tone, string> = {
  neutral: 'bg-muted text-foreground',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  bad: 'bg-bad-soft text-bad',
  info: 'bg-info-soft text-info',
  agent: 'bg-agent-soft text-agent',
};

/** A small link to something outside the console, marked ↗. */
export function JumpLink({ label, url, title }: { label: string; url: string; title: string }) {
  const external = /^https?:/.test(url);
  return (
    <a
      href={url}
      title={title}
      className="inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-full bg-muted px-2.5 text-[13px] font-semibold text-foreground no-underline hover:bg-accent hover:text-accent-foreground"
    >
      {label} ↗{external && <span className="sr-only"> (öffnet {new URL(url).host})</span>}
    </a>
  );
}

/** The platform's mark: a server on the primary colour. */
export function PlatformMark({ size = 'md' }: { size?: 'xs' | 'md' | 'lg' }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex flex-none items-center justify-center bg-primary text-primary-foreground',
        size === 'xs' && 'size-[18px] rounded-[5px]',
        size === 'md' && 'size-[22px] rounded-[var(--radius-chip)]',
        size === 'lg' && 'size-[34px] rounded-[10px]',
      )}
    >
      <Icon name="server" size={size === 'lg' ? 18 : 11} strokeWidth={2.4} />
    </span>
  );
}

function OpenBadge({ project, open }: { project: Project; open: number }) {
  if (open === 0) return null;
  return (
    <a href={to(`chat/${project.channelId}`)} title="Offen im Chat" className="no-underline">
      <Badge tone="count">{open} offen</Badge>
    </a>
  );
}

function PlatformCard({ project, open }: { project: Project; open: number }) {
  const prod = prodState(project);
  return (
    <Card aria-labelledby={`project-${project.id}`} className="flex flex-wrap items-center gap-4 px-[18px] py-4">
      <div className="flex items-center gap-2.5">
        <PlatformMark size="lg" />
        <h3 id={`project-${project.id}`} className="m-0 text-lg font-[650]">
          <a href={to(`projekte/${project.id}`)} className="no-underline hover:underline">
            {project.name}
          </a>
        </h3>
        <StatusDot health={project.health} label={project.healthText} />
      </div>
      <dl className="m-0 flex flex-[1_1_360px] flex-wrap gap-1.5" title="dev → prod">
        {byStage(project.environments).map((env) => {
          const nodes = env.facts?.find((f) => f.label === 'Knoten')?.value;
          const k8s = env.facts?.find((f) => f.label === 'Kubernetes')?.value;
          const isProd = env.kind === 'prod';
          return (
            <div key={env.id} className={cn('flex flex-1 flex-col gap-0.5 rounded-lg px-2.5 py-2', isProd ? TONE_TILE[prod.tone] : 'bg-muted')}>
              <dt className="text-[11px] font-bold">
                {env.kind}
                {nodes ? ` · ${nodes} Knoten` : ''}
              </dt>
              <dd className="m-0 font-mono text-xs font-semibold">
                {isProd ? prod.text : `${k8s ? `k8s ${k8s} · ` : ''}${env.commit.sha}`}
              </dd>
            </div>
          );
        })}
      </dl>
      <div className="flex items-center gap-1.5">
        <OpenBadge project={project} open={open} />
        <JumpLink label={`# ${project.channelId}`} url={to(`chat/${project.channelId}`)} title="Kanal der Plattform" />
      </div>
    </Card>
  );
}

/** The platform for a customer: its status and the next maintenance, nothing of its insides. */
function PlatformReadOnlyCard({ project }: { project: Project }) {
  const notices = useLoad((s) => s.notices(), 'notices');
  return (
    <Card aria-labelledby={`project-${project.id}`} className="flex flex-wrap items-center gap-4 px-[18px] py-4">
      <div className="flex items-center gap-2.5">
        <PlatformMark size="lg" />
        <h3 id={`project-${project.id}`} className="m-0 text-lg font-[650]">
          <a href={to(`projekte/${project.id}`)} className="no-underline hover:underline">
            {project.name}
          </a>
        </h3>
        <StatusDot health={project.health} label={project.healthText} />
        <Badge tone="line">nur lesen</Badge>
      </div>
      <div className="min-w-0 flex-[1_1_360px]">{notices && <Notices notices={notices.slice(0, 1)} />}</div>
      <JumpLink label={`# ${project.channelId}`} url={to(`chat/${project.channelId}`)} title="Kanal der Plattform: Status und Wartung" />
    </Card>
  );
}

function AppCard({ project, open }: { project: Project; open: number }) {
  const prod = prodState(project);
  const dev = project.environments.find((e) => e.kind === 'dev');
  const sandboxes = project.environments.filter((e) => e.kind === 'sandbox').length;
  return (
    <Card className="flex flex-col gap-3.5 px-[18px] py-4" aria-labelledby={`project-${project.id}`}>
      <div className="flex items-center gap-2.5">
        <Monogram name={project.name} size="lg" />
        <h3 id={`project-${project.id}`} className="m-0 text-lg font-[650]">
          <a href={to(`projekte/${project.id}`)} className="no-underline hover:underline">
            {project.name}
          </a>
        </h3>
        <StatusDot health={project.health} label={project.healthText} />
        <span className="flex-1" />
        <OpenBadge project={project} open={open} />
      </div>
      <dl className="m-0 grid grid-cols-3 gap-1.5" title="Sandboxen → dev → prod">
        <div className="flex flex-col gap-0.5 rounded-lg bg-muted px-2.5 py-2">
          <dt className="text-[11px] font-bold text-muted-foreground">Sandboxen</dt>
          <dd className="m-0 text-sm font-bold">{sandboxes}</dd>
        </div>
        <div className="flex flex-col gap-0.5 rounded-lg bg-muted px-2.5 py-2">
          <dt className="text-[11px] font-bold text-muted-foreground">dev</dt>
          <dd className="m-0 font-mono text-[13px] font-semibold">{dev?.commit.sha ?? '–'}</dd>
        </div>
        <div className={cn('flex flex-col gap-0.5 rounded-lg px-2.5 py-2', TONE_TILE[prod.tone])}>
          <dt className="text-[11px] font-bold">prod</dt>
          <dd className="m-0 text-[13px] font-bold">{prod.text}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center gap-1.5">
        <JumpLink label={`# ${project.channelId}`} url={to(`chat/${project.channelId}`)} title="Kanal des Projekts" />
        {project.links.map((link) => (
          <JumpLink key={link.label} {...link} />
        ))}
      </div>
    </Card>
  );
}

/** Projekte: the platform pinned on top, then the apps. The list is the monitoring overview. */
export function Projects() {
  const projects = useLoad((s) => s.projects());
  const ball = useLoad((s) => s.ball(), 'ball');
  const me = useLoad((s) => s.me());
  const allowed = useCan();
  const platform = projects?.filter((p) => p.kind === 'platform') ?? [];
  const apps = projects?.filter((p) => p.kind === 'app') ?? [];
  return (
    <main className="mx-auto box-border flex max-w-[1360px] flex-col gap-3 px-3 pb-14 pt-4 md:px-8 md:pt-6">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="m-0 text-[28px] font-[650] tracking-tight">Projekte</h1>
        <span className="flex-1" />
        {allowed('deploy') && (
          <Button variant="default" title="Der dev-agent legt Repo, Umgebungen, Docs und Kanal an">
            + Neue App
          </Button>
        )}
      </div>
      <section aria-labelledby="group-platform" className="flex flex-col gap-2">
        <h2 id="group-platform" className="m-0 px-1 pt-2 text-xs font-bold text-muted-foreground">
          Plattform
        </h2>
        {platform.map((p) =>
          allowed('platform.full') ? <PlatformCard key={p.id} project={p} open={openFor(ball, p.id, me?.id)} /> : <PlatformReadOnlyCard key={p.id} project={p} />,
        )}
      </section>
      <section aria-labelledby="group-apps" className="flex flex-col gap-2">
        <h2 id="group-apps" className="m-0 px-1 pt-2 text-xs font-bold text-muted-foreground">
          Apps · {apps.length}
        </h2>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,360px),1fr))] gap-4">
          {apps.map((p) => (
            <AppCard key={p.id} project={p} open={openFor(ball, p.id, me?.id)} />
          ))}
        </div>
      </section>
    </main>
  );
}
