/**
 * The console's server: the auth routes (app.ts) and, once built, the
 * console itself from `dist/` with strict headers. In development Vite
 * serves the screens and forwards `/auth` here (vite.config.ts).
 *
 * Configuration comes only from the environment (`.env.example`); each
 * secret may instead name a file (`…_FILE`), as a mounted Kubernetes
 * Secret provides it. Nothing secret is ever logged.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { authApp, type AuthConfig } from './app';

export function configFrom(env: Record<string, string | undefined>, read: (path: string) => string): AuthConfig {
  const value = (name: string): string => {
    const direct = env[name];
    const file = env[`${name}_FILE`];
    const found = direct !== undefined && direct !== '' ? direct : file !== undefined && file !== '' ? read(file).trim() : '';
    if (found === '') throw new Error(`${name} (or ${name}_FILE) is unset`);
    return found;
  };
  const url = (name: string): string => {
    const raw = value(name);
    const parsed = new URL(raw);
    const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !local) throw new Error(`${name} must be https`);
    return parsed.origin;
  };
  return {
    origin: url('CONSOLE_ORIGIN'),
    issuer: url('ZITADEL_ISSUER'),
    clientId: value('ZITADEL_CLIENT_ID'),
    clientSecret: value('ZITADEL_CLIENT_SECRET'),
    loginToken: value('ZITADEL_LOGIN_TOKEN'),
    signupOrganization: env.ZITADEL_SIGNUP_ORG_ID === '' ? undefined : env.ZITADEL_SIGNUP_ORG_ID,
  };
}

/** Headers of the console's pages: no inline script, no framing, no foreign origins. */
export function pageHeaders(config: AuthConfig): Record<string, string> {
  return {
    'content-security-policy': [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      `form-action 'self' ${config.issuer}`,
      "object-src 'none'",
    ].join('; '),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    ...(config.origin.startsWith('https:') ? { 'strict-transport-security': 'max-age=31536000' } : {}),
  };
}

if (import.meta.main) {
  const config = configFrom(process.env, (path) => readFileSync(path, 'utf8'));
  const app = authApp(config);
  const dist = join(import.meta.dir, '..', 'dist');
  const headers = pageHeaders(config);
  const port = Number(process.env.PORT ?? '5174');
  Bun.serve({
    port,
    hostname: process.env.HOST ?? '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/auth/')) return app.handle(request);
      if (!existsSync(dist)) return new Response('Not found', { status: 404 });
      // The built console: a file if it exists, else the page (it routes /login itself).
      let decoded: string;
      try {
        decoded = decodeURIComponent(url.pathname);
      } catch {
        return new Response('Bad request', { status: 400, headers });
      }
      const path = normalize(join(dist, decoded));
      const file = path.startsWith(`${dist}${sep}`) ? Bun.file(path) : undefined;
      const body = file !== undefined && (await file.exists()) ? file : Bun.file(join(dist, 'index.html'));
      return new Response(body, { headers });
    },
  });
  console.log(`console server on http://${process.env.HOST ?? '127.0.0.1'}:${port}, Zitadel ${config.issuer}`);
}
