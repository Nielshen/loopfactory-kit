const AGAIN_MS = 100;

/**
 * The text of a file that Kubernetes mounts from a Secret, `maxBytes` at most
 * and off the event loop. `refuse` makes the error from why it cannot be had,
 * which never says what the file holds.
 */
export async function mountedText(path: string, maxBytes: number, refuse: (why: string) => Error): Promise<string> {
  const bytes = await read(path, maxBytes, refuse);
  if (bytes.length > maxBytes) throw refuse(`is larger than ${maxBytes} bytes`);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw refuse("is not UTF-8 text");
  }
}

/** One byte more than allowed at most. */
async function read(path: string, maxBytes: number, refuse: (why: string) => Error): Promise<Uint8Array> {
  for (let again = false; ; again = true) {
    try {
      return await Bun.file(path).slice(0, maxBytes + 1).bytes();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      // Kubernetes swaps a mounted Secret whole, but between the two the path can be gone for a moment.
      if (code !== "ENOENT" || again) {
        throw refuse(`cannot be read (${typeof code === "string" ? code : "unknown reason"})`);
      }
      await Bun.sleep(AGAIN_MS);
    }
  }
}
