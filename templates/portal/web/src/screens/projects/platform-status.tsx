import { StatusDot } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import type { Notice, Project } from '@/data/contracts';
import { useLoad } from '@/data/source';
import { at } from '@/lib/time';
import { to } from '@/router';
import { JumpLink, PlatformMark } from './list';

/** The platform's notices, newest plan first. */
export function Notices({ notices }: { notices: readonly Notice[] }) {
  return (
    <ul aria-label="Wartungshinweise" className="m-0 flex list-none flex-col gap-2 p-0">
      {notices.map((n) => (
        <li key={n.id} className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={n.tone}>{at(n.at)}</Badge>
          <strong className="font-[650]">{n.title}</strong>
          <span className="text-muted-foreground">{n.detail}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The platform as a customer sees it: read-only, its status and the
 * maintenance notices. Clusters, nodes and the platform's tabs stay with
 * the platform's admins.
 */
export function PlatformStatus({ project }: { project: Project }) {
  const notices = useLoad((s) => s.notices(), 'notices');
  return (
    <main className="mx-auto box-border flex max-w-[1360px] flex-col gap-5 px-3 pb-14 pt-4 md:px-8 md:pt-6">
      <header className="flex flex-wrap items-center gap-2.5">
        <PlatformMark size="lg" />
        <h1 className="m-0 text-[22px] font-[650] tracking-tight md:text-[26px]">{project.name}</h1>
        <Badge tone="line">nur lesen</Badge>
        <span className="flex-1" />
        {project.links.map((link) => (
          <JumpLink key={link.label} {...link} />
        ))}
        <JumpLink label={`# ${project.channelId}`} url={to(`chat/${project.channelId}`)} title="Kanal der Plattform: Status und Wartung" />
      </header>
      <div className="grid gap-4 md:grid-cols-[1fr_2fr]">
        <Card aria-labelledby="status-title" className="flex flex-col gap-2 px-[18px] py-4">
          <h2 id="status-title" className="m-0 text-base font-bold">
            Status
          </h2>
          <span className="flex items-center gap-2 text-lg font-[650]">
            <StatusDot health={project.health} />
            {project.healthText}
          </span>
          <span className="text-[13px] text-muted-foreground">Für deine Apps läuft alles auf der Plattform.</span>
        </Card>
        <Card aria-labelledby="notices-title" className="flex flex-col gap-2 px-[18px] py-4">
          <h2 id="notices-title" className="m-0 text-base font-bold">
            Wartung
          </h2>
          {notices === undefined ? <p className="m-0 text-muted-foreground">Lädt …</p> : <Notices notices={notices} />}
        </Card>
      </div>
    </main>
  );
}
