/** Writes tokens.css and tokens.json from the source in index.ts, plus the site's copy. */
import { renderCss, renderJson } from './render.ts';

const pkg = new URL('../', import.meta.url);
const css = renderCss();
await Bun.write(new URL('tokens.css', pkg), css);
await Bun.write(new URL('tokens.json', pkg), renderJson());
// The landing page has no build step, so it keeps a copy (a test checks it).
await Bun.write(new URL('../../site/tokens.css', pkg), css);
console.log('tokens written');
