import type { StandaloneStaticSite } from "./types.ts";

/** Where the Caddyfile looks for the built files. */
export const STATIC_ROOT = "/srv/site";

/**
 * A Caddyfile that serves a static site as the platform does: an unknown
 * path is a 404, or `index.html` with `spa`; files below `/assets/` are
 * cached for a year, and a missing one is a 404 either way. Caddy gets the
 * certificates for the hosts itself; without a host it serves port 80.
 */
export function renderCaddyfile(site: StandaloneStaticSite): string {
  return `${site.hosts.length ? site.hosts.join(", ") : ":80"} {
	root * ${STATIC_ROOT}
	header {
		X-Content-Type-Options nosniff
		Referrer-Policy strict-origin-when-cross-origin
		X-Frame-Options DENY
	}
	handle /assets/* {
		header Cache-Control "public, max-age=31536000, immutable"
		file_server
	}
	handle {
		header Cache-Control "public, max-age=0, must-revalidate"
${site.spa ? "		try_files {path} {path}/index.html /index.html\n" : ""}		file_server
	}
	handle_errors {
		header Cache-Control no-store
		respond "{err.status_code} {err.status_text}"
	}
}
`;
}
