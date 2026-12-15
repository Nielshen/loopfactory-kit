import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { BRAND } from '@/brand';
import { Icon } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/input';
import { LoginFailure, type LoginApi, type LoginError, type LoginOptions, type Step } from './contract';
import { browserWebAuthn, cancelled, type WebAuthn } from './webauthn';

/**
 * The login screens on Zitadel's Session API: sign-in with a password or a
 * passkey, TOTP as the second factor (and its setup where the policy forces
 * one), sign-up, password reset, and a passkey offer after sign-up. Zitadel
 * sends the browser to `/login?authRequest=…`; every step goes through the
 * console's server (`LoginApi`), which keeps the session.
 */
export interface LoginProps {
  readonly api: LoginApi;
  /** The page's query: `authRequest`, or `reset`, `user` and `code` from the reset email, or `failed`. */
  readonly params: URLSearchParams;
  readonly webauthn?: WebAuthn;
  /** Leaves the page, to Zitadel or to the console. */
  readonly go?: (url: string) => void;
}

type View =
  | { readonly kind: 'loading' }
  | { readonly kind: 'step'; readonly step: Step }
  | { readonly kind: 'register' }
  | { readonly kind: 'reset-request' }
  | { readonly kind: 'reset-sent' }
  | { readonly kind: 'reset-confirm'; readonly userId: string; readonly code: string }
  | { readonly kind: 'reset-done' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'expired' };

const MESSAGES: Readonly<Record<LoginError, string>> = {
  failed: 'Das hat nicht gepasst. Prüfe die Eingabe und versuche es noch einmal.',
  expired: 'Die Anmeldung ist abgelaufen.',
  'register-off': 'Hier legt ein Admin neue Konten an. Frag in deinem Team nach einer Einladung.',
  'password-policy': 'Das Passwort ist zu kurz oder zu einfach. Nimm mindestens 12 Zeichen, gern einen Satz.',
  'register-failed': 'Mit diesen Angaben lässt sich kein Konto anlegen. Ist die Adresse schon registriert?',
  'method-unsupported': 'Dieses Konto braucht eine Anmeldeart, die es hier noch nicht gibt. Wende dich an einen Admin.',
  'email-unverified': 'Bestätige zuerst deine E-Mail-Adresse über den Link in der Mail, dann melde dich wieder an.',
  invalid: 'Bitte prüfe die Eingabe.',
  unavailable: 'Die Anmeldung ist gerade nicht erreichbar. Versuch es gleich noch einmal.',
};

const SIGN_IN = '/auth/signin';

export function Login({ api, params, webauthn = browserWebAuthn, go = (url) => window.location.assign(url) }: LoginProps) {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [options, setOptions] = useState<LoginOptions | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const authRequest = params.get('authRequest');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const user = params.get('user');
    const code = params.get('code');
    if (params.get('reset') === '1' && user !== null && code !== null) return setView({ kind: 'reset-confirm', userId: user, code });
    if (params.get('failed') !== null) return setView({ kind: 'failed' });
    // Without an auth request the sign-in starts at Zitadel, which sends the browser back here with one.
    if (authRequest === null) return go(SIGN_IN);
    api.start(authRequest).then(
      (s) => {
        setOptions(s.options);
        setView(s.register ? { kind: 'register' } : { kind: 'step', step: s.step });
      },
      (e: unknown) => setView(e instanceof LoginFailure && e.reason !== 'expired' ? { kind: 'failed' } : { kind: 'expired' }),
    );
  }, [api, authRequest, go, params]);

  const show = (next: View) => {
    setError(undefined);
    setView(next);
  };

  /** Runs one call; a step moves on, a failure shows its message or ends the flow. */
  const run = async <T,>(call: () => Promise<T>, then: (value: T) => void) => {
    setBusy(true);
    setError(undefined);
    try {
      then(await call());
    } catch (e) {
      if (cancelled(e)) setError('Passkey abgebrochen. Versuch es noch einmal oder nimm einen anderen Weg.');
      else if (e instanceof LoginFailure && e.reason === 'expired') show({ kind: 'expired' });
      else setError(MESSAGES[e instanceof LoginFailure ? e.reason : 'unavailable']);
    } finally {
      setBusy(false);
    }
  };

  const onStep = (step: Step) => {
    if (step.kind === 'done') go(step.redirect);
    show({ kind: 'step', step });
  };

  const common = { busy, run, onStep, show, api, webauthn, options, go };
  return <Frame error={error}>{render(view, common, go)}</Frame>;
}

interface Common {
  readonly busy: boolean;
  readonly run: <T>(call: () => Promise<T>, then: (value: T) => void) => Promise<void>;
  readonly onStep: (step: Step) => void;
  readonly show: (view: View) => void;
  readonly api: LoginApi;
  readonly webauthn: WebAuthn;
  readonly options: LoginOptions | undefined;
  readonly go: (url: string) => void;
}

function render(view: View, c: Common, go: (url: string) => void): ReactNode {
  switch (view.kind) {
    case 'loading':
      return <Heading title="Anmelden" text="Einen Moment …" />;
    case 'step':
      return <StepView step={view.step} c={c} />;
    case 'register':
      return <Register c={c} />;
    case 'reset-request':
      return <ResetRequest c={c} />;
    case 'reset-sent':
      return (
        <Heading title="Schau in dein Postfach" text="Wenn es ein Konto mit diesem Namen gibt, ist ein Link zum Zurücksetzen unterwegs. Er gilt eine Stunde." />
      );
    case 'reset-confirm':
      return <ResetConfirm c={c} userId={view.userId} code={view.code} />;
    case 'reset-done':
      return (
        <>
          <Heading title="Passwort geändert" text="Melde dich jetzt mit dem neuen Passwort an." />
          <Button variant="default" className="w-full" onClick={() => go(SIGN_IN)}>
            Anmelden
          </Button>
        </>
      );
    case 'failed':
      return (
        <>
          <Heading title="Anmeldung fehlgeschlagen" text="Die Anmeldung ließ sich nicht abschließen. Starte sie noch einmal." />
          <Button variant="default" className="w-full" onClick={() => go(SIGN_IN)}>
            Erneut anmelden
          </Button>
        </>
      );
    case 'expired':
      return (
        <>
          <Heading title="Anmeldung abgelaufen" text="Sie hat zu lange gedauert oder wurde schon abgeschlossen." />
          <Button variant="default" className="w-full" onClick={() => go(SIGN_IN)}>
            Neu anmelden
          </Button>
        </>
      );
  }
}

function StepView({ step, c }: { step: Step; c: Common }): ReactNode {
  switch (step.kind) {
    case 'loginname':
      return <LoginName c={c} hint={step.loginHint} />;
    case 'password':
      return <Password c={c} loginName={step.loginName} passkey={step.passkey} />;
    case 'passkey':
      return <Passkey c={c} loginName={step.loginName} password={step.password} />;
    case 'totp':
      return <Totp c={c} />;
    case 'totp-setup':
      return <TotpSetup c={c} required={step.required} />;
    case 'passkey-setup':
      return <PasskeySetup c={c} />;
    case 'done':
      return <Heading title="Angemeldet" text="Weiter zur Konsole …" />;
    case 'registered':
      return (
        <>
          <Heading title="Konto angelegt" text={`Wir haben dir eine E-Mail an ${step.email} geschickt. Bestätige deine Adresse, dann melde dich an.`} />
          <Button variant="default" className="w-full" onClick={() => c.go(SIGN_IN)}>
            Anmelden
          </Button>
        </>
      );
  }
}

function LoginName({ c, hint }: { c: Common; hint: string | undefined }) {
  const [name, setName] = useState(hint ?? '');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void c.run(() => c.api.loginName(name), c.onStep);
  };
  return (
    <>
      <Heading title="Anmelden" text={`Willkommen bei ${BRAND.name}.`} />
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field id="login-name" label="E-Mail oder Benutzername" autoComplete="username webauthn" required value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <Button type="submit" variant="default" className="w-full" disabled={c.busy}>
          Weiter
        </Button>
      </form>
      <Links>
        {c.options?.passwordReset === true && <LinkButton onClick={() => c.show({ kind: 'reset-request' })}>Passwort vergessen?</LinkButton>}
        {c.options?.allowRegister === true && <LinkButton onClick={() => c.show({ kind: 'register' })}>Konto anlegen</LinkButton>}
      </Links>
    </>
  );
}

function Who({ loginName, c }: { loginName: string; c: Common }) {
  return (
    <div className="flex min-h-10 items-center gap-2 rounded-[10px] bg-muted px-3 text-sm">
      <span className="min-w-0 flex-1 truncate font-semibold">{loginName}</span>
      <LinkButton onClick={() => c.show({ kind: 'step', step: { kind: 'loginname', loginHint: loginName } })}>Ändern</LinkButton>
    </div>
  );
}

function Password({ c, loginName, passkey }: { c: Common; loginName: string; passkey: boolean }) {
  const [password, setPassword] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void c.run(() => c.api.password(password), c.onStep);
  };
  return (
    <>
      <Heading title="Passwort" />
      <Who loginName={loginName} c={c} />
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field id="password" label="Passwort" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
        <Button type="submit" variant="default" className="w-full" disabled={c.busy}>
          Anmelden
        </Button>
      </form>
      <Links>
        {passkey && <LinkButton onClick={() => c.show({ kind: 'step', step: { kind: 'passkey', loginName, password: true } })}>Mit Passkey anmelden</LinkButton>}
        {c.options?.passwordReset === true && <LinkButton onClick={() => c.show({ kind: 'reset-request' })}>Passwort vergessen?</LinkButton>}
      </Links>
    </>
  );
}

function Passkey({ c, loginName, password }: { c: Common; loginName: string; password: boolean }) {
  const signIn = () => void c.run(async () => c.api.passkey(await c.webauthn.get(await c.api.passkeyOptions())), c.onStep);
  return (
    <>
      <Heading title="Mit Passkey anmelden" text="Bestätige mit Fingerabdruck, Gesicht oder der PIN deines Geräts." />
      <Who loginName={loginName} c={c} />
      <Button variant="default" className="w-full" onClick={signIn} disabled={c.busy}>
        <Icon name="key" size={16} />
        Passkey verwenden
      </Button>
      {password && (
        <Links>
          <LinkButton onClick={() => c.show({ kind: 'step', step: { kind: 'password', loginName, passkey: true } })}>Stattdessen Passwort verwenden</LinkButton>
        </Links>
      )}
    </>
  );
}

function Totp({ c }: { c: Common }) {
  const [code, setCode] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void c.run(() => c.api.totp(code), c.onStep);
  };
  return (
    <>
      <Heading title="Bestätigungscode" text="Gib den Code aus deiner Authenticator-App ein." />
      <form onSubmit={submit} className="flex flex-col gap-4">
        <CodeField value={code} onChange={setCode} />
        <Button type="submit" variant="default" className="w-full" disabled={c.busy}>
          Bestätigen
        </Button>
      </form>
    </>
  );
}

function TotpSetup({ c, required }: { c: Common; required: boolean }) {
  const [setup, setSetup] = useState<{ uri: string; secret: string } | undefined>(undefined);
  const [code, setCode] = useState('');
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void c.run(() => c.api.totpSetup(), setSetup);
  }, [c]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void c.run(() => c.api.totpVerify(code), c.onStep);
  };
  return (
    <>
      <Heading
        title="Zweiten Faktor einrichten"
        text={
          required
            ? 'Dein Konto braucht einen zweiten Faktor. Füge den Schlüssel in deiner Authenticator-App hinzu und gib den Code ein.'
            : 'Füge den Schlüssel in deiner Authenticator-App hinzu und gib den Code ein.'
        }
      />
      {setup !== undefined && (
        <div className="flex flex-col gap-2 rounded-[10px] bg-muted p-3">
          <span className="text-xs font-semibold text-muted-foreground">Schlüssel</span>
          <code className="select-all break-all font-mono text-sm tracking-wider" aria-label="Schlüssel für die Authenticator-App">
            {setup.secret.replace(/(.{4})/g, '$1 ').trim()}
          </code>
          <a className="jump self-start" href={setup.uri}>
            In Authenticator-App öffnen
          </a>
        </div>
      )}
      <form onSubmit={submit} className="flex flex-col gap-4">
        <CodeField value={code} onChange={setCode} />
        <Button type="submit" variant="default" className="w-full" disabled={c.busy || setup === undefined}>
          Aktivieren
        </Button>
      </form>
    </>
  );
}

function PasskeySetup({ c }: { c: Common }) {
  const create = () => void c.run(async () => c.api.passkeySetup(await c.webauthn.create(await c.api.passkeySetupOptions())), c.onStep);
  return (
    <>
      <Heading title="Passkey einrichten?" text="Mit einem Passkey meldest du dich künftig ohne Passwort an, mit Fingerabdruck, Gesicht oder der PIN deines Geräts. Wir fragen nur dieses eine Mal." />
      <Button variant="default" className="w-full" onClick={create} disabled={c.busy}>
        <Icon name="key" size={16} />
        Passkey einrichten
      </Button>
      <Button variant="ghost" className="w-full" onClick={() => void c.run(() => c.api.skip(), c.onStep)} disabled={c.busy}>
        Später
      </Button>
    </>
  );
}

function Register({ c }: { c: Common }) {
  const [person, setPerson] = useState({ givenName: '', familyName: '', email: '', password: '' });
  const set = (key: keyof typeof person) => (e: { target: { value: string } }) => setPerson((p) => ({ ...p, [key]: e.target.value }));
  if (c.options?.allowRegister === false) {
    return (
      <>
        <Heading title="Konto anlegen" text={MESSAGES['register-off']} />
        <Links>
          <LinkButton onClick={() => c.show({ kind: 'step', step: { kind: 'loginname' } })}>Zur Anmeldung</LinkButton>
        </Links>
      </>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void c.run(() => c.api.register(person), c.onStep);
  };
  return (
    <>
      <Heading title="Konto anlegen" />
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3 max-[380px]:grid-cols-1">
          <Field id="given-name" label="Vorname" autoComplete="given-name" required value={person.givenName} onChange={set('givenName')} autoFocus />
          <Field id="family-name" label="Nachname" autoComplete="family-name" required value={person.familyName} onChange={set('familyName')} />
        </div>
        <Field id="email" label="E-Mail" type="email" autoComplete="email" required value={person.email} onChange={set('email')} />
        <Field
          id="new-password"
          label="Passwort"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          hint="Mindestens 12 Zeichen."
          value={person.password}
          onChange={set('password')}
        />
        <Button type="submit" variant="default" className="w-full" disabled={c.busy}>
          Konto anlegen
        </Button>
      </form>
      <Links>
        <LinkButton onClick={() => c.show({ kind: 'step', step: { kind: 'loginname' } })}>Ich habe schon ein Konto</LinkButton>
      </Links>
    </>
  );
}

function ResetRequest({ c }: { c: Common }) {
  const [name, setName] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void c.run(
      () => c.api.requestReset(name),
      () => c.show({ kind: 'reset-sent' }),
    );
  };
  return (
    <>
      <Heading title="Passwort zurücksetzen" text="Wir schicken dir einen Link an die E-Mail-Adresse deines Kontos." />
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field id="reset-name" label="E-Mail oder Benutzername" autoComplete="username" required value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <Button type="submit" variant="default" className="w-full" disabled={c.busy}>
          Link senden
        </Button>
      </form>
      <Links>
        <LinkButton onClick={() => c.show({ kind: 'step', step: { kind: 'loginname' } })}>Zur Anmeldung</LinkButton>
      </Links>
    </>
  );
}

function ResetConfirm({ c, userId, code }: { c: Common; userId: string; code: string }) {
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const mismatch = repeat !== '' && repeat !== password;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (password !== repeat) return;
    void c.run(
      () => c.api.confirmReset(userId, code, password),
      () => c.show({ kind: 'reset-done' }),
    );
  };
  return (
    <>
      <Heading title="Neues Passwort" />
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field
          id="reset-password"
          label="Neues Passwort"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          hint="Mindestens 12 Zeichen."
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
        />
        <Field
          id="reset-repeat"
          label="Wiederholen"
          type="password"
          autoComplete="new-password"
          required
          aria-invalid={mismatch}
          {...(mismatch ? { hint: 'Die beiden Passwörter sind verschieden.' } : {})}
          value={repeat}
          onChange={(e) => setRepeat(e.target.value)}
        />
        <Button type="submit" variant="default" className="w-full" disabled={c.busy || mismatch}>
          Passwort setzen
        </Button>
      </form>
    </>
  );
}

function CodeField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field
      id="code"
      label="Code"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]{6,8}"
      maxLength={8}
      required
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
      autoFocus
      className="[&_input]:font-mono [&_input]:text-lg [&_input]:tracking-[0.3em]"
    />
  );
}

/** The page around every screen: the brand, one card, the error line. */
function Frame({ error, children }: { error: string | undefined; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 px-4 py-10">
      <header className="inline-flex items-center gap-2.5">
        <span className="flex size-[34px] items-center justify-center rounded-[11px] bg-primary text-primary-foreground">
          <Icon name={BRAND.mark} size={20} strokeWidth={2.4} />
        </span>
        <span className="text-lg font-[650] tracking-tight">{BRAND.name}</span>
      </header>
      <main className="w-full max-w-[400px]">
        <Card className="flex flex-col gap-5 p-7 max-sm:p-5">
          {children}
          <div role="alert" aria-live="assertive" className={error === undefined ? 'sr-only' : 'rounded-[10px] bg-bad-soft px-3 py-2.5 text-sm text-bad'}>
            {error}
          </div>
        </Card>
      </main>
    </div>
  );
}

function Heading({ title, text }: { title: string; text?: string }) {
  return (
    <header className="flex flex-col gap-1.5">
      <h1 className="m-0 text-[22px] font-[650] leading-tight tracking-tight">{title}</h1>
      {text !== undefined && <p className="m-0 text-sm text-muted-foreground">{text}</p>}
    </header>
  );
}

function Links({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap justify-between gap-2 empty:hidden">{children}</div>;
}

function LinkButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="jump px-1">
      {children}
    </button>
  );
}
