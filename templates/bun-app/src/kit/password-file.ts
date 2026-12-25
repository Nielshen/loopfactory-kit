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
/** After a refusal a file that takes longer counts as unchanged. */
const LOOK_MS = 250;

/** The file gives no password now. Its message says why, never what the file holds. */
export class PasswordFileError extends Error {
  override readonly name = "PasswordFileError";
}

export interface PasswordFile {
  /** The password for one new connection: what the client asks for each time. */
  password(): Promise<string>;
  /**
   * The server refused a sign-in: the next one gets the first password the
   * file has now that is another one. False if there is none, or if no
   * password was asked for yet: then it was not the password. It waits for the
   * file for `withinMs` at most. The client does not say which sign-in it was, so it counts for the password given last.
   * When that is wrong, the next sign-in is refused too and turns it round. A
   * pool signs in once at a time after a refusal, so this ends with the
   * refusals that were under way.
   */
  refused(withinMs?: number): Promise<boolean>;
  /**
   * The same file for a pool of its own. It starts with the password that is
   * next here and turns for itself: a refusal that comes late there must not
   * turn the others back. `worked` tells them which password it was.
   */
  own(): PasswordFile & { worked(): void };
}

interface Place {
  known: readonly string[];
  next: number;
}

/** All it remembers is which password comes next. A file that changed starts with line 1. */
export function passwordFile(path: string): PasswordFile {
  return at(path, { known: [], next: 0 });
}

function at(path: string, place: Place): PasswordFile {
  const lines = async () => parse(path, await read(path));
  let given: string | undefined;
  let look: Promise<readonly string[]> | undefined;
  return {
    async password() {
      const found = await lines();
      if (found.join("\n") !== place.known.join("\n")) Object.assign(place, { known: found, next: 0 });
      given = place.known[place.next];
      return given as string;
    },
    async refused(withinMs = LOOK_MS) {
      const wrong = given;
      if (wrong === undefined) return false;
      // Refusals that come together share one look at the file.
      look ??= lines().finally(() => {
        look = undefined;
      });
      // It may have changed since; a file that is wrong now says so at the next sign-in.
      const known = await within(look, Math.min(withinMs, LOOK_MS)).catch(() => place.known);
      const other = known.findIndex((line) => line !== wrong);
      Object.assign(place, { known, next: Math.max(other, 0) });
      return other >= 0;
    },
    own() {
      const its = { ...place };
      return { ...at(path, its), worked: () => void Object.assign(place, its) };
    },
  };
}

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("too slow")), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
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
