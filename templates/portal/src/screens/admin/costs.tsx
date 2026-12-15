import { Card } from '@/components/ui/card';
import { useLoad } from '@/data/source';
import { money } from '@/lib/time';
import type { NavEntry } from '@/navigation';
import { Page } from './page';

/** Kosten: this month so far, the forecast and the budget. The split per project follows. */
export function Costs({ entry }: { entry: NavEntry }) {
  const costs = useLoad((s) => s.costs(), 'costs');
  if (costs === undefined) return <main className="p-8 text-muted-foreground">Lädt …</main>;
  const hasBudget = costs.budget > 0;
  const used = hasBudget ? Math.min(1, costs.monthToDate / costs.budget) : 0;
  const forecast = hasBudget ? Math.min(1, costs.forecast / costs.budget) : 0;
  const figures = [
    { label: 'Dieser Monat', value: money(costs.monthToDate, costs.currency) },
    { label: 'Prognose', value: money(costs.forecast, costs.currency) },
    { label: 'Budget', value: hasBudget ? money(costs.budget, costs.currency) : 'keins' },
  ];
  return (
    <Page title={entry.label} icon={entry.icon} lead="alle Projekte">
      <Card aria-label="Monat" className="flex flex-col gap-4 px-6 py-5">
        <dl className="m-0 grid grid-cols-3 gap-4">
          {figures.map((f) => (
            <div key={f.label} className="flex flex-col">
              <dt className="text-xs font-bold text-muted-foreground">{f.label}</dt>
              <dd className="m-0 text-[26px] font-[650] tabular-nums">{f.value}</dd>
            </div>
          ))}
        </dl>
        {hasBudget && (
          <div
            role="meter"
            aria-label="Budget verbraucht"
            aria-valuemin={0}
            aria-valuemax={costs.budget}
            aria-valuenow={costs.monthToDate}
            aria-valuetext={`${Math.round(used * 100)} % des Budgets, Prognose ${Math.round(forecast * 100)} %`}
            className="relative h-2.5 overflow-hidden rounded-full bg-muted"
          >
            <span className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${forecast * 100}%` }} />
            <span className="absolute inset-y-0 left-0 rounded-full bg-primary" style={{ width: `${used * 100}%` }} />
          </div>
        )}
        <p className="m-0 text-sm text-muted-foreground">Die Aufteilung nach Projekt und Umgebung folgt.</p>
      </Card>
    </Page>
  );
}
