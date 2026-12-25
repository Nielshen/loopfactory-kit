import { promises as fs } from "node:fs";

/** A file is whole once so many looks in a row found the same. Counted: where the machine or this app stands still, time says nothing, nor does the file's age. */
const SAME_LOOKS = 8;
const AGAIN_MS = 15;
/**
 * So often one that is missing, or another at each look, is looked at: for two
 * seconds or more. A VM may follow the old link for one after the change.
 */
const MAX_LOOKS = 150;
/** Not there yet, or there and not yet its reader's: Kata's agent gives it away after the copy. */
const NOT_YET = new Set<unknown>(["ENOENT", "EACCES"]);

/** The version of each file that was found whole last: it is not waited for again. */
const known = new Map<string, string>();

/**
 * The text of a file that Kubernetes mounts from a Secret, `maxBytes` at most
 * and off the event loop. `refuse` makes the error from why it cannot be had,
 * which never says what the file holds.
 *
 * The kubelet swaps a changed Secret whole. Kata Containers does not: for a
 * volume of the type `secret` its agent copies the new file into the VM, where
 * it is missing, then empty, then grows. So a file that changed is read again
 * until it stays the same, for some 100 ms, in a busy app for longer, and so is
 * one read for the first time. That cannot see a copy that failed halfway, or
 * paused for longer than that. A volume of the type `projected` is swapped whole
 * there too, where the VM shares the machine's files (virtio-fs): mount the
 * Secret as that.
 */
export async function mountedText(path: string, maxBytes: number, refuse: (why: string) => Error): Promise<string> {
  const bytes = await whole(path, maxBytes + 1, refuse);
  if (bytes.length > maxBytes) throw refuse(`is larger than ${maxBytes} bytes`);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw refuse("is not UTF-8 text");
  }
}

async function whole(path: string, length: number, refuse: (why: string) => Error): Promise<Uint8Array> {
  let last: string | undefined;
  let same = 0;
  for (let looks = 1; ; looks += 1) {
    let why = "is being written to";
    try {
      const { bytes, version } = await read(path, length);
      same = version !== undefined && version === last ? same + 1 : 1;
      last = version;
      if (version !== undefined && (version === known.get(path) || same >= SAME_LOOKS)) {
        known.set(path, version);
        return bytes;
      }
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      why = `cannot be read (${typeof code === "string" ? code : "unknown reason"})`;
      if (!NOT_YET.has(code)) throw refuse(why);
      same = 0;
    }
    if (looks >= MAX_LOOKS && same < 2) throw refuse(why);
    await Bun.sleep(AGAIN_MS);
  }
}

/** The first `length` bytes, and which file they are from. */
async function read(path: string, length: number) {
  const file = await fs.open(path);
  try {
    const bytes = Buffer.alloc(length);
    let filled = 0;
    for (let more = 1; more > 0 && filled < length; filled += more) more = (await file.read(bytes, filled, length - filled, filled)).bytesRead;
    // Asked after the reading, so that a write during it shows.
    const { size, mtimeMs } = await file.stat();
    // Another size than was read is no version: it matches none, not even itself.
    const version = filled === Math.min(size, length) ? `${size} ${mtimeMs}` : undefined;
    return { bytes: bytes.subarray(0, filled), version };
  } finally {
    await file.close();
  }
}
