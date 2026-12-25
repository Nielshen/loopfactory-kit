/**
 * The database's password from a file, so that a renewed one needs no restart.
 *
 *   line 1: `current`, the password to sign in with
 *   line 2: `next`, optional: the one that replaces it, tried only when the
 *           server refused `current`
 *
 * The file is read again for each new connection; those that are open stay.
 * No message here holds anything of what the file says.
 */
const MAX_BYTES = 8 * 1024;
const AGAIN_MS = 100;

/** The file gives no password now. Its message says why, never what the file holds. */
export class PasswordFileError extends Error {
  override readonly name = "PasswordFileError";
}

export interface PasswordFile {
  /** The password for one new connection: what the client asks for each time. */
  password(): Promise<string>;
  /** Counts the changes from one password to the other. Note it before a sign-in, for `refused`. */
  readonly turn: number;
  /**
   * The server refused a sign-in that began at `turn`: from now on the other
   * password is given, until it is refused too or the file changes. Of many
   * connections refused at once only the first changes it. True if there are two.
   */
  refused(turn: number): boolean;
  /** `connection` works. Only its first call counts, as only that tells of a new sign-in. */
  connected(connection: object): void;
  /**
   * What the client asks after each connection that failed: the seconds it
   * waits before it connects again, after `failures` in a row. None after the
   * first sign-ins with one of two passwords, all begun before one failed, so
   * that a change of the password costs no time; then longer each time, so
   * that the server is not asked without end. Each pool of the client counts
   * its own failures: a transaction with its own limit has its own pool, and
   * does not wait for what another was told.
   */
  pause(failures: number): number;
}

export function passwordFile(path: string): PasswordFile {
  let known: readonly string[] = [];
  let at = 0;
  let turn = 0;
  /** Sign-ins that were given a password and have not ended, and those of them that got it from the file before it changed. */
  let open = 0;
  let outdated = 0;
  /** Whether a sign-in with the password given now has failed. */
  let failed = false;
  /** The passwords given since a sign-in worked, by their place in `known`. */
  const tried = new Set<number>();
  /** Sign-ins begun with the first of them before one failed. */
  let first = 0;
  let counting = true;
  const worked = new WeakSet<object>();
  const startOver = () => {
    tried.clear();
    first = 0;
    counting = true;
    failed = false;
  };
  return {
    async password() {
      const found = parse(path, await read(path));
      if (found.join("\n") !== known.join("\n")) {
        known = found;
        at = 0;
        outdated = open;
        startOver();
      }
      open += 1;
      tried.add(at);
      if (counting) first += 1;
      return known[at] as string;
    },
    get turn() {
      return turn;
    },
    refused(seen) {
      // `failed` is not set when the client only repeats an old refusal while it waits, or no password was asked for.
      if (known.length > 1 && seen === turn && failed) {
        at = 1 - at;
        turn += 1;
        failed = false;
      }
      return known.length > 1;
    },
    connected(connection) {
      if (worked.has(connection)) return;
      worked.add(connection);
      open = Math.max(0, open - 1);
      startOver();
    },
    pause(failures) {
      // As the client does it by itself.
      const usual = (0.5 + Math.random() / 2) * Math.min(3 ** failures / 100, 20);
      if (open === 0) return usual;
      open -= 1;
      if (outdated > 0) {
        outdated -= 1;
        return known.length > 1 ? 0 : usual;
      }
      failed = true;
      counting = false;
      if (known.length < 2 || tried.size !== 1 || first === 0) return usual;
      first -= 1;
      return 0;
    },
  };
}

/** One byte more than allowed at most, off the event loop. */
async function read(path: string): Promise<Uint8Array> {
  for (let again = false; ; again = true) {
    try {
      return await Bun.file(path).slice(0, MAX_BYTES + 1).bytes();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      // Kubernetes swaps a mounted Secret whole, but between the two the path can be gone for a moment.
      if (code !== "ENOENT" || again) {
        throw new PasswordFileError(`DATABASE_PASSWORD_FILE: ${path} cannot be read (${typeof code === "string" ? code : "unknown reason"})`);
      }
      await Bun.sleep(AGAIN_MS);
    }
  }
}

function parse(path: string, bytes: Uint8Array): readonly string[] {
  const refuse = (why: string) => new PasswordFileError(`DATABASE_PASSWORD_FILE: ${path} ${why}`);
  if (bytes.length > MAX_BYTES) throw refuse(`is larger than ${MAX_BYTES} bytes`);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trimEnd();
  } catch {
    throw refuse("is not UTF-8 text");
  }
  if (text === "") throw refuse("is empty");
  const lines = text.split(/\r?\n/);
  if (lines.length > 2 || lines.some((line) => line === "" || line !== line.trim() || /\p{Cc}/u.test(line))) {
    throw refuse("must hold the password in line 1 and, if there is one, the next password in line 2, and nothing else");
  }
  return [...new Set(lines)];
}
