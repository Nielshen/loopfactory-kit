import { startPlatform } from '../scripts/platform.ts';

/**
 * Playwright's global setup: the platform's part (scripts/platform.ts), the
 * chat's stream and bucket and the fake capabilities with their login page,
 * on the nats-server that `wash dev` uses. With the fixtures' own times
 * (`clock: 'fixture'`): every page runs its clock from `FIXTURE_NOW`
 * (fixtures.ts), so what the screens show does not depend on the day.
 *
 * The login page takes a free port; the journeys read its origin from
 * `LOGIN_ORIGIN`, which the workers inherit. Given `LOGIN_ORIGIN`, a
 * platform that already runs is used as it is.
 */
export default async function setup(): Promise<(() => Promise<void>) | undefined> {
  if (process.env['LOGIN_ORIGIN'] !== undefined) return undefined;
  const platform = await startPlatform({
    nats: process.env['NATS_ADDRESS'] ?? '127.0.0.1:4222',
    appOrigin: process.env['APP_URL'] ?? 'http://127.0.0.1:8000',
    loginPort: 0,
    clock: 'fixture',
    onError: (line) => console.error(`journeys: nats-server answered ${line}`),
  });
  process.env['LOGIN_ORIGIN'] = platform.fake.loginOrigin;
  return () => platform.stop();
}
