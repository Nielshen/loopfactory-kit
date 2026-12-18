/**
 * The platform's part for a local run of the component under `wash dev`,
 * against a local `nats-server -js`: the `notes` bucket the app names in
 * app.toml, and the app `greeter` answering on `greeter.greet`. Used by
 * test/smoke.ts and scripts/verify.ts.
 */

/**
 * Just enough of the NATS text protocol: CONNECT, SUB, PUB, MSG, PING.
 * It buffers bytes, since MSG gives its payload size in bytes.
 */
export class MiniNats {
  private buffer: Buffer = Buffer.alloc(0);
  private nextSid = 1;
  private handlers = new Map<string, (subject: string, replyTo: string | undefined, body: string) => void>();
  private socket!: Awaited<ReturnType<typeof Bun.connect>>;

  /** `onError` gets a `-ERR` line; by default the process exits with 1. */
  constructor(private readonly onError: (line: string) => void = exitOnError) {}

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
        this.buffer = this.buffer.subarray(end + 2);
        this.onError(line);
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

function exitOnError(line: string): void {
  console.error(`FAIL nats-server answered ${line}`);
  process.exit(1);
}

/** Connects once nats-server listens; it may still be starting. */
async function connectNats(host: string, port: number, onError: (line: string) => void): Promise<MiniNats> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const nats = new MiniNats(onError);
    try {
      await nats.connect(host, port);
      return nats;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await Bun.sleep(250);
    }
  }
}

/**
 * Plays the platform and the app `greeter` on the nats-server at
 * `address` (host:port) until the returned connection is closed.
 * `onError` gets a `-ERR` from nats-server; by default the process exits.
 */
export async function playPlatform(address: string, onError: (line: string) => void = exitOnError): Promise<MiniNats> {
  const [host = '127.0.0.1', port = '4222'] = address.split(':');
  const nats = await connectNats(host, Number(port), onError);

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
  return nats;
}

/** Waits until the app at `appUrl` answers `GET /api/hello`. */
export async function waitForApp(appUrl: string, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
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
