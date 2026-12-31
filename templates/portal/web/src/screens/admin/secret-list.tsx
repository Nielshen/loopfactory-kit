/**
 * The secrets an app asks for in one environment: which are set, since when
 * and in which version, the ones without a value first. Never a value, nor
 * anything about it: the server tells none.
 *
 * It says so where it cannot tell: a platform that does not know the op, an
 * app that does not run here, a platform that fails.
 */
import type { Snapshot } from '@/api/cache';
import type { SecretEntry, SecretList } from '@/api/gen';
import { Bone, Loading } from '@/components/state/skeleton';
import { Button } from '@/components/ui/button';
import { date, full } from '@/lib/time';
import { cn } from '@/lib/utils';
import { t } from '@/text/lazy';

function Row({ entry: { name, reason, version, setAt } }: { entry: SecretEntry }) {
  const state = setAt !== undefined ? t('secrets.list.since', date(setAt)) : version === 0 ? t('secrets.list.unset') : t('secrets.list.gone');
  return (
    <li data-secret={name} data-set={setAt !== undefined} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-0 border-t border-solid border-border py-2.5 first:border-t-0">
      <span className="min-w-0 break-words">
        <span className="font-mono text-sm font-[650]">{name}</span>
        <span className="block text-[13px] text-muted-foreground">{reason}</span>
      </span>
      <span className="text-[13px]">
        <span title={setAt === undefined ? undefined : full(setAt)} className={cn(setAt === undefined && 'font-[650]')}>
          {state}
        </span>
        {version > 0 && <span className="text-muted-foreground"> · {t('secrets.list.version', version)}</span>}
      </span>
    </li>
  );
}

const NOTE = 'm-0 text-[13px] text-muted-foreground';

export function SetList({
  asked,
  snapshot,
  entries,
  byHand,
  onRetry,
}: {
  /** Whether the platform offers the list to this session. */
  asked: boolean;
  /** `null` while no app and environment are chosen. */
  snapshot: Snapshot<SecretList> | null;
  entries: readonly SecretEntry[] | undefined;
  /** Whether a form follows, in which a name that is not listed can be typed. */
  byHand: boolean;
  onRetry: () => void;
}) {
  if (!asked) return <p className={NOTE}>{`${t('secrets.list.older')} ${t('secrets.list.byHand')}`}</p>;
  if (snapshot === null) return <p className={NOTE}>{t('secrets.list.choose')}</p>;
  if (entries === undefined && snapshot.state !== 'loading') {
    const absent = snapshot.error?.code === 'not-found';
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className={NOTE}>
          {absent ? t('secrets.list.absent') : t('secrets.list.failed')}
          {byHand && ` ${t('secrets.list.byHand')}`}
        </p>
        {!absent && snapshot.state !== 'forbidden' && (
          <Button type="button" onClick={onRetry}>
            {t('states.retry')}
          </Button>
        )}
      </div>
    );
  }
  return (
    <Loading loading={entries === undefined} label={t('secrets.theSecrets')} skeleton={<Bone className="h-[88px]" />}>
      {entries?.length === 0 ? (
        <p className={NOTE}>{t('secrets.list.none')}</p>
      ) : (
        <ul aria-label={t('secrets.list.title')} className="m-0 list-none p-0">
          {entries?.map((entry) => <Row key={entry.name} entry={entry} />)}
        </ul>
      )}
      {!byHand && <p className={NOTE}>{t('secrets.list.readers')}</p>}
    </Loading>
  );
}
