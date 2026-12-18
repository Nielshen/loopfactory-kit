/**
 * The platform's part of a local run, against a local `nats-server -js`:
 * the chat's stream and bucket that `app.toml` names (the platform creates
 * them in the tenant's account), and the fake capabilities with their
 * login page in place of Zitadel. Used by `bun run dev`, `bun run verify`
 * and test/smoke.ts.
 *
 * Development and tests only: nothing here is part of the component or
 * the web build.
 */
import { join } from 'node:path';
import {
  connectNats,
  ensureBucket,
  ensureStream,
  type FakeCapabilities,
  type FakeOptions,
  startFakeCapabilities,
} from '@loopfactory/console-protocol/fake';
import { parseAppManifest } from '@loopfactory/manifest';

export const root = join(import.meta.dir, '..');

/** The stream's subjects: `chat.<org>.<channel>.msg` (src/chat/mod.rs). */
const streamSubjects = (stream: string) => [`${stream}.*.*.msg`];

/** The streams and buckets `app.toml` names under `[capabilities]`. */
export async function chatStore(): Promise<{ streams: string[]; buckets: string[] }> {
  const parsed = parseAppManifest(await Bun.file(join(root, 'app.toml')).text());
  if ('errors' in parsed) throw new Error(`app.toml: ${parsed.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`);
  const { keyvalue, messaging } = parsed.manifest.capabilities ?? {};
  return {
    streams: typeof messaging === 'object' ? messaging.streams : [],
    buckets: typeof keyvalue === 'object' ? keyvalue.buckets : [],
  };
}

export interface LocalPlatform {
  fake: FakeCapabilities;
  stop(): Promise<void>;
}

/**
 * Creates the stream and the bucket, then starts the fake capabilities.
 * `onError` gets a `-ERR` from nats-server.
 */
export async function startPlatform(
  options: Omit<FakeOptions, 'tlsDir'> & { onError?: (line: string) => void },
): Promise<LocalPlatform> {
  const onError = options.onError ?? ((line: string) => console.error(`platform: nats-server answered ${line}`));
  const admin = await connectNats(options.nats, 'portal-platform', onError);
  try {
    const { streams, buckets } = await chatStore();
    for (const stream of streams) await ensureStream(admin, stream, streamSubjects(stream));
    for (const bucket of buckets) await ensureBucket(admin, bucket);
  } finally {
    admin.close();
  }
  // Kept under target/, so a browser that trusted the certificate once
  // keeps trusting it, and `cargo clean` removes it.
  const fake = await startFakeCapabilities({ ...options, onError, tlsDir: join(root, 'target', 'lf-fake') });
  await fake.ready();
  return { fake, stop: () => fake.stop() };
}
