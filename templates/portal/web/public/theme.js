// Runs before the first paint, from a file: the content security policy
// allows no inline script.
//
// 1. Applies the stored theme (src/lib/theme.ts keeps it under the same
//    key), so a dark choice does not flash light.
// 2. Hands the response's style nonce to Radix UI. Its scroll lock injects
//    one <style> element, and react-style-singleton gives it the nonce that
//    get-nonce finds in `__webpack_nonce__`. The component writes the nonce
//    into <meta name="lf-style-nonce"> and into its CSP header; Vite's dev
//    server leaves the placeholder, which is no nonce and is ignored.
(() => {
  const root = document.documentElement;
  try {
    const theme = window.localStorage.getItem('loopfactory.theme');
    if (theme === 'light' || theme === 'dark') root.classList.add(theme);
  } catch {
    // Storage blocked: the system's preference applies.
  }
  const nonce = document.querySelector('meta[name="lf-style-nonce"]')?.getAttribute('content') ?? '';
  if (/^[0-9a-f]{32}$/.test(nonce)) window.__webpack_nonce__ = nonce;
})();
