/**
 * Starts a download from a presigned URL. The store answers with
 * `Content-Disposition: attachment`, so the page stays where it is. One
 * place, so tests can watch it.
 */
export const browser = {
  save(url: string): void {
    window.location.assign(url);
  },
};
