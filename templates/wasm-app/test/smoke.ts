/**
 * End-to-end smoke test of the built component under `wash dev`, against a
 * local `nats-server -js`. No cluster. Run it through `test/smoke.sh`, which
 * starts both; or by hand once they run:
 *
 *   bun test/smoke.ts [app-url] [nats-host:port]
 *
 * It plays the platform's part: creates the `notes` bucket the app names in
 * app.toml, and answers `greeter.greet` as the app `greeter` would.
 */

const appUrl = process.argv[2] ?? 'http://127.0.0.1:8000';
const [natsHost = '127.0.0.1', natsPort = '4222'] = (process.argv[3] ?? '127.0.0.1:4222').split(':');

/**
 * Just enough of the NATS text protocol: CONNECT, SUB, PUB, MSG, PING.
 * It buffers bytes, since MSG gives its payload size in bytes.
 */
class MiniNats {
  private buffer: Buffer = Buffer.alloc(0);
  private nextSid = 1;
  private handlers = new Map<string, (subject: string, replyTo: string | undefined, body: string) => void>();
  private socket!: Awaited<ReturnType<typeof Bun.connect>>;

  async connect(host: string, port: number): Promise<void> {
    let ready!: () => void;
    const connected = new Promise<void>((resolve) => (ready = resolve));
    this.socket = await Bun.connect({
      hostname: host,
      port,
      socket: {
        data: (_socket, chunk) => {
          this.buffer = Buffer.concat([this.buffer, chunk]);
          this.drain(ready);
        },
      },
    });
    await connected;
    this.socket.write(`CONNECT {"verbose":false,"pedantic":false,"headers":false,"name":"smoke"}\r\nPING\r\n`);
  }

  private drain(ready: () => void): void {
    for (;;) {
      const end = this.buffer.indexOf('\r\n');
      if (end < 0) return;
      const line = this.buffer.toString('utf8', 0, end);
      if (line.startsWith('INFO ')) {
        this.buffer = this.buffer.subarray(end + 2);
        ready();
      } else if (line === 'PING') {
        this.buffer = this.buffer.subarray(end + 2);
        this.socket.write('PONG\r\n');
      } else if (line.startsWith('MSG ')) {
        const parts = line.split(' ');
        const size = Number(parts[parts.length - 1]);
        if (this.buffer.length < end + 2 + size + 2) return;
        const body = this.buffer.toString('utf8', end + 2, end + 2 + size);
        this.buffer = this.buffer.subarray(end + 2 + size + 2);
        const [, subject = '', sid = '', maybeReply] = parts;
        const replyTo = parts.length === 5 ? maybeReply : undefined;
        this.handlers.get(sid)?.(subject, replyTo, body);
      } else if (line.startsWith('-ERR')) {
        // Thrown here, in the socket callback, it would reach no awaiting
        // code and the test would fail later on a timeout instead.
        console.error(`FAIL nats-server answered ${line}`);
        process.exit(1);
      } else {
        this.buffer = this.buffer.subarray(end + 2);
      }
    }
  }

  subscribe(subject: string, handler: (subject: string, replyTo: string | undefined, body: string) => void): void {
    const sid = String(this.nextSid++);
    this.handlers.set(sid, handler);
    this.socket.write(`SUB ${subject} ${sid}\r\n`);
  }

  publish(subject: string, body: string, replyTo?: string): void {
    const size = Buffer.byteLength(body);
    this.socket.write(`PUB ${subject}${replyTo ? ` ${replyTo}` : ''} ${size}\r\n${body}\r\n`);
  }

  request(subject: string, body: string, timeoutMs = 2000): Promise<string> {
    const inbox = `_INBOX.smoke.${crypto.randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no reply on ${subject}`)), timeoutMs);
      this.subscribe(inbox, (_s, _r, reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      this.publish(subject, body, inbox);
    });
  }

  close(): void {
    this.socket.end();
  }
}

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${detail}`}`);
  if (!ok) failures++;
}

async function waitForApp(): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${appUrl}/api/hello`);
      if (res.status === 200) return;
    } catch {
      // not up yet
    }
    await Bun.sleep(500);
  }
  throw new Error(`the app at ${appUrl} did not come up`);
}

/** Connects once nats-server listens; it may still be starting. */
async function connectNats(): Promise<MiniNats> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const nats = new MiniNats();
    try {
      await nats.connect(natsHost, Number(natsPort));
      return nats;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await Bun.sleep(250);
    }
  }
}

const nats = await connectNats();

// The platform creates the buckets an app names; here we do.
const created = JSON.parse(
  await nats.request(
    '$JS.API.STREAM.CREATE.KV_notes',
    JSON.stringify({
      name: 'KV_notes',
      subjects: ['$KV.notes.>'],
      max_msgs_per_subject: 1,
      discard: 'new',
      allow_rollup_hdrs: true,
      deny_delete: true,
      allow_direct: true,
      num_replicas: 1,
      storage: 'memory',
    }),
  ),
) as { error?: { err_code?: number; description?: string } };
// 10058: the stream exists already, from an earlier run.
if (created.error && created.error.err_code !== 10058) throw new Error(`bucket: ${created.error.description}`);

// The app `greeter`, answering on its subject.
nats.subscribe('greeter.greet', (_subject, replyTo, body) => {
  const { name } = JSON.parse(body) as { name: string };
  if (replyTo) nats.publish(replyTo, JSON.stringify({ greeting: `Hi ${name}` }));
});

await waitForApp();

const index = await fetch(`${appUrl}/`);
const html = await index.text();
check('GET / serves the frontend', index.status === 200 && html.includes('<div id="root">'), `${index.status}`);
check('GET / has a CSP', (index.headers.get('content-security-policy') ?? '').includes("default-src 'self'"));

const script = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
const asset = script ? await fetch(`${appUrl}${script}`) : undefined;
check(
  'the hashed script is served immutable',
  asset?.status === 200 && (asset.headers.get('cache-control') ?? '').includes('immutable'),
  `${asset?.status}`,
);

const route = await fetch(`${appUrl}/some/app/route`);
check('an app route gets index.html', route.status === 200 && (await route.text()).includes('<div id="root">'));

const hello = (await (await fetch(`${appUrl}/api/hello`)).json()) as { message?: string };
check('GET /api/hello reads wasi:config', hello.message === 'Hello from wash dev, world', JSON.stringify(hello));

const id = `smoke-${Date.now()}`;
const put = await fetch(`${appUrl}/api/notes/${id}`, { method: 'PUT', body: JSON.stringify({ text: 'from the smoke test' }) });
check('PUT a note into KV', put.status === 200, `${put.status} ${await put.text()}`);
const got = await fetch(`${appUrl}/api/notes/${id}`);
const note = (await got.json()) as { text?: string };
check('GET the note back from KV', got.status === 200 && note.text === 'from the smoke test', JSON.stringify(note));
const once = `smoke-once-${Date.now()}`;
const create = () =>
  fetch(`${appUrl}/api/notes/${once}`, { method: 'POST', body: JSON.stringify({ text: 'created once' }) });
const first = await create();
check('POST a new note creates it in KV', first.status === 201, `${first.status} ${await first.text()}`);
const again = await create();
check('POST the same note again is 409', again.status === 409, `${again.status} ${await again.text()}`);
const missing = await fetch(`${appUrl}/api/notes/not-there-${Date.now()}`);
check('a missing note is 404', missing.status === 404, `${missing.status}`);

const greet = await fetch(`${appUrl}/api/greet`, { method: 'POST', body: JSON.stringify({ name: 'Ada' }) });
const greeting = (await greet.json()) as { reply?: { greeting?: string } };
check('POST /api/greet does NATS request/reply', greeting.reply?.greeting === 'Hi Ada', JSON.stringify(greeting));
const wide = await fetch(`${appUrl}/api/greet`, { method: 'POST', body: JSON.stringify({ name: 'Zoë 🙂' }) });
const wideGreeting = (await wide.json()) as { reply?: { greeting?: string } };
check('a non-ASCII name survives the NATS round trip', wideGreeting.reply?.greeting === 'Hi Zoë 🙂', JSON.stringify(wideGreeting));

const big = await fetch(`${appUrl}/api/notes/big`, { method: 'PUT', body: 'x'.repeat(70 * 1024) });
check('an oversized body is refused', big.status === 413, `${big.status}`);
const chunk = new TextEncoder().encode('x'.repeat(10 * 1024));
const stream = new ReadableStream<Uint8Array>({
  start(controller) {
    for (let i = 0; i < 7; i++) controller.enqueue(chunk);
    controller.close();
  },
});
const chunked = await fetch(`${appUrl}/api/notes/big`, { method: 'PUT', body: stream });
check('an oversized body without a length is refused', chunked.status === 413, `${chunked.status}`);

nats.close();
if (failures > 0) {
  console.error(`${failures} smoke check(s) failed`);
  process.exit(1);
}
console.log('smoke: all checks passed');
