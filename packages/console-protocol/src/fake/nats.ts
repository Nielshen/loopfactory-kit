/**
 * Just enough of the NATS client protocol for the fake capabilities and
 * the local platform part of a dev run: CONNECT, SUB, PUB and HPUB, MSG
 * and HMSG, PING. Headers are read and written, since the capability
 * protocol carries the session in `Lf-Session`. No dependency: the curated
 * npm list has no NATS client, and the fake must not need one.
 *
 * Development and tests only; never imported by a browser entry.
 */

/** A message as a subscriber gets it. */
export interface NatsMessage {
  subject: string;
  replyTo: string | undefined;
  /** Header names as sent; an empty map without headers. */
  headers: Map<string, string>;
  /** The status of the header line, such as 503 for "no responders". */
  status: number | undefined;
  body: Uint8Array;
}

export type Handler = (message: NatsMessage) => void;

/** The first line of a NATS header block: `NATS/1.0` or `NATS/1.0 503`. */
const HEADER_LINE = 'NATS/1.0';

/** Header block: `NATS/1.0[ <status>]\r\nName: value\r\n…\r\n\r\n`. */
export function encodeHeaders(headers: ReadonlyMap<string, string> | Record<string, string>, status?: number): string {
  const entries = headers instanceof Map ? [...headers] : Object.entries(headers);
  let block = status === undefined ? `${HEADER_LINE}\r\n` : `${HEADER_LINE} ${status}\r\n`;
  for (const [name, value] of entries) {
    if (/[\r\n:]/.test(name) || /[\r\n]/.test(value)) throw new Error(`invalid header ${JSON.stringify(name)}`);
    block += `${name}: ${value}\r\n`;
  }
  return `${block}\r\n`;
}

/** The status code of a header block's first line, if it has one. */
export function headerStatus(block: string): number | undefined {
  const code = /^NATS\/1\.0 (\d{3})/.exec(block)?.[1];
  return code === undefined ? undefined : Number(code);
}

/** The headers of a block; a status line's code is left out. */
export function decodeHeaders(block: string): Map<string, string> {
  const headers = new Map<string, string>();
  const lines = block.split('\r\n');
  for (const line of lines.slice(1)) {
    if (line === '') continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    headers.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return headers;
}

/** The value of header `name`, matched without regard to case, as NATS clients do. */
export function header(headers: ReadonlyMap<string, string>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of headers) if (key.toLowerCase() === wanted) return value;
  return undefined;
}

/**
 * Bytes waiting for the socket. Bun's `socket.write` sends what fits and
 * drops the rest, answering how much it took; whatever it did not take
 * stays here, in order, until the socket drains.
 */
export class Outbox {
  private readonly pending: Buffer[] = [];

  /** `write` sends what it can and answers how many bytes it took (negative when closed). */
  constructor(private readonly write: (data: Buffer) => number) {}

  send(data: string | Uint8Array): void {
    this.pending.push(typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data));
    if (this.pending.length === 1) this.flush();
  }

  /** Sends what waits, as far as the socket takes it; call it when the socket drains. */
  flush(): void {
    while (this.pending.length > 0) {
      const head = this.pending[0] as Buffer;
      const taken = Math.max(0, this.write(head));
      if (taken < head.length) {
        this.pending[0] = head.subarray(taken);
        return;
      }
      this.pending.shift();
    }
  }

  /** Bytes not yet taken by the socket. */
  get waiting(): number {
    return this.pending.reduce((sum, b) => sum + b.length, 0);
  }
}

export class NatsConnection {
  private buffer: Buffer = Buffer.alloc(0);
  private nextSid = 1;
  private readonly handlers = new Map<string, Handler>();
  private socket: Awaited<ReturnType<typeof Bun.connect>> | undefined;
  private outbox: Outbox | undefined;
  private closed = false;
  /** Waiting for a PONG, oldest first; the first is the CONNECT's own PING. */
  private readonly pongs: Array<() => void> = [() => undefined];

  /** `onError` gets a `-ERR` line from the server. */
  constructor(private readonly onError: (line: string) => void) {}

  /** Connects and waits for the server's INFO, at most `timeoutMs`. */
  async connect(host: string, port: number, name: string, timeoutMs = 10_000): Promise<void> {
    let ready!: () => void;
    const connected = new Promise<void>((resolve) => (ready = resolve));
    const socket = await Bun.connect({
      hostname: host,
      port,
      socket: {
        data: (_socket, chunk) => {
          this.buffer = Buffer.concat([this.buffer, chunk]);
          this.drain(ready);
        },
        drain: () => this.outbox?.flush(),
        close: () => {
          if (!this.closed) this.onError('-ERR connection closed by the server');
        },
      },
    });
    this.socket = socket;
    this.outbox = new Outbox((data) => socket.write(data));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no INFO from ${host}:${port} within ${timeoutMs} ms`)), timeoutMs);
    });
    try {
      await Promise.race([connected, late]);
    } catch (error) {
      this.close();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    const options = { verbose: false, pedantic: false, headers: true, no_responders: true, name, lang: 'bun', version: '0' };
    this.write(`CONNECT ${JSON.stringify(options)}\r\nPING\r\n`);
  }

  private write(data: string | Uint8Array): void {
    if (this.outbox === undefined) throw new Error('not connected');
    this.outbox.send(data);
  }

  private drain(ready: () => void): void {
    for (;;) {
      const end = this.buffer.indexOf('\r\n');
      if (end < 0) return;
      const line = this.buffer.toString('utf8', 0, end);
      if (line.startsWith('MSG ') || line.startsWith('HMSG ')) {
        const parts = line.split(' ');
        const withHeaders = parts[0] === 'HMSG';
        const total = Number(parts[parts.length - 1]);
        const headerBytes = withHeaders ? Number(parts[parts.length - 2]) : 0;
        if (this.buffer.length < end + 2 + total + 2) return;
        const start = end + 2;
        const block = withHeaders ? this.buffer.toString('utf8', start, start + headerBytes) : '';
        const body = new Uint8Array(this.buffer.subarray(start + headerBytes, start + total));
        this.buffer = this.buffer.subarray(start + total + 2);
        // MSG <subject> <sid> [reply] <size>; HMSG <subject> <sid> [reply] <hdr> <total>
        const fixed = withHeaders ? 5 : 4;
        const [, subject = '', sid = ''] = parts;
        const replyTo = parts.length === fixed + 1 ? parts[3] : undefined;
        this.handlers.get(sid)?.({ subject, replyTo, headers: withHeaders ? decodeHeaders(block) : new Map(), status: headerStatus(block), body });
        continue;
      }
      this.buffer = this.buffer.subarray(end + 2);
      if (line.startsWith('INFO ')) ready();
      else if (line === 'PING') this.write('PONG\r\n');
      else if (line === 'PONG') this.pongs.shift()?.();
      // Thrown in the socket callback, it would reach no awaiting code.
      else if (line.startsWith('-ERR')) this.onError(line);
    }
  }

  /** Subscribes; the subscription lasts as long as the connection. */
  subscribe(subject: string, handler: Handler, queue?: string): string {
    const sid = String(this.nextSid++);
    this.handlers.set(sid, handler);
    this.write(`SUB ${subject}${queue === undefined ? '' : ` ${queue}`} ${sid}\r\n`);
    return sid;
  }

  unsubscribe(sid: string): void {
    this.handlers.delete(sid);
    this.write(`UNSUB ${sid}\r\n`);
  }

  /** PUB, or HPUB with headers or a status line (such as 503 for no responders). */
  publish(subject: string, body: string | Uint8Array, options: { replyTo?: string; headers?: Record<string, string>; status?: number } = {}): void {
    const payload = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
    const reply = options.replyTo === undefined ? '' : ` ${options.replyTo}`;
    if (options.headers === undefined && options.status === undefined) {
      this.write(Buffer.concat([Buffer.from(`PUB ${subject}${reply} ${payload.length}\r\n`), payload, Buffer.from('\r\n')]));
      return;
    }
    const block = Buffer.from(encodeHeaders(options.headers ?? {}, options.status), 'utf8');
    const head = `HPUB ${subject}${reply} ${block.length} ${block.length + payload.length}\r\n`;
    this.write(Buffer.concat([Buffer.from(head), block, payload, Buffer.from('\r\n')]));
  }

  /** One request and its reply; rejects after `timeoutMs`. */
  request(subject: string, body: string, options: { timeoutMs?: number; headers?: Record<string, string> } = {}): Promise<NatsMessage> {
    const inbox = `_INBOX.fake.${crypto.randomUUID()}`;
    return new Promise((resolve, reject) => {
      const sid = this.subscribe(inbox, (message) => {
        clearTimeout(timer);
        this.unsubscribe(sid);
        resolve(message);
      });
      const timer = setTimeout(() => {
        this.unsubscribe(sid);
        reject(new Error(`no reply on ${subject}`));
      }, options.timeoutMs ?? 5000);
      this.publish(subject, body, { replyTo: inbox, ...(options.headers === undefined ? {} : { headers: options.headers }) });
    });
  }

  /** Waits until the server has handled everything sent so far: a PING and its PONG. */
  flush(timeoutMs = 5000): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('flush timed out')), timeoutMs);
      this.pongs.push(() => {
        clearTimeout(timer);
        resolve();
      });
      this.write('PING\r\n');
    });
  }

  close(): void {
    this.closed = true;
    this.socket?.end();
  }
}

/** Connects once nats-server listens at `address` (`host:port`); it may still be starting. */
export async function connectNats(address: string, name: string, onError: (line: string) => void, timeoutMs = 30_000): Promise<NatsConnection> {
  const [host = '127.0.0.1', port = '4222'] = address.split(':');
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const nats = new NatsConnection(onError);
    try {
      await nats.connect(host, Number(port), name, Math.max(1000, deadline - Date.now()));
      return nats;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await Bun.sleep(250);
    }
  }
}

interface JsError {
  error?: { code?: number; err_code?: number; description?: string };
}

/** 10058: a stream of that name exists already, from an earlier run. */
const STREAM_EXISTS = 10058;

async function createStream(nats: NatsConnection, config: Record<string, unknown> & { name: string }): Promise<void> {
  const answer = await nats.request(`$JS.API.STREAM.CREATE.${config.name}`, JSON.stringify(config));
  const reply = JSON.parse(Buffer.from(answer.body).toString('utf8')) as JsError;
  if (reply.error !== undefined && reply.error.err_code !== STREAM_EXISTS) {
    throw new Error(`stream ${config.name}: ${reply.error.description ?? JSON.stringify(reply.error)}`);
  }
}

/**
 * A JetStream stream as the platform creates one for an app: file storage,
 * direct gets allowed, and a duplicate window for message ids.
 */
export function ensureStream(nats: NatsConnection, name: string, subjects: string[], duplicateWindowMs = 120_000): Promise<void> {
  return createStream(nats, {
    name,
    subjects,
    storage: 'file',
    retention: 'limits',
    discard: 'old',
    num_replicas: 1,
    allow_direct: true,
    duplicate_window: duplicateWindowMs * 1_000_000,
  });
}

/** A key-value bucket, as `nats kv add <name>` creates one: one revision per key. */
export function ensureBucket(nats: NatsConnection, name: string): Promise<void> {
  return createStream(nats, {
    name: `KV_${name}`,
    subjects: [`$KV.${name}.>`],
    storage: 'file',
    retention: 'limits',
    discard: 'new',
    max_msgs_per_subject: 1,
    num_replicas: 1,
    allow_rollup_hdrs: true,
    deny_delete: true,
    allow_direct: true,
  });
}
