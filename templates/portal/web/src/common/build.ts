/**
 * The build this bundle came from: `LF_BUILD` at build time, put in by
 * `vite.config.ts` as the component's `build.rs` reads it into `Lf-Build`.
 * `dev` without it, as on the component's side.
 */
declare const __LF_BUILD__: string | undefined;

export const BUILD: string = typeof __LF_BUILD__ === 'string' ? __LF_BUILD__ : 'dev';
