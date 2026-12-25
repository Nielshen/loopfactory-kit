import { promises as fs } from "node:fs";

/** A file that nobody wrote to for so long is whole. */
const SETTLED_MS = 2_000;
/** A younger one is, once so many looks in a row found the same. Counted, since in a machine that stood still time alone says nothing. */
const SAME_LOOKS = 8;
const AGAIN_MS = 15;
/** How long one that is missing or being written to is waited for. */
const LIMIT_MS = 1_000;

/** The version of each file that was found whole last: it is not waited for again. */
const known = new Map<string, string>();

/**
 * The text of a file that Kubernetes mounts from a Secret, `maxBytes` at most
 * and off the event loop. `refuse` makes the error from why it cannot be had,
 * which never says what the file holds.
 *
 * The kubelet swaps a changed Secret whole. Kata Containers does not: for a
 * volume of the type `secret` its agent copies the new file into the VM, where
 * it is missing, then empty, then grows. So a file that was written to just now
 * is read again until it stays the same, for some 100 ms. That cannot see a copy
 * that failed halfway, or paused for longer than that. A volume of the type
 * `projected` is swapped whole there too, where the VM shares the machine's
 * files (virtio-fs): mount the Secret as that.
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
  const from = performance.now();
  let last = "";
  for (let looks = 0; ; ) {
    let why = "is being written to";
    try {
      const { bytes, version, modified } = await read(path, length);
      looks = version === last ? looks + 1 : 1;
      last = version;
      if (version === known.get(path) || looks >= SAME_LOOKS || Date.now() - modified >= SETTLED_MS) {
        known.set(path, version);
        return bytes;
      }
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      why = `cannot be read (${typeof code === "string" ? code : "unknown reason"})`;
      if (code !== "ENOENT") throw refuse(why);
    }
    if (performance.now() - from >= LIMIT_MS) throw refuse(why);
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
    const { ino, size, mtimeMs } = await file.stat();
    return { bytes: bytes.subarray(0, filled), version: `${ino} ${size} ${mtimeMs}`, modified: mtimeMs };
  } finally {
    await file.close();
  }
}
