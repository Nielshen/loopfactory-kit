/**
 * The scenario catalogue of `fixtures/api/v1/`, bundled by Vite for
 * `dev:ui` and the demo build only (`main.tsx` imports this file in the
 * `demo` mode). `?scenario=<name>` picks a world, `demo` is the default.
 */
import { createFixtureFetch, pickScenario, type FetchLike, type FixtureFiles } from './fixture-fetch';

/** The fixture files, bundled by Vite's glob; called only in the browser (Bun has no `import.meta.glob`). */
function bundled(): Record<string, unknown> {
  return import.meta.glob<unknown>('../../../fixtures/api/v1/*/*.json', { eager: true, import: 'default' });
}

/** Every scenario with its files, by the path `…/<scenario>/<name>.json`. */
export function catalogue(files: Readonly<Record<string, unknown>>): Record<string, FixtureFiles> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [path, value] of Object.entries(files)) {
    const found = /\/([^/]+)\/([^/]+)\.json$/.exec(path);
    if (found === null) continue;
    const [, scenario = '', name = ''] = found;
    (out[scenario] ??= {})[name] = value;
  }
  return out;
}

export const DEFAULT_SCENARIO = 'demo';

/** The responder for the scenario the URL names. */
export function fixtureFetch(search: string): { fetch: FetchLike; scenario: string } {
  const all = catalogue(bundled());
  const scenario = pickScenario(search, Object.keys(all), DEFAULT_SCENARIO);
  return { fetch: createFixtureFetch({ files: all[scenario] ?? {} }), scenario };
}
