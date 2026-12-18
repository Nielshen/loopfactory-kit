/**
 * The fake login page: it stands in for Zitadel in a local run. The fake
 * `identity.login.begin` sends the browser here; the person picks a
 * scenario, an account of it and, if they like, faults; the page sends the
 * browser back to the app's `/auth/callback` with a code, as a provider
 * would.
 *
 * | Path | Does |
 * |---|---|
 * | `GET /authorize?state=<s>` | the form: scenario, faults, one button per account |
 * | `GET /authorize?state=<s>&account=<handle>[&scenario=<name>][&fault=<f>]` | issues a code and redirects to `<app>/auth/callback?code&state` |
 * | `GET /logout` | where the fake `identity.logout` sends the browser to end the provider's session |
 *
 * `?scenario=` and `?fault=` preselect the form, so a journey can sign in
 * in one request. Served over HTTPS with a self-signed certificate,
 * because the protocol allows only an `https` authorize URL; a browser
 * asks once to trust it, a test passes the certificate as its CA.
 *
 * Development and tests only.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SCENARIOS, type ScenarioName } from '../scenarios.ts';
import { type Faults, FAULT_KINDS, formatFaults, parseFaults } from './faults.ts';

/** A string only the fake carries: its presence in a build means the fake shipped. */
export const FAKE_MARK = 'lf-fake-capabilities';

/** An account the page offers: a fixture session of the scenario. */
export interface Account {
  /** The fixture handle, such as `fx-default-owner-0001`. */
  handle: string;
  /** Who it is, for the button: name and roles. */
  label: string;
}

export interface LoginPageHooks {
  /** The app's origin, where `/auth/callback` is. */
  appOrigin: string;
  /** Whether a sign-in with this state is waiting. */
  pending(state: string): boolean;
  /** The accounts of a scenario. */
  accounts(scenario: ScenarioName): Account[];
  /** A one-time code for the sign-in `state` as `account` in `scenario` with `faults`. */
  issueCode(state: string, scenario: ScenarioName, account: string, faults: Faults): string | undefined;
  /** The scenario preselected when the URL names none. */
  defaultScenario: ScenarioName;
}

export interface LoginPage {
  /** `https://host:port`. */
  origin: string;
  /** The certificate in PEM, to trust it in a test. */
  certificate: string;
  stop(): Promise<void>;
}

export interface Tls {
  cert: string;
  key: string;
}

/** A week; a certificate older than this is made again. */
const CERT_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

/**
 * A self-signed certificate for `127.0.0.1` and `localhost` in `dir`,
 * made with `openssl` once and kept, so a browser that trusted it once
 * keeps trusting it.
 */
export function ensureCertificate(dir: string): Tls {
  const cert = join(dir, 'login-page.crt');
  const key = join(dir, 'login-page.key');
  const fresh = existsSync(cert) && existsSync(key) && Date.now() - statSync(cert).mtimeMs < CERT_MAX_AGE_MS;
  if (!fresh) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Made under temporary names and renamed, so no reader sees a file
    // half written; two fakes starting at once in one directory may still
    // pair one's key with the other's certificate, which TLS then refuses.
    const tmp = `.${process.pid}-${crypto.randomUUID()}`;
    const made = Bun.spawnSync(
      [
        'openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
        '-keyout', `${key}${tmp}`, '-out', `${cert}${tmp}`, '-days', '30', '-subj', '/CN=localhost',
        '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (made.exitCode !== 0) throw new Error(`openssl could not make the login page's certificate: ${made.stderr.toString()}`);
    renameSync(`${key}${tmp}`, key);
    renameSync(`${cert}${tmp}`, cert);
  }
  return { cert: readFileSync(cert, 'utf8'), key: readFileSync(key, 'utf8') };
}

const escape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const isScenario = (value: string): value is ScenarioName => (SCENARIOS as readonly string[]).includes(value);

function page(title: string, body: string, nonce: string, appOrigin: string, status = 200): Response {
  const html = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${FAKE_MARK}">
<title>${escape(title)} · Test-Anmeldung</title>
<style nonce="${nonce}">
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 34rem; margin: 3rem auto; padding: 0 1rem; color: #1b1d21; }
  h1 { font-size: 1.4rem; } p.note { color: #555; } fieldset { border: 1px solid #ccc; border-radius: .5rem; margin: 1rem 0; }
  button { display: block; width: 100%; margin: .4rem 0; padding: .6rem; font: inherit; text-align: left; cursor: pointer; }
  label { display: block; margin: .5rem 0 .2rem; } input, select { font: inherit; padding: .3rem; width: 100%; box-sizing: border-box; }
  .error { color: #a01818; }
</style>
</head>
<body>
<main>
<h1>${escape(title)}</h1>
${body}
</main>
</body>
</html>
`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      // Chrome checks form-action on the redirect after a submit too.
      'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self' ${appOrigin}; frame-ancestors 'none'; base-uri 'none'`,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });
}

function form(hooks: LoginPageHooks, state: string, scenario: ScenarioName, faults: string, error?: string): string {
  const options = SCENARIOS.map((name) => `<option value="${name}"${name === scenario ? ' selected' : ''}>${name}</option>`).join('');
  const accounts = hooks
    .accounts(scenario)
    .map((a) => `<button type="submit" name="account" value="${escape(a.handle)}">${escape(a.label)}</button>`)
    .join('\n');
  return `<p class="note">Eine Testanmeldung der Fake-Capabilities, kein echter Login. Sie gilt für diese eine Sitzung.</p>
${error === undefined ? '' : `<p class="error" role="alert">${escape(error)}</p>`}
<form method="get" action="/authorize">
<input type="hidden" name="state" value="${escape(state)}">
<label for="scenario">Szenario</label>
<select id="scenario" name="scenario">${options}</select>
<label for="fault">Störungen (optional), z. B. insight:timeout</label>
<input id="fault" name="fault" value="${escape(faults)}" placeholder="&lt;capability oder op&gt;:&lt;${FAULT_KINDS.join('|')}&gt;" autocomplete="off">
<button type="submit">Szenario anzeigen</button>
<fieldset>
<legend>Anmelden als</legend>
${accounts}
</fieldset>
</form>`;
}

/** Starts the login page on `host:port` over HTTPS. */
export function startLoginPage(hooks: LoginPageHooks, options: { host: string; port: number; tls: Tls }): LoginPage {
  const server = Bun.serve({
    hostname: options.host,
    port: options.port,
    tls: options.tls,
    fetch(request) {
      const url = new URL(request.url);
      const nonce = crypto.randomUUID().replaceAll('-', '');
      if (request.method !== 'GET') return new Response('method not allowed', { status: 405, headers: { allow: 'GET' } });
      if (url.pathname === '/logout') {
        return page('Abgemeldet', `<p>Die Testsitzung ist beendet.</p><p><a href="${escape(hooks.appOrigin)}/">Zur Konsole</a></p>`, nonce, hooks.appOrigin);
      }
      if (url.pathname !== '/authorize') return new Response('not found', { status: 404 });

      const state = url.searchParams.get('state') ?? '';
      if (!hooks.pending(state)) {
        return page(
          'Anmeldung abgelaufen',
          `<p>Diese Anmeldung ist unbekannt oder abgelaufen.</p><p><a href="${escape(hooks.appOrigin)}/auth/login">Neu anmelden</a></p>`,
          nonce,
          hooks.appOrigin,
          400,
        );
      }
      const named = url.searchParams.get('scenario') ?? hooks.defaultScenario;
      const faultValues = url.searchParams.getAll('fault');
      const faultText = faultValues.join(',');
      if (!isScenario(named)) {
        return page('Test-Anmeldung', form(hooks, state, hooks.defaultScenario, faultText, `Unbekanntes Szenario ${named}`), nonce, hooks.appOrigin, 400);
      }
      let faults: Faults;
      try {
        faults = parseFaults(faultValues);
      } catch (error) {
        return page('Test-Anmeldung', form(hooks, state, named, faultText, error instanceof Error ? error.message : String(error)), nonce, hooks.appOrigin, 400);
      }
      const account = url.searchParams.get('account');
      if (account === null) return page('Test-Anmeldung', form(hooks, state, named, formatFaults(faults)), nonce, hooks.appOrigin);

      const code = hooks.issueCode(state, named, account, faults);
      if (code === undefined) {
        return page('Test-Anmeldung', form(hooks, state, named, formatFaults(faults), `Kein Konto ${account} in ${named}`), nonce, hooks.appOrigin, 400);
      }
      const back = new URL('/auth/callback', hooks.appOrigin);
      back.searchParams.set('code', code);
      back.searchParams.set('state', state);
      return new Response(null, { status: 303, headers: { location: back.href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    },
  });
  return {
    origin: `https://${options.host}:${server.port}`,
    certificate: options.tls.cert,
    stop: () => server.stop(true),
  };
}
