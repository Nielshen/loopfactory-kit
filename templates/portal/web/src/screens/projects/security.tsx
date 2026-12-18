import { useState, type ReactNode } from 'react';
import { Avatar, StatusDot } from '@/components/people';
import { Segmented } from '@/components/segmented';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { Project, SecurityReport, Severity } from '@/data/contracts';
import { useCan, useLoad } from '@/data/source';
import { byEnv } from '@/lib/stages';
import { at } from '@/lib/time';
import { cn } from '@/lib/utils';
import { to } from '@/router';

const SEVERITIES: readonly { id: Severity; label: string; tile: string }[] = [
  { id: 'critical', label: 'kritisch', tile: 'bg-bad-soft text-bad' },
  { id: 'high', label: 'hoch', tile: 'bg-warn-soft text-warn' },
  { id: 'medium', label: 'mittel', tile: 'bg-background' },
  { id: 'low', label: 'niedrig', tile: 'bg-background text-muted-foreground' },
];

/** Narrows the platform's all-project report to one project. */
function only(report: SecurityReport, projectId: string): SecurityReport {
  const has = (ids: readonly string[]) => ids.includes(projectId);
  return {
    ...report,
    findings: report.findings.filter((f) => has(f.projectIds)),
    policies: report.policies.filter((p) => p.projectId === projectId),
    images: report.images.filter((i) => i.projectId === projectId),
    secrets: report.secrets.filter((s) => s.projectId === projectId),
    access: report.access.filter((a) => has(a.projectIds)),
    elevations: report.elevations.filter((e) => e.projectId === projectId),
    breakGlass: report.breakGlass.filter((b) => b.projectId === projectId),
    audit: report.audit.filter((a) => has(a.projectIds)),
  };
}

function Card({ id, title, aside, children, className }: { id: string; title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-labelledby={id} className={cn('surface flex min-w-0 flex-col gap-2 px-[18px] py-4', className)}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={id} className="m-0 text-base font-bold">
          {title}
        </h2>
        <span className="flex-1" />
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * Sicherheit: findings, policy violations, SBOM and signatures, secrets as
 * metadata, access and the audit log. The platform's tab covers every
 * project, with a filter.
 */
export function Security({ project }: { project: Project }) {
  const full = useLoad((s) => s.security(project.id), `security:${project.id}`);
  const projects = useLoad((s) => s.projects());
  const [filter, setFilter] = useState('alle');
  const [exported, setExported] = useState(false);
  const allowed = useCan();
  if (full === undefined || projects === undefined) return <p className="text-muted-foreground">Lädt …</p>;
  const platform = project.kind === 'platform';
  const report = platform && filter !== 'alle' ? only(full, filter) : full;
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
  const names = (ids: readonly string[]) => (platform ? ids.map(nameOf).join(', ') : ids.length > 1 ? `auch ${ids.filter((i) => i !== project.id).map(nameOf).join(', ')}` : '');
  const filters = [{ id: 'alle', label: 'Alle' }, ...projects.map((p) => ({ id: p.id, label: p.kind === 'platform' ? 'Plattform' : p.name }))];
  return (
    <>
      <div className="flex flex-wrap items-center gap-2.5">
        {platform && <Segmented label="Projekt filtern" options={filters} value={filter} onChange={setFilter} />}
        <span className="flex-1" />
        <a href={to(`chat/${project.channelId}`)} className="jump">
          Wochenbericht ↗
        </a>
        {allowed('audit.export') && <Button onClick={() => setExported(!exported)}>{exported ? '✓ Export erstellt' : 'Export für Audit'}</Button>}
      </div>
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <Card id="findings-title" title="Offene Funde">
          {!(platform && filter !== 'alle') && (
            <dl className="m-0 grid grid-cols-4 gap-2">
              {SEVERITIES.map((s) => (
                <div key={s.id} className={cn('flex flex-col rounded-lg px-2.5 py-2', s.tile)}>
                  <dt className="text-[11px] font-bold">{s.label}</dt>
                  <dd className="m-0 text-xl font-[650]">{report.counts[s.id]}</dd>
                </div>
              ))}
            </dl>
          )}
          <ul aria-label="Funde" className="m-0 flex list-none flex-col gap-1 p-0">
            {report.findings.map((f) => (
              <li key={f.id} className={cn('flex min-h-11 flex-wrap items-center gap-2 rounded-[10px] px-2.5 text-sm', f.severity === 'critical' && 'bg-bad-soft')}>
                <StatusDot health={f.severity === 'critical' ? 'bad' : 'warn'} label={SEVERITIES.find((s) => s.id === f.severity)?.label ?? f.severity} />
                <strong className="font-[650]">{f.title}</strong>
                <span className="text-[13px] text-muted-foreground">{names(f.projectIds)}</span>
                <span className="flex-1" />
                <Badge tone={f.state.tone}>
                  {f.state.text}
                  {f.live && <span className="lf-live size-1.5 rounded-full bg-current" aria-hidden="true" />}
                </Badge>
                <a href={f.link.url} title={f.link.title} className="jump">
                  {f.link.label} ↗
                </a>
              </li>
            ))}
          </ul>
          <span className="text-[13px] text-muted-foreground">Mittel und niedrig im Wochenbericht des Kanals.</span>
        </Card>
        <Card id="policy-title" title="Richtlinien" aside={<Badge tone={report.policies.length ? 'warn' : 'ok'}>{report.policies.length ? `${report.policies.length} Verstoß` : '✓ keine Verstöße'}</Badge>}>
          {report.policies.map((p) => (
            <span key={p.text} className="flex items-center gap-2 text-sm">
              <StatusDot health="warn" />
              {p.text}
              <span className="text-muted-foreground">{nameOf(p.projectId)}</span>
            </span>
          ))}
          <div className="flex items-center gap-2 pt-2">
            <h3 className="m-0 text-sm font-bold">Images</h3>
            <span className="text-xs text-muted-foreground">SBOM {at(report.sbomAt)}</span>
          </div>
          <ul aria-label="Images" className="m-0 flex list-none flex-col gap-1 p-0">
            {report.images.map((i) => (
              <li key={i.name} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono text-xs">{i.name}</span>
                <span className="font-mono text-xs text-muted-foreground">{i.tag}</span>
                <span className="flex-1" />
                <Badge tone={i.signed ? 'ok' : 'bad'}>{i.signed ? '✓ signiert' : 'nicht signiert'}</Badge>
                {i.sbom && <Badge tone="line">SBOM</Badge>}
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        {allowed('secrets.view') && (
          <Card id="secrets-title" title="Secrets" aside={<span className="text-xs text-muted-foreground">nur Metadaten, nie Werte</span>}>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    {['Name', 'Umgebung', 'Alter', 'Rotiert', 'Genutzt von'].map((h) => (
                      <th key={h} scope="col" className="border-b border-muted px-3 py-2.5 font-bold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {byEnv(report.secrets, (s) => s.env).map((s) => (
                    <tr key={s.name}>
                      <th scope="row" className="border-b border-muted px-3 py-2.5 text-left font-mono text-xs font-semibold">
                        {s.name}
                      </th>
                      <td className="border-b border-muted px-3 py-2.5">{s.env}</td>
                      <td className="border-b border-muted px-3 py-2.5 text-muted-foreground">{s.age}</td>
                      <td className={cn('border-b border-muted px-3 py-2.5', s.expiresSoon ? 'font-[650] text-warn' : 'text-muted-foreground')}>{s.rotated}</td>
                      <td className="border-b border-muted px-3 py-2.5 font-mono text-xs text-muted-foreground">{s.usedBy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
        <Card
          id="access-title"
          title="Zugriff"
          aside={
            <a href={to('verwaltung/team')} className="jump">
              Team ↗
            </a>
          }
        >
          <ul aria-label="Wer hat Zugriff" className="m-0 flex list-none flex-col gap-1.5 p-0">
            {report.access.map((a) => (
              <li key={a.actor.id} className="flex flex-wrap items-center gap-2 text-sm">
                <Avatar actor={a.actor} size="sm" labelled />
                <span>{a.actor.name}</span>
                <span className="flex-1" />
                <Badge tone={a.warn ? 'warn' : a.actor.kind === 'agent' ? 'agent' : 'neutral'}>{a.role}</Badge>
              </li>
            ))}
          </ul>
          {report.elevations.map((e) => (
            <span key={e.text} className="flex items-center gap-2 rounded-lg bg-info-soft px-2.5 py-1.5 text-[13px] text-info">
              <span className="flex-1">Auf Zeit · {e.text}</span>
              <span>{e.left}</span>
            </span>
          ))}
          {report.breakGlass.map((b) => (
            <span key={b.text} className="flex items-center gap-2 rounded-lg bg-background px-2.5 py-1.5 text-[13px]">
              <span className="flex-1">Break-glass · {b.text}</span>
              <span className="text-muted-foreground">{b.when}</span>
            </span>
          ))}
        </Card>
      </div>
      <Card id="audit-title" title="Audit-Log">
        <ol aria-label="Audit-Log" className="m-0 flex list-none flex-col gap-1 p-0">
          {report.audit.map((a) => (
            <li key={a.id} className="flex min-h-9 flex-wrap items-center gap-2.5 text-sm">
              <span className="w-12 font-mono text-xs text-muted-foreground">{at(a.at)}</span>
              <Avatar actor={a.actor} size="sm" labelled />
              <span className="flex-1">{a.text}</span>
              {platform && <span className="text-[13px] text-muted-foreground">{a.projectIds.map(nameOf).join(', ')}</span>}
            </li>
          ))}
        </ol>
      </Card>
    </>
  );
}
