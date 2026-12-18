/**
 * Gzips the frontend's text files after `vite build`, with the runtime's
 * own zlib: `<file>.gz` beside each `<file>` it pays off for. `build.rs`
 * then embeds the gzip alone, so each file is in the component once, and
 * the component inflates it for the rare client without gzip.
 *
 * Not compressed: `index.html` (the component writes a nonce into it per
 * response), files that are compressed already (fonts, images), and files
 * whose gzip is not smaller. Output is reproducible: no timestamp, no
 * file name in the gzip header.
 *
 *   bun scripts/compress.ts [dist]
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { constants, gzipSync } from 'node:zlib';

/** Text formats worth compressing. */
const TEXT = /\.(?:js|mjs|css|html|svg|json|webmanifest|txt|xml)$/i;

export interface Compressed {
  /** Relative to the dist folder, with `/`. */
  path: string;
  bytes: number;
  gzipBytes: number;
}

/** Every file below `dir`, relative to it, sorted. */
export function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const full = join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(relative(dir, full).split('\\').join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

export function gzip(bytes: Uint8Array): Uint8Array {
  return gzipSync(bytes, { level: constants.Z_BEST_COMPRESSION });
}

/** Writes the `.gz` files; returns what it compressed. */
export function compressDist(dir: string): Compressed[] {
  const done: Compressed[] = [];
  for (const path of files(dir)) {
    if (path === 'index.html' || !TEXT.test(path)) continue;
    const bytes = readFileSync(join(dir, path));
    const packed = gzip(bytes);
    if (packed.length >= bytes.length) continue;
    writeFileSync(join(dir, `${path}.gz`), packed);
    done.push({ path, bytes: bytes.length, gzipBytes: packed.length });
  }
  return done;
}

if (import.meta.main) {
  const dir = process.argv[2] ?? join(import.meta.dir, '..', 'dist');
  for (const { path, bytes, gzipBytes } of compressDist(dir)) {
    console.log(`gzip ${path}: ${bytes} -> ${gzipBytes} bytes`);
  }
}
