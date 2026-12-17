# @loopfactory/manifest

The schema of an app's `app.toml`, its parser and `lf-manifest check`.
`app.toml` lives next to the app and names what the app asks the
platform for; everything it does not name is denied. The platform renders
network rules, roles and routes from it after checking each request
against the tenant's allowance. The manifest itself grants nothing.

**Why it is a package:** the platform and every app must read the same
file the same way. One versioned parser keeps the local check, the
agent's check and the platform's renderer in step.

Pre-release and optional, like every package in this kit.

## app.toml, version 1

```toml
schema = 1                               # required, first

[network]
outbound = ["api.payments.example", "*.example.org", "smtp.example.net:587"]
public = ["shop.example.com"]

[capabilities]
postgres = true                          # own role, through the pooler
blobstore = true                         # own prefix, presigned URLs
keyvalue = { buckets = ["sessions"] }    # or true
messaging = true                         # or { streams = [...] }

[[call]]
app = "billing"
subject = "billing.invoice.create"

[[service]]
name = "pdf"
runtime = "native"                       # wasm, native or bun
```

- **Unknown fields are refused** at every level, with a hint for a typo.
- **`outbound`:** `host` (port 443) or `host:port`, lower case, two
  labels or more. `*.example.org` matches one level below `example.org`;
  a bare `*`, `*.*.example.org`, `*.org` and IP addresses are refused.
- **`public`:** exact domain names, no port, no wildcard.
- **Names** of apps, services, buckets and streams: lower-case letters,
  digits and `-`, starting with a letter, at most 32 characters.
- **`[[call]]`:** one NATS subject, no `*` or `>`.
- **`runtime = "bun"`** passes with a warning: a Bun service exists only
  as an exception the platform owner registers.

The JSON Schema is [`schema/app.v1.json`](schema/app.v1.json), for
editors; the parser adds what JSON Schema cannot say, such as unique
service names.

## Use

```sh
bunx lf-manifest check [dir]    # reads dir/app.toml; exit 0 valid, 1 invalid, 2 usage
```

```ts
import { parseAppManifest, outboundHost } from "@loopfactory/manifest";

const result = parseAppManifest(text);
if ("errors" in result) {
  for (const e of result.errors) console.error(`${e.path}: ${e.message}`);
} else {
  for (const entry of result.manifest.network?.outbound ?? []) outboundHost(entry); // { host, port, wildcard }
}
```

TOML is parsed with [smol-toml](https://github.com/squirrelchat/smol-toml)
(TOML 1.0, no dependencies), integers kept apart from floats so
`schema = 1.0` is refused.
