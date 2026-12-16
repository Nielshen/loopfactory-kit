/**
 * Starts a download from a presigned URL. The store answers with
 * `Content-Disposition: attachment`, so the page stays where it is. Only
 * `https:` (and `http:` on this machine, for development) is followed, so a
 * source can never make the console run a `javascript:` URL. One place, so
 * tests can watch it.
 */
export function safeDownloadUrl(url: string, base: string = window.location.href): string {
  const parsed = new URL(url, base);
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
  if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && local)) return parsed.href;
  throw new Error(`refusing to open a ${parsed.protocol} URL`);
}

export const browser = {
  save(url: string): void {
    window.location.assign(safeDownloadUrl(url));
  },
};
