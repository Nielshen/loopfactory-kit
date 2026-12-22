import type { StandaloneStaticSite } from "./types.ts";

/** Where the Caddyfile looks for the built files. */
export const STATIC_ROOT = "/srv/site";

/**
 * A file name with a content hash before its extension: `main-96ry3rq5.js`,
 * `main.96ry3rq5.js.map`. A hash is eight letters and digits with a digit
 * before a letter, or 16 or more hex digits. Without braces, which Caddy
 * could take for its own.
 */
export const HASHED_NAME = (() => {
  const any = "[A-Za-z0-9]";
  const eight = Array.from({ length: 7 }, (_, before) => `${any.repeat(before)}[0-9][A-Za-z]${any.repeat(6 - before)}`);
  return beforeExtension([...eight, `${"[0-9a-f]".repeat(16)}[0-9a-f]*`]);
})();

/**
 * Names a person may have given, though they look like a hash: a size
 * (`1280x720`), a word and a number (`400latin`, `2026abcd`), a date
 * (`1dec2026`). When in doubt no hash: a hash taken for a word costs one
 * question to the server, a word taken for a hash keeps an old file in
 * browsers for a year.
 */
export const WORD_NAME = beforeExtension(["[a-z]?[A-Z]?[a-z]*[0-9]+[A-Z]?[a-z]*[0-9]*", "[A-Z]+[0-9]+[A-Z]*[0-9]*", "[0-9]+[xX][0-9]+[A-Za-z]*"]);

/** The last part of a name before its extension, or before `.js.map`. */
function beforeExtension(parts: readonly string[]): string {
  const extension = "\\.[A-Za-z0-9]+";
  return `[-.](?:${parts.join("|")})(?:${extension})?${extension}$`;
}

const REVALIDATE = "public, max-age=0, must-revalidate";

/**
 * A Caddyfile that serves a static site as the platform does: an unknown
 * path is a 404, or `index.html` with `spa`; below `/assets/` a file with a
 * content hash in its name is cached for a year, and a missing one is a 404
 * either way. Caddy gets the certificates for the hosts itself; without a
 * host it serves port 80.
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
		@hashed {
			path_regexp ${HASHED_NAME}
			not path_regexp ${WORD_NAME}
		}
		@other not path_regexp ${HASHED_NAME}
		@word path_regexp ${WORD_NAME}
		header @hashed Cache-Control "public, max-age=31536000, immutable"
		header @other Cache-Control "${REVALIDATE}"
		header @word Cache-Control "${REVALIDATE}"
		file_server
	}
	handle {
		header Cache-Control "${REVALIDATE}"
${site.spa ? "		try_files {path} {path}/index.html /index.html\n" : ""}		file_server
	}
	handle_errors {
		header Cache-Control no-store
		respond "{err.status_code} {err.status_text}"
	}
}
`;
}
