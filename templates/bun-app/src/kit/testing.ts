/**
 * Postgres for tests and `bun run dev`, without Docker: PGlite (Postgres
 * compiled to WebAssembly) behind a socket that speaks Postgres's protocol,
 * so the app runs its real client against it. Never part of the image.
 *
 * PGlite is one session. A transaction therefore holds the whole database
 * until it ends; other connections wait, as they would for a lock. It also
 * hangs for good once `transaction_timeout` runs out, so here that limit is
 * only noted and never ends anything.
 */
import { createServer, type AddressInfo, type Socket } from "node:net";
import { TLSSocket } from "node:tls";
import { PGlite } from "@electric-sql/pglite";

/**
 * The time limit for a hook or a test that starts a database, as its last
 * argument: `beforeAll(async () => { ... }, START_MS)`. A start takes a second
 * or two, on a busy machine more than the 5 seconds `bun test` allows. Tests
 * that only use the database keep those 5 seconds.
 */
export const START_MS = 30_000;

const SSL_REQUEST = 80877103;
const CANCEL_REQUEST = 80877102;
const FLUSH = 0x48;
const READY_IDLE = Buffer.from([0x5a, 0, 0, 0, 5, 0x49]);

export interface TestPostgres {
  /** For `DATABASE_URL`. */
  readonly url: string;
  readonly port: number;
  /** The database itself, to look at what the app wrote. */
  readonly pglite: PGlite;
  /** The password the server asks for, or several it takes; none by default. */
  password: string | readonly string[] | undefined;
  /** The bytes of the answer to a wrong password; Postgres's own by default. */
  refusal: Buffer;
  /** Milliseconds before that answer, or a function asked for each; none by default. */
  refusalMs: number | (() => number);
  /** Milliseconds before a password that is right is accepted, asked for each sign-in; none by default. */
  acceptMs: (() => number) | undefined;
  /** Sign-ins refused for a wrong password; set it to 0 to count anew. */
  refused: number;
  /** While true the server reads and never answers. */
  silent: boolean;
  /** Runs before each request, with its text: wait to delay it, `cut()` to lose the connection there. */
  before: ((request: string) => unknown) | undefined;
  /** Connections accepted so far. */
  readonly accepted: number;
  /** Connections open now. */
  readonly open: number;
  /** Cuts every open connection, as a restart of the pooler does, or only those that never asked anything. */
  cut(which?: "unused"): void;
  close(): Promise<void>;
}

export interface TestPostgresOptions {
  /** PEM texts: the server then speaks TLS only. */
  readonly tls?: { readonly cert: string; readonly key: string };
  readonly port?: number;
}

const int32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32BE(value);
  return bytes;
};
const message = (type: string, ...body: Buffer[]) => {
  const data = Buffer.concat(body);
  return Buffer.concat([Buffer.from(type), int32(data.length + 4), data]);
};
const fatal = (state: string, text: string) => message("E", Buffer.from(`SFATAL\0VFATAL\0C${state}\0M${text}\0\0`));

export async function startPostgres(options: TestPostgresOptions = {}): Promise<TestPostgres> {
  const pglite = new PGlite();
  await pglite.waitReady;
  const sockets = new Set<Socket>();
  const used = new WeakSet<Socket>();
  let accepted = 0;

  // Who has the one session: a connection keeps it until its transaction ends.
  let last: Promise<void> = Promise.resolve();
  const session = async () => {
    const before = last;
    let release = () => {};
    last = new Promise((resolve) => {
      release = resolve;
    });
    await before;
    return release;
  };

  const serve = (socket: Socket, secure: boolean) => {
    let buffered = Buffer.alloc(0);
    let phase: "startup" | "password" | "ready" = "startup";
    let batch: Buffer[] = [];
    let release: (() => void) | undefined;
    let work = Promise.resolve();

    const signedIn = () => {
      phase = "ready";
      const setting = (name: string, value: string) => message("S", Buffer.from(`${name}\0${value}\0`));
      socket.write(
        Buffer.concat([
          message("R", int32(0)),
          setting("server_version", "17.0"),
          setting("client_encoding", "UTF8"),
          message("K", int32(1), int32(1)),
          message("Z", Buffer.from("I")),
        ]),
      );
    };
    const run = async (request: Buffer) => {
      await server.before?.(request.toString("latin1"));
      if (socket.destroyed) return;
      release ??= await session();
      // As long as before, and a name without a meaning: the lengths in the message stay right.
      const text = request.toString("latin1").replace("then 'transaction_timeout' else", "then 'transaction.timeout' else");
      const answer = Buffer.from(await pglite.execProtocolRaw(Buffer.from(text, "latin1")));
      if (!socket.destroyed) socket.write(answer);
      // ReadyForQuery (Z, length 5) at the end: I is idle, T and E are in a transaction.
      if (answer.subarray(-6).equals(READY_IDLE)) {
        release();
        release = undefined;
      }
    };

    const submit = () => {
      const whole = Buffer.concat(batch);
      batch = [];
      work = work.then(() => run(whole));
    };

    /** Takes one message off the buffer, or nothing until it is complete. */
    const take = (header: number) => {
      if (buffered.length < header + 4) return undefined;
      const length = header + buffered.readInt32BE(header);
      if (buffered.length < length) return undefined;
      const taken = buffered.subarray(0, length);
      buffered = buffered.subarray(length);
      return taken;
    };

    const onData = (data: Buffer) => {
      if (server.silent) return;
      buffered = Buffer.concat([buffered, data]);
      for (;;) {
        if (phase === "startup") {
          const startup = take(0);
          if (startup === undefined) return;
          const code = startup.readInt32BE(4);
          if (code === CANCEL_REQUEST) return void socket.end();
          if (code === SSL_REQUEST) {
            if (options.tls === undefined) {
              socket.write("N");
              continue;
            }
            socket.off("data", onData);
            socket.write("S");
            const upgraded = new TLSSocket(socket, { isServer: true, ...options.tls });
            upgraded.on("error", () => {});
            serve(upgraded, true);
            return;
          }
          if (options.tls !== undefined && !secure) return void socket.end(fatal("28000", "TLS required"));
          if (server.password === undefined) signedIn();
          else {
            phase = "password";
            socket.write(message("R", int32(3)));
          }
          continue;
        }
        const request = take(1);
        if (request === undefined) {
          // A client that sent Flush waits for an answer before it goes on.
          if (batch.at(-1)?.[0] === FLUSH) submit();
          return;
        }
        const type = String.fromCharCode(request[0] ?? 0);
        if (type === "X") return void socket.end();
        if (phase === "password") {
          if (![server.password].flat().includes(request.subarray(5, -1).toString())) {
            server.refused += 1;
            return void setTimeout(() => socket.end(server.refusal), typeof server.refusalMs === "number" ? server.refusalMs : server.refusalMs());
          }
          const wait = server.acceptMs?.() ?? 0;
          if (wait > 0) return void setTimeout(() => socket.destroyed || signedIn(), wait);
          signedIn();
          continue;
        }
        // Alone it asks for nothing.
        if (request[0] === FLUSH && batch.length === 0) continue;
        used.add(socket);
        batch.push(request);
        if (type === "S" || type === "Q") submit();
      }
    };
    socket.on("data", onData);
    socket.on("close", () => {
      void work.then(async () => {
        if (release === undefined) return;
        await pglite.exec("ROLLBACK");
        release();
      });
    });
  };

  const listener = createServer((socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    serve(socket, false);
  });
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(options.port ?? 0, "127.0.0.1", resolve);
  });
  const { port } = listener.address() as AddressInfo;

  const server = {
    url: `postgres://app@127.0.0.1:${port}/app`,
    port,
    pglite,
    password: undefined as TestPostgres["password"],
    refusal: fatal("28P01", "password authentication failed"),
    refusalMs: 0 as TestPostgres["refusalMs"],
    acceptMs: undefined as TestPostgres["acceptMs"],
    refused: 0,
    silent: false,
    before: undefined as TestPostgres["before"],
    get accepted() {
      return accepted;
    },
    get open() {
      return sockets.size;
    },
    cut(which?: "unused") {
      for (const socket of sockets) if (which === undefined || !used.has(socket)) socket.destroy();
    },
    async close() {
      server.cut();
      await new Promise((resolve) => listener.close(resolve));
      await last;
      await pglite.close();
    },
  };
  return server;
}
