/**
 * "Secrets": sets one value of an app's own secret. A form and nothing
 * more: which secrets there are, since when and in which version is a
 * thing no op of the protocol says, so the page does not either.
 *
 * The value:
 * - It lives in its field and nowhere else: the field is uncontrolled, so
 *   no state, no attribute and no draft holds it. It is read when it is
 *   sent, and the field is replaced by an empty one before the request
 *   leaves, whatever the answer will be.
 * - There is no `<form>` and the field has no `name`: Enter sends nothing,
 *   and nothing can put the value into an address.
 *
 * What it replaces: a request names the version it replaces. That is 0,
 * or the version this page was told when it set the value itself, for as
 * long as it is open. Where another one is set, nothing is overwritten:
 * the page says so and offers a second button, for which somebody names
 * the version.
 *
 * An unknown outcome is said as one, and nothing is sent again by itself.
 */
import { useId, useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import type { Project, Session } from '@/api/gen';
import { Icon } from '@/components/icons';
import { Segmented } from '@/components/segmented';
import { Degraded } from '@/components/state/degraded';
import { Empty } from '@/components/state/empty';
import { ErrorState, RequestId } from '@/components/state/error';
import { Forbidden } from '@/components/state/forbidden';
import { useOffline } from '@/components/state/offline';
import { Bone, Loading } from '@/components/state/skeleton';
import { Button } from '@/components/ui/button';
import { nameProblem, placeKey, readAnswer, valueProblem, versionOf, type SecretAnswer, type SecretPlace } from '@/lib/secrets';
import { byStage } from '@/lib/stages';
import { cn } from '@/lib/utils';
import type { NavEntry } from '@/navigation';
import { allows, useProjects, useRetry, useSetSecret } from '@/resources';
import { t } from '@/text/lazy';
import { Page } from './page';

/** `secrets.set` as the session's permissions name it. */
const PERMISSION = 'secrets.set';

const FIELD = 'box-border min-h-[42px] w-full rounded-[10px] border-0 bg-muted px-3 text-base text-foreground';

/** Asks the browser and the common password managers neither to fill a field in nor to keep it. */
const UNKEPT = {
  spellCheck: false,
  autoCapitalize: 'none',
  autoCorrect: 'off',
  'data-1p-ignore': '',
  'data-bwignore': '',
  'data-lpignore': 'true',
} as const;

type FieldName = 'project' | 'env' | 'name' | 'value' | 'version';
type Problems = Partial<Record<FieldName, string>>;
type Lines = 'one' | 'many';

/** What became of the last value sent from here. */
interface Outcome {
  readonly place: SecretPlace;
  /** The version the request named. */
  readonly named: number;
  /** Whether the page itself was told that version, or 0. */
  readonly typed: boolean;
  /** Whether a request before it, for the same place, ended unknown. */
  readonly unclear: boolean;
  readonly answer: SecretAnswer;
}

/** The attributes that tie a control to its problem and its hint. */
function described(id: string, problem: string | undefined, hint?: string) {
  const by = [...(problem === undefined ? [] : [`${id}-problem`]), ...(hint === undefined ? [] : [`${id}-hint`])].join(' ');
  return { id, 'aria-invalid': problem === undefined ? undefined : true, 'aria-describedby': by === '' ? undefined : by } as const;
}

function Field({ id, label, hint, problem, aside, children }: { id: string; label: string; hint?: string; problem: string | undefined; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-[34px] flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-[650]">
          {label}
        </label>
        {aside}
      </div>
      {children}
      {problem !== undefined && (
        <p id={`${id}-problem`} className="m-0 text-[13px] text-bad">
          {problem}
        </p>
      )}
      {hint !== undefined && (
        <p id={`${id}-hint`} className="m-0 text-[13px] text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

function Choice({ id, label, hint, problem, options, value, onChange }: { id: string; label: string; hint?: string; problem: string | undefined; options: readonly { id: string; label: string }[]; value: string; onChange: (id: string) => void }) {
  return (
    <Field id={id} label={label} {...(hint === undefined ? {} : { hint })} problem={problem}>
      <select {...described(id, problem, hint)} className={FIELD} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="" disabled>
          {t('secrets.choose')}
        </option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** The sentence for an answer: what it says about the value, first. */
function sentence({ place, named, typed, answer }: Outcome): string {
  const where = t('secrets.place', place.name, place.env, place.project);
  switch (answer.kind) {
    case 'set':
      return t('secrets.done', where, answer.version);
    case 'taken':
      if (named === 0) return t('secrets.taken.exists', where);
      return typed ? t('secrets.taken.other', where, named) : t('secrets.taken.since', where);
    case 'absent':
      return t('secrets.absent');
    case 'refused':
      return t('secrets.refused', where);
    case 'unknown':
      return t('secrets.unknown', where);
  }
}

/** What to do now, below the sentence. */
function Next({ outcome: { answer, unclear } }: { outcome: Outcome }) {
  switch (answer.kind) {
    case 'set':
      return (
        <ul className="m-0 list-disc pl-5">
          <li>{t('secrets.next.minutes')}</li>
          <li>{t('secrets.next.restart')}</li>
          <li>{t('secrets.next.withdraw')}</li>
          <li>{t('secrets.next.version')}</li>
        </ul>
      );
    case 'taken':
      return (
        <>
          {unclear && <p className="m-0">{t('secrets.taken.own')}</p>}
          <p className="m-0">{t('secrets.taken.how')}</p>
        </>
      );
    case 'absent':
      return null;
    case 'refused': {
      const { code, retryAfterMs } = answer.error;
      const wait = code === 'rate-limited' && retryAfterMs !== null;
      return <p className="m-0">{wait ? t('secrets.limited', Math.max(1, Math.ceil(retryAfterMs / 60_000))) : t(`errors.${code}`)}</p>;
    }
    case 'unknown':
      return <p className="m-0">{t('secrets.unknownNext')}</p>;
  }
}

const GROUND: Record<SecretAnswer['kind'], string> = {
  set: 'bg-ok-soft',
  taken: 'bg-warn-soft',
  absent: 'bg-warn-soft',
  refused: 'bg-bad-soft',
  unknown: 'bg-warn-soft',
};

function Outcomes({ outcome }: { outcome: Outcome | null }) {
  const error = outcome !== null && 'error' in outcome.answer ? outcome.answer.error : null;
  return (
    <>
      {/* Always there, so that the outcome is announced when it comes. */}
      <div role="status">
        {outcome !== null && (
          <div data-outcome={outcome.answer.kind} className={cn('flex flex-col gap-1.5 rounded-[10px] px-4 py-3 text-sm', GROUND[outcome.answer.kind])}>
            <p className="m-0 flex items-start gap-2 font-[650]">
              <Icon name={outcome.answer.kind === 'set' ? 'check' : 'alert'} size={16} />
              <span className="min-w-0 break-words">{sentence(outcome)}</span>
            </p>
            <Next outcome={outcome} />
          </div>
        )}
      </div>
      {error !== null && error.requestId !== null && <RequestId id={error.requestId} />}
    </>
  );
}

function SecretForm({ apps }: { apps: readonly Project[] }) {
  const base = useId();
  const ids: Record<FieldName, string> = { project: `${base}-project`, env: `${base}-env`, name: `${base}-name`, value: `${base}-value`, version: `${base}-version` };
  const offline = useOffline();
  const setSecret = useSetSecret();
  const [picked, setPicked] = useState({ project: '', env: '' });
  const [name, setName] = useState('');
  const [lines, setLines] = useState<Lines>('one');
  const [typed, setTyped] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  /** What the platform told this page: the versions it set itself. */
  const [versions, setVersions] = useState<ReadonlyMap<string, number>>(new Map());
  /** The places whose last request ended unknown. */
  const [unclear, setUnclear] = useState<ReadonlySet<string>>(new Set());
  /** One more after each value sent: the field is a new one, without the old one's undo. */
  const [round, setRound] = useState(0);
  const field = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const busy = useRef(false);

  const only = <T,>(list: readonly T[]): T | undefined => (list.length === 1 ? list[0] : undefined);
  const app = apps.find((p) => p.id === picked.project) ?? only(apps);
  const environments = byStage(app?.environments ?? []);
  const env = environments.find((e) => e.name === picked.env) ?? only(environments);
  const place: SecretPlace = { project: app?.id ?? '', env: env?.name ?? '', name };
  const key = placeKey(place);
  const known = versions.get(key) ?? 0;
  /** Another version is set at this very place: only the second button sends. */
  const taken = outcome?.answer.kind === 'taken' && placeKey(outcome.place) === key;

  const solved = (which: FieldName) => setProblems(({ [which]: _solved, ...rest }) => rest);
  /** Another place: what was said of the last one no longer belongs to the form. */
  const moved = (which: FieldName) => {
    solved(which);
    setOutcome(null);
    setTyped('');
  };

  const problemsOf = (value: string, version: number | null): Problems => {
    const badName = nameProblem(name);
    const badValue = valueProblem(value);
    return {
      ...(place.project === '' ? { project: t('secrets.problems.project') } : {}),
      ...(place.env === '' ? { env: t('secrets.problems.env') } : {}),
      ...(badName === null ? {} : { name: t(`secrets.problems.name.${badName}`) }),
      ...(badValue === null ? {} : { value: t(`secrets.problems.value.${badValue}`) }),
      ...(version === null ? { version: t('secrets.problems.version') } : {}),
    };
  };

  const send = async (version: number | null, byHand: boolean) => {
    if (busy.current || offline) return;
    const value = field.current?.value ?? '';
    const found = problemsOf(value, version);
    setProblems(found);
    const first = (['project', 'env', 'name', 'value', 'version'] as const).find((which) => found[which] !== undefined);
    if (first !== undefined || version === null) {
      if (first !== undefined) document.getElementById(ids[first])?.focus();
      return;
    }
    busy.current = true;
    if (field.current !== null) field.current.value = '';
    setRound((n) => n + 1);
    setSending(true);
    setOutcome(null);
    setTyped('');
    const answer = readAnswer(await setSecret({ ...place, version, value }));
    busy.current = false;
    setSending(false);
    setOutcome({ place, named: version, typed: byHand, unclear: unclear.has(key), answer });
    if (answer.kind === 'set') setVersions((all) => new Map(all).set(key, answer.version));
    if (answer.kind === 'taken') setVersions((all) => new Map([...all].filter(([other]) => other !== key)));
    if (answer.kind === 'unknown') setUnclear((all) => new Set(all).add(key));
    if (answer.kind === 'set' || answer.kind === 'taken') setUnclear((all) => new Set([...all].filter((other) => other !== key)));
  };

  /** A field of one line drops the line ends of what is pasted, and a key file without them is no key. */
  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    if (!/[\r\n]/.test(event.clipboardData.getData('text').trim())) return;
    event.preventDefault();
    setProblems((all) => ({ ...all, value: t('secrets.problems.value.lines') }));
  };

  const valueField = {
    ...UNKEPT,
    ...described(ids.value, problems.value, t('secrets.valueHint')),
    onChange: () => {
      if (problems.value !== undefined) solved('value');
    },
  };
  const hold = (element: HTMLInputElement | HTMLTextAreaElement | null) => {
    field.current = element;
  };

  return (
    <section aria-label={t('secrets.form')} className="surface flex max-w-[720px] flex-col gap-4 px-6 py-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <Choice
          id={ids.project}
          label={t('secrets.app')}
          problem={problems.project}
          options={apps.map((p) => ({ id: p.id, label: p.name }))}
          value={place.project}
          onChange={(project) => {
            setPicked({ project, env: '' });
            moved('project');
          }}
        />
        <Choice
          id={ids.env}
          label={t('secrets.env')}
          {...(app !== undefined && environments.length === 0 ? { hint: t('secrets.noEnv') } : {})}
          problem={problems.env}
          options={environments.map((e) => ({ id: e.name, label: e.name }))}
          value={place.env}
          onChange={(chosen) => {
            setPicked({ project: place.project, env: chosen });
            moved('env');
          }}
        />
      </div>
      <Field id={ids.name} label={t('secrets.name')} hint={t('secrets.nameHint')} problem={problems.name}>
        <input
          {...UNKEPT}
          {...described(ids.name, problems.name, t('secrets.nameHint'))}
          type="text"
          autoComplete="off"
          className={cn(FIELD, 'font-mono')}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            moved('name');
          }}
        />
      </Field>
      <Field
        id={ids.value}
        label={t('secrets.value')}
        hint={t('secrets.valueHint')}
        problem={problems.value}
        aside={
          <Segmented
            label={t('secrets.lines')}
            options={[
              { id: 'one', label: t('secrets.line.one') },
              { id: 'many', label: t('secrets.line.many') },
            ]}
            value={lines}
            onChange={(next) => {
              setLines(next);
              solved('value');
            }}
          />
        }
      >
        {lines === 'one' ? (
          <input key={`one-${round}`} ref={hold} {...valueField} type="password" autoComplete="new-password" onPaste={paste} className={FIELD} />
        ) : (
          <textarea key={`many-${round}`} ref={hold} {...valueField} autoComplete="off" rows={6} className={cn(FIELD, 'resize-y py-2.5 font-mono text-sm [-webkit-text-security:disc]')} />
        )}
      </Field>
      <Outcomes outcome={outcome} />
      {taken ? (
        <div className="flex flex-col items-start gap-3">
          <Field id={ids.version} label={t('secrets.taken.version')} problem={problems.version}>
            <input
              {...described(ids.version, problems.version)}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              className={FIELD}
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                solved('version');
              }}
            />
          </Field>
          <Button type="button" disabled={offline} onClick={() => void send(versionOf(typed), true)}>
            {t('secrets.taken.button')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="default" disabled={offline} aria-disabled={sending ? true : undefined} onClick={() => void send(known, false)}>
            {sending ? t('secrets.sending') : known === 0 ? t('secrets.set') : t('secrets.replace')}
          </Button>
          {known > 0 && !sending && <span className="text-[13px] text-muted-foreground">{t('secrets.replaces', known)}</span>}
        </div>
      )}
      {offline && <p className="m-0 text-[13px] text-muted-foreground">{t('secrets.offline')}</p>}
    </section>
  );
}

const SKELETON = <Bone className="h-[320px] max-w-[720px]" />;

export function Secrets({ entry, session }: { entry: NavEntry; session: Session }) {
  const projects = useProjects();
  const retry = useRetry();
  const list = projects.data?.items;
  const apps = list?.filter((p) => p.kind === 'app') ?? [];
  return (
    <Page title={entry.label} icon={entry.icon} lead={t('secrets.lead')}>
      {!allows(session, PERMISSION) ? (
        <Forbidden what={t('secrets.theSecrets')} />
      ) : list === undefined && projects.state === 'forbidden' ? (
        <Forbidden what={t('secrets.apps')} />
      ) : list === undefined && projects.state === 'error' && projects.error !== null ? (
        <ErrorState what={t('secrets.theApps')} plural error={projects.error} onRetry={() => retry('projects')} />
      ) : (
        <Loading loading={list === undefined} label={t('secrets.theApps')} skeleton={SKELETON}>
          <Degraded snapshot={projects} section="delivery" source={t('projects.sources.delivery')}>
            {apps.length === 0 ? (
              <Empty kind="unused" title={t('projects.emptyTitle')}>
                {t('secrets.noApps')}
              </Empty>
            ) : (
              <SecretForm apps={apps} />
            )}
          </Degraded>
        </Loading>
      )}
    </Page>
  );
}
