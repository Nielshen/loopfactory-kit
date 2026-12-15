import { Avatar, KindBadge } from '@/components/people';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useCan, useLoad } from '@/data/source';
import { ROLE_ORDER, ROLES } from '@/lib/roles';
import { ago } from '@/lib/time';
import type { NavEntry } from '@/navigation';
import { Page } from './page';

/**
 * Team & Zugriff: who has access, each role in plain words, hints about
 * unused rights. Everyone sees it; only admins change it.
 */
export function Team({ entry }: { entry: NavEntry }) {
  const members = useLoad((s) => s.members(), 'members');
  const allowed = useCan();
  const manage = allowed('team.manage');
  if (members === undefined) return <main className="p-8 text-muted-foreground">Lädt …</main>;
  return (
    <Page
      title={entry.label}
      icon={entry.icon}
      lead={`${members.length} mit Zugriff`}
      aside={manage && <Button variant="default">+ Einladen</Button>}
    >
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <section aria-labelledby="who-title" className="surface flex min-w-0 flex-col gap-2 px-[18px] py-4">
          <h2 id="who-title" className="m-0 text-base font-bold">
            Wer hat Zugriff
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  {['Wer', 'Rolle', 'Vergeben von', 'Zuletzt aktiv', ...(manage ? [''] : [])].map((h, i) => (
                    <th key={h || i} scope="col" className="border-b border-muted px-3 py-2.5 font-bold">
                      {h || <span className="sr-only">Aktion</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.actor.id}>
                    <th scope="row" className="border-b border-muted px-3 py-2.5 text-left font-semibold">
                      <span className="flex items-center gap-2 whitespace-nowrap">
                        <Avatar actor={m.actor} size="md" />
                        {m.actor.name}
                      </span>
                    </th>
                    <td className="border-b border-muted px-3 py-2.5">
                      <span className="flex flex-wrap items-center gap-1.5">
                        {m.role === null ? <KindBadge actor={m.actor} /> : <Badge>{(ROLES[m.role] as { label: string } | undefined)?.label ?? m.role}</Badge>}
                        {m.role === null && <span className="text-xs text-muted-foreground">handelt im Auftrag eines Menschen, nie mit mehr Rechten</span>}
                        {m.elevation && <Badge tone="info">{m.elevation}</Badge>}
                        {m.hint && <Badge tone="warn">{m.hint}</Badge>}
                      </span>
                    </td>
                    <td className="whitespace-nowrap border-b border-muted px-3 py-2.5 text-muted-foreground">{m.grantedBy?.name ?? '–'}</td>
                    <td className="whitespace-nowrap border-b border-muted px-3 py-2.5 text-muted-foreground">{ago(m.lastActive)}</td>
                    {manage && (
                      <td className="border-b border-muted px-3 py-2.5 text-right">
                        {m.hint && (
                          <Button size="sm" title={`${m.actor.name}: Rechte reduzieren`}>
                            Reduzieren
                          </Button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section aria-labelledby="roles-title" className="surface flex flex-col gap-2 px-[18px] py-4">
          <h2 id="roles-title" className="m-0 text-base font-bold">
            Rollen in Worten
          </h2>
          <dl className="m-0 flex flex-col gap-2.5">
            {ROLE_ORDER.map((role) => (
              <div key={role} className="flex flex-col">
                <dt className="text-sm font-[650]">{ROLES[role].label}</dt>
                <dd className="m-0 text-sm text-muted-foreground">{ROLES[role].says}</dd>
              </div>
            ))}
          </dl>
          {!manage && <p className="m-0 pt-1 text-[13px] text-muted-foreground">Ändern können Owner und Admins.</p>}
        </section>
      </div>
    </Page>
  );
}
