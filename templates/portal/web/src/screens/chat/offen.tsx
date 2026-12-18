import { useRef } from 'react';
import type { Snapshot } from '@/api/cache';
import type { BallItem, OffenPage, Project } from '@/api/gen';
import { Degraded } from '@/components/state/degraded';
import { Empty } from '@/components/state/empty';
import { failedDown, Stale } from '@/components/state/stale';
import { Badge } from '@/components/ui/badge';
import { split } from '@/lib/open';
import { t } from '@/text';
import { MineRow, OtherRow, useItemActions, useTriageKeys } from './items';
import { useFocusKeeper, useRowKeys } from './triage';

/**
 * "Offen", the chat's first entry: what waits on me and what others hold,
 * across all projects. Acting on an item makes it disappear, and the
 * focus moves on to the next row, so `j`, `e`, `e`, `i` works through the
 * list without a pointer.
 *
 * Its alert items come from monitoring: while that is down they keep their
 * last state, with "Stand …" (plan 4.8); nothing is created or closed.
 */
export function Offen({ items, projects, snapshot }: { items: readonly BallItem[]; projects: readonly Project[]; snapshot: Snapshot<OffenPage> }) {
  const { mine, others } = split(items);
  const lists = useRef<HTMLDivElement>(null);
  const keeper = useFocusKeeper(lists);
  const actions = useItemActions(keeper);
  useRowKeys(lists);
  useTriageKeys(lists, items, actions);
  return (
    <section aria-labelledby="offen-title" className="surface flex min-w-0 flex-col">
      <header className="flex flex-wrap items-center gap-2.5 border-b border-border px-4 py-3.5">
        <h1 id="offen-title" className="m-0 text-[19px] font-[650]">
          {t('chat.offen.title')}
        </h1>
        <span className="text-[13px] text-muted-foreground">{t('chat.offen.all')}</span>
        <Stale snapshot={snapshot} section="insight" />
        <span className="flex-1" />
        {actions.toast}
      </header>
      <Degraded snapshot={snapshot} section="insight" source={failedDown(snapshot) ? t('chat.offen.title') : t('projects.sources.insight')}>
        <div ref={lists} tabIndex={-1} className="flex flex-wrap items-start gap-4 px-3 pb-4 pt-3 outline-none">
          <div className="flex min-w-0 flex-[3_1_520px] flex-col gap-0.5">
            <h2 id="mine-title" className="m-0 flex items-center gap-2 px-2.5 pb-1 pt-1 text-xs font-bold text-muted-foreground">
              {t('chat.offen.mine')}
              <Badge tone="count" className="text-[11px]">
                {mine.length}
              </Badge>
            </h2>
            {mine.length === 0 ? (
              // What is with others is the column beside it.
              <Empty kind="done" title={t('chat.offen.mineEmpty')} />
            ) : (
              <ul aria-labelledby="mine-title" className="m-0 flex list-none flex-col gap-0.5 p-0">
                {mine.map((item) => (
                  <MineRow key={item.id} item={item} projects={projects} run={actions.run} />
                ))}
              </ul>
            )}
          </div>
          <div className="flex min-w-0 flex-[2_1_320px] flex-col gap-0.5">
            <h2 id="others-title" className="m-0 px-2.5 pb-1 pt-1 text-xs font-bold text-muted-foreground">
              {t('chat.offen.others', others.length)}
            </h2>
            {others.length === 0 ? (
              <Empty kind="done" title={t('chat.offen.othersEmpty')} />
            ) : (
              <ul aria-labelledby="others-title" className="m-0 flex list-none flex-col gap-0.5 p-0">
                {others.map((item) => (
                  <OtherRow key={item.id} item={item} projects={projects} />
                ))}
              </ul>
            )}
          </div>
        </div>
      </Degraded>
    </section>
  );
}
