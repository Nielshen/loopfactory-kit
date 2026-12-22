# site on a web server of your own

A static site needs no cluster: build it and serve `dist/` with any web
server or static host. The `Caddyfile` beside this file does it with
[Caddy](https://caddyserver.com).

1. Build the site and copy the content of `dist/` to `/srv/site/` on the server.
2. Point `site.example.com` at the server. Caddy gets the certificates itself and needs ports 80 and 443.
3. Run `caddy run --config Caddyfile`.

On another host, keep these rules: an unknown path is a 404, a
missing file below `/assets/` is a 404, and only files there with a content
hash in their name (`main-96ry3rq5.js`) may be cached for long.
