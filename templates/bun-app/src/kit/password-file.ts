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
  /** A connection is open, so the next refusal is a new one. */
  accepted(): void;
  /**
   * Seconds the client waits before it connects again, after `failures` in a
   * row. None after the first sign-ins with one of two passwords, all begun
   * before one failed, so that a change of the password costs no time; then
   * longer each time, so that the server is not asked without end.
   */
  pause(failures: number): number;
}

export function passwordFile(path: string): PasswordFile {
  let known: readonly string[] = [];
  let at = 0;
  let turn = 0;
  let given = false;
  /** The passwords given since a connection opened, by their place in `known`. */
  const tried = new Set<number>();
  /** Sign-ins begun with the first of them before one failed. */
  let first = 0;
  let failed = false;
  return {
    async password() {
      const found = parse(path, await read(path));
      if (found.join("\n") !== known.join("\n")) {
        known = found;
        at = 0;
        tried.clear();
      }
      if (tried.size === 0) {
        first = 0;
        failed = false;
      }
      tried.add(at);
      if (!failed) first += 1;
      given = true;
      return known[at] as string;
    },
    get turn() {
      return turn;
    },
    refused(seen) {
      // The client repeats an old refusal while it waits before the next sign-in: then nothing new was tried.
      if (known.length > 1 && seen === turn && given) {
        at = 1 - at;
        turn += 1;
        given = false;
      }
      return known.length > 1;
    },
    accepted: () => tried.clear(),
    pause(failures) {
      failed = true;
      if (known.length > 1 && tried.size === 1 && first > 0) {
        first -= 1;
        return 0;
      }
      // As the client does it by itself.
      return (0.5 + Math.random() / 2) * Math.min(3 ** failures / 100, 20);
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
