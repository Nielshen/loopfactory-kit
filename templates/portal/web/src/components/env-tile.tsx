/**
 * An environment as an object (plan 3.7, after Vercel): what runs, since
 * when, from which change, and how far it is from dev. The tiles of a
 * project stand in a fixed order, Sandboxen → dev → prod (`byStage`).
 * Health is never colour alone: an icon of its own shape and a word. An app
 * that sleeps is healthy and says "schläft" (`lib/rest.ts`); a static
 * website has the same tile with its release, without an image.
 */
import type { Environment, Health } from '@/api/gen';
import { CopyId, shortDigest, shortSha } from '@/components/copy-id';
import { Icon, type IconName } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { type Rest, restOf } from '@/lib/rest';
import { ago, endsIn, full, minutesUntil } from '@/lib/time';
import { cn } from '@/lib/utils';
import { t } from '@/text';

const HEALTH_ICON: Record<Health, IconName> = {
  ok: 'circle-check',
  warn: 'alert',
  bad: 'circle-x',
  off: 'circle-minus',
  unknown: 'circle-help',
};

const HEALTH_TONE: Record<Health, string> = {
  ok: 'text-ok',
  warn: 'text-warn',
  bad: 'text-bad',
  off: 'text-muted-foreground',
  unknown: 'text-muted-foreground',
};

const REST_ICON: Record<Rest, IconName> = { asleep: 'moon', waking: 'sunrise' };

interface HealthMarkProps {
  health: Health;
  /** Its own icon and word, in the health's colour. */
  rest?: Rest | undefined;
  /** Replaces the word. */
  word?: string;
  className?: string;
}

/** A health as an icon of its own shape and a word. */
export function HealthMark({ health, rest, word = rest === undefined ? t(`people.health.${health}`) : t(`projects.rest.${rest}`), className }: HealthMarkProps) {
  return (
    <span data-health={health} className={cn('inline-flex items-center gap-1 text-xs font-[650]', HEALTH_TONE[health], className)}>
      <Icon name={rest === undefined ? HEALTH_ICON[health] : REST_ICON[rest]} size={14} strokeWidth={2.2} />
      {word}
    </span>
  );
}

/** The short form of what runs: the commit's first 7 characters, else the image digest's. */
export function shortVersion(env: Environment): string {
  if (env.site !== undefined) return shortSha(env.site.commit);
  if (env.version === undefined) return '–';
  return env.version.commit === undefined ? shortDigest(env.version.digest) : shortSha(env.version.commit);
}

/** A sandbox by its name, dev and prod by their stage. */
export function stageName(env: Pick<Environment, 'kind' | 'name'>): string {
  return env.kind === 'sandbox' ? env.name : t(`projects.stage.${env.kind}`);
}

/** The anchor of an environment's tile: `/projekte/<id>#env-<name>`. */
export function envAnchor(name: string): string {
  return `env-${name}`;
}

/** The host of a link for its title; the URL itself when it is not absolute. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** The tile's health. Not ready says so with its reason code, except when nobody wants it to be. */
function TileHealth({ env }: { env: Environment }) {
  const rest = restOf(env);
  if (rest !== undefined) return <HealthMark health={env.health} rest={rest} />;
  if (env.status.ready || (env.health === 'off' && env.status.reason === 'stopped')) return <HealthMark health={env.health} />;
  return <HealthMark health={env.health === 'ok' ? 'warn' : env.health} word={t('projects.notReady', env.status.reason)} />;
}

/** One environment: health, age, change, commit and digest to copy, ref, expiry, distance to dev. */
export function EnvTile({ env, now = Date.now() }: { env: Environment; now?: number }) {
  const name = stageName(env);
  const { site, version } = env;
  const release = site ?? version;
  // Absent is unknown, not 0: no line then.
  const behind = env.behindDev;
  const soon = env.expiresAt !== undefined && minutesUntil(env.expiresAt, now) < 60;
  return (
    <Card id={envAnchor(env.name)} aria-label={`${name}: ${release?.title ?? env.name}`} className="flex min-w-0 flex-1 flex-col gap-2 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <strong className="text-sm">{name}</strong>
        <TileHealth env={env} />
        <span className="flex-1" />
        {env.deployedAt !== undefined && (
          <time dateTime={env.deployedAt} title={full(env.deployedAt)} className="text-xs text-muted-foreground">
            {ago(env.deployedAt, now)}
          </time>
        )}
      </div>
      <div className="text-[15px] font-[650] leading-tight">{release?.title ?? '–'}</div>
      {release !== undefined && (
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 text-xs">
          {release.commit !== undefined && (
            <>
              <dt className="text-muted-foreground">{t('projects.commit')}</dt>
              <dd className="m-0 min-w-0">
                <CopyId label={t('projects.commit')} value={release.commit} short={shortSha(release.commit)} />
              </dd>
            </>
          )}
          {version !== undefined && (
            <>
              <dt className="text-muted-foreground">{t('projects.digest')}</dt>
              <dd className="m-0 min-w-0">
                <CopyId label={t('projects.digest')} value={version.digest} short={shortDigest(version.digest)} />
              </dd>
            </>
          )}
          {site !== undefined && (
            <>
              <dt className="text-muted-foreground">{t('projects.kind')}</dt>
              <dd className="m-0 min-w-0">{t('projects.site')}</dd>
            </>
          )}
        </dl>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {release?.ref !== undefined && (
          <Badge tone={env.kind === 'sandbox' ? 'info' : 'line'} className="font-mono text-[11px]" title={env.kind === 'prod' ? t('projects.release') : t('projects.branch')}>
            {release.ref}
          </Badge>
        )}
        {env.url !== undefined && (
          <a href={env.url} className="inline-flex min-h-6 items-center text-xs font-semibold no-underline hover:underline">
            {hostOf(env.url)} ↗
          </a>
        )}
      </div>
      {restOf(env) === 'asleep' && <span className="text-xs text-muted-foreground">{t('projects.asleepHint')}</span>}
      {env.expiresAt !== undefined && (
        <span className={cn('mt-auto text-xs', soon ? 'font-[650] text-warn' : 'text-muted-foreground')}>{endsIn(env.expiresAt, now)}</span>
      )}
      {behind !== undefined && (
        <div
          className={cn(
            'border-t border-muted pt-2 text-xs',
            env.kind === 'sandbox' && 'text-muted-foreground',
            env.kind !== 'sandbox' && behind === 0 && 'font-[650] text-ok',
            env.kind !== 'sandbox' && behind > 0 && 'font-[650] text-warn',
          )}
        >
          {env.kind !== 'sandbox' && behind === 0 ? t('projects.upToDate') : t('projects.behind', behind)}
        </div>
      )}
    </Card>
  );
}
