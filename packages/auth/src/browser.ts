/** @loopfactory/auth/browser: for the script of a page, the only part of this package that runs there. */

/** What it needs of `window`. */
export interface PageView {
  addEventListener(type: "pagehide" | "pageshow", listener: (event: { readonly persisted: boolean }) => void): void;
  readonly document: { readonly documentElement: { readonly style: Pick<CSSStyleDeclaration, "setProperty"> } };
  readonly location: { reload(): void };
}

/**
 * Going back, a browser may show the page as it was left, from memory and
 * without asking the server, also after the sign-out. This hides a page when it
 * is left, and loads it anew when it comes back that way: then the server looks
 * at the session. Call it once, in the script of every page that shows
 * something private.
 */
export function neverFromHistory(view: PageView = window): void {
  view.addEventListener("pagehide", () => view.document.documentElement.style.setProperty("display", "none", "important"));
  view.addEventListener("pageshow", ({ persisted }) => {
    if (persisted) view.location.reload();
  });
}
